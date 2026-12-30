"""Ledger picker settings travel with metadata, never with users' category rows."""

import json
from unittest.mock import AsyncMock

import pytest
from test_account_hidden_sync import _iso, _login, _make_client, _push

from src.main import app

API = "/api/v1"
DEFAULT = {"disabled": [], "order": []}
CUSTOM = {"disabled": ["food"], "order": ["train", "food"]}


def _headers(client, email, device, kind):
    token = _login(client, email, device_id=device, client_type=kind)
    return {"Authorization": f"Bearer {token}"}


@pytest.fixture
def owner():
    client, _ = _make_client()
    try:
        mobile = _headers(client, "owner@prefs.test", "d1", "app")
        web = _headers(client, "owner@prefs.test", "owner-web", "web")
        yield client, mobile, web
    finally:
        app.dependency_overrides.clear()
        client.close()


def _full(client, headers, ledger="home"):
    response = client.get(f"{API}/sync/full", headers=headers, params={"ledger_id": ledger})
    assert response.status_code == 200, response.text
    return json.loads(response.json()["snapshot"]["payload"]["content"])


def _ledger_push(client, headers, payload, device="d1", **options):
    change = {
        "ledger_id": "home", "entity_sync_id": "home", "entity_type": "ledger",
        "action": "upsert", "payload": payload, "updated_at": _iso(), **options,
    }
    return client.post(f"{API}/sync/push", headers=headers, json={
        "device_id": device, "return_results": True, "changes": [change],
    })


def test_web_preferences_are_per_ledger_and_keep_history(owner):
    client, mobile, web = owner
    for ledger in ("home", "work"):
        response = client.post(f"{API}/write/ledgers", headers=web, json={
            "ledger_name": ledger, "ledger_id": ledger,
            **({"category_preferences": CUSTOM} if ledger == "work" else {}),
        })
        assert response.status_code == 200, response.text
    changes = client.get(f"{API}/sync/pull", headers=mobile).json()["changes"]
    assert [c["payload"]["categoryPreferences"] for c in changes] == [DEFAULT, CUSTOM]
    assert _push(client, mobile, "home", "category", "food", {
        "syncId": "food", "name": "餐饮", "kind": "expense", "level": 1,
    })["accepted"] == 1
    assert _push(client, mobile, "home", "transaction", "meal", {
        "txType": "expense", "amount": 12, "happenedAt": _iso(),
        "categoryId": "food", "categoryName": "餐饮", "categoryKind": "expense",
    })["accepted"] == 1
    before = _full(client, mobile)
    base = client.get(f"{API}/read/ledgers/home", headers=web).json()["source_change_id"]
    response = client.patch(f"{API}/write/ledgers/home/meta", headers=web, json={
        "base_change_id": base, "category_preferences": {"disabled": [" food ", "food"]},
    })
    assert response.status_code == 200, response.text
    expected = {"disabled": ["food"], "order": []}
    rows = client.get(f"{API}/read/ledgers", headers=web).json()
    assert {r["ledger_id"]: r["category_preferences"] for r in rows} == {"home": expected, "work": CUSTOM}
    edits = client.get(f"{API}/sync/pull", headers=mobile, params={"since": base}).json()["changes"]
    assert [c["entity_type"] for c in edits] == ["ledger"]
    assert edits[0]["payload"]["categoryPreferences"] == expected
    after = _full(client, mobile)
    assert after["categoryPreferences"] == expected
    assert after["items"] == before["items"] and after["items"][0]["categoryId"] == "food"
    assert after["categories"] == before["categories"] == _full(client, mobile, "work")["categories"]
    assert after["categories"][0]["syncId"] == "food"
    for patch, result in [({"ledger_name": "改名"}, expected), ({"category_preferences": {}}, DEFAULT)]:
        response = client.patch(f"{API}/write/ledgers/home/meta", headers=web, json={
            "base_change_id": response.json()["new_change_id"], **patch,
        })
        assert response.status_code == 200, response.text
        assert _full(client, mobile)["categoryPreferences"] == result


def test_mobile_push_ledger_partial_update_keeps_preferences_and_returns_winner(owner):
    client, mobile, web = owner
    initial = {"ledgerName": "家庭", "currency": "CNY", "monthStartDay": 8, "categoryPreferences": CUSTOM}
    assert _ledger_push(client, mobile, initial).json()["accepted"] == 1
    # A legacy client omits the setting, a newer client has a stale local copy.
    assert _ledger_push(client, mobile, {"ledgerName": "旧端改名"}).json()["accepted"] == 1
    patch = _ledger_push(client, mobile, {"ledgerName": "新端改名", "categoryPreferences": {}},
                         changed_fields=["ledgerName"], operation_id="rename")
    result = patch.json()["results"][0]
    assert result["status"] == "accepted"
    assert result["winner"]["payload"]["categoryPreferences"] == CUSTOM
    old = _ledger_push(client, mobile, {"categoryPreferences": {}}, updated_at="2020-01-01T00:00:00Z")
    conflict = old.json()["results"][0]
    assert conflict["status"] == "conflict"
    assert conflict["winner"]["payload"]["categoryPreferences"] == CUSTOM
    detail = client.get(f"{API}/read/ledgers/home", headers=web).json()
    assert detail["category_preferences"] == CUSTOM
    assert detail["ledger_name"] == "新端改名" and detail["month_start_day"] == 8
    reset = _ledger_push(client, mobile, {"ledgerName": "stale", "categoryPreferences": DEFAULT},
                         changed_fields=["categoryPreferences"])
    assert reset.json()["accepted"] == 1
    full = _full(client, mobile)
    assert full["ledgerName"] == "新端改名" and full["categoryPreferences"] == DEFAULT


def test_shared_members_receive_changes_but_cannot_write_preferences(owner, monkeypatch):
    client, mobile, web = owner
    assert _ledger_push(client, mobile, {"ledgerName": "共享"}).json()["accepted"] == 1
    editor = _headers(client, "editor@prefs.test", "editor-app", "app")
    editor_web = _headers(client, "editor@prefs.test", "editor-web", "web")
    invite = client.post(f"{API}/ledgers/home/invites", headers=web,
                         json={"role": "editor", "expires_in_hours": 24})
    assert invite.status_code == 201, invite.text
    join = client.post(f"{API}/invites/{invite.json()['code']}/accept", headers=editor_web)
    assert join.status_code == 200, join.text
    broadcast = AsyncMock()
    monkeypatch.setattr(app.state.ws_manager, "broadcast_to_user", broadcast)
    path = f"{API}/write/ledgers/home/meta"
    base = client.get(f"{API}/read/ledgers/home", headers=web).json()["source_change_id"]
    body = {"base_change_id": base, "category_preferences": CUSTOM}
    response = client.patch(path, headers=web, json=body)
    assert response.status_code == 200, response.text
    assert len({call.args[0] for call in broadcast.await_args_list}) == 2
    for call in broadcast.await_args_list:
        frame = call.args[1]
        assert frame["type"] == "sync_change" and frame["ledgerId"] == "home"
        assert frame["serverCursor"] == response.json()["new_change_id"]
    ledger = client.get(f"{API}/sync/ledgers", headers=editor).json()[0]
    assert ledger["role"] == "editor" and ledger["category_preferences"] == CUSTOM
    edits = client.get(f"{API}/sync/pull", headers=editor, params={"since": base}).json()["changes"]
    assert edits[-1]["payload"]["categoryPreferences"] == CUSTOM
    assert client.patch(path, headers=editor_web, json={**body, "category_preferences": {}}).status_code == 404
    rejected = _ledger_push(client, editor, {"categoryPreferences": {}}, device="editor-app")
    assert rejected.json()["results"][0]["reason"] == "ledger_owner_required"
    assert _full(client, editor)["categoryPreferences"] == CUSTOM


def test_invalid_id_lists_do_not_reset_preferences(owner):
    client, mobile, web = owner
    created = _ledger_push(client, mobile, {"categoryPreferences": CUSTOM})
    base = created.json()["server_cursor"]
    for invalid in ({"disabled": [" "]}, {"order": [True]}, {"order": "food"},
                    {"order": ["a" * 256]}, {"disabled": ["food"] * 5001}, {"typo": []}):
        assert _ledger_push(client, mobile, {"categoryPreferences": invalid}).status_code == 422
        response = client.patch(f"{API}/write/ledgers/home/meta", headers=web,
                                json={"base_change_id": base, "category_preferences": invalid})
        assert response.status_code == 422, response.text
    assert _full(client, mobile)["categoryPreferences"] == CUSTOM
