"""A Web replica must converge on the same ungrouped rows as the online workspace."""

import pytest
from sqlalchemy import select
from test_account_hidden_sync import _login, _make_client, _push

from src.main import app
from src.models import Ledger, LedgerMember, ReadTxProjection, SyncChange, User

FEED = "/api/v1/read/ledgers/main/local-changes"
AT = "2026-06-18T14:30:00Z"


@pytest.fixture
def api():
    client, sessions = _make_client()
    try:
        email = "replica@example.org"
        phone = {"Authorization": "Bearer " + _login(client, email)}
        web = {
            "Authorization": "Bearer "
            + _login(client, email, client_type="web", device_id="browser"),
            "X-Device-ID": "browser",
        }
        for key in ("main", "work"):
            _push(client, phone, key, "ledger", key, {"syncId": key, "ledgerName": key})
        _push(
            client,
            phone,
            None,
            "account",
            "bank",
            {
                "syncId": "bank",
                "name": "bank",
                "currency": "CNY",
                "type": "cash",
            },
        )
        yield client, phone, web, sessions
    finally:
        app.dependency_overrides.clear()
        client.close()


def _tx(api, key, *, ledger="main", origin=None, amount=10):
    client, phone, _, _ = api
    detail = (
        {"reimbursable": True}
        if not origin
        else {
            "settlement_kind": "refund",
            "original_transaction_id": origin,
        }
    )
    _push(
        client,
        phone,
        ledger,
        "transaction",
        key,
        {
            "syncId": key,
            "type": "income" if origin else "expense",
            "amount": amount,
            "happenedAt": AT,
            "note": f"{key} {ledger}",
            "accountId": "bank",
            "accountName": "bank",
            "financialDetails": detail,
            "attachments": [{"fileName": "receipt.png", "sortOrder": 2}],
        },
    )


def _page(api, **params):
    client, _, web, _ = api
    response = client.get(FEED, headers=web, params=params)
    assert response.status_code == 200, response.text
    assert "no-store" in response.headers["cache-control"]
    return response.json()


def _online(api):
    client, _, web, _ = api
    response = client.get(
        "/api/v1/read/workspace/transactions",
        headers=web,
        params={"ledger_id": "main"},
    )
    assert response.status_code == 200, response.text
    return {r["id"]: r for r in response.json()["items"]}


def test_id_only_transactions_resolve_accounts_without_rewriting_history(api):
    client, phone, web, sessions = api
    _push(client, phone, None, "account", "cash", {"syncId": "cash", "name": "Cash"})
    for key, fields in {
        "pending": {"accountId": "bank", "financialDetails": {"reimbursable": True}},
        "both": {"type": "transfer", "fromAccountId": "bank", "toAccountId": "cash"},
        "one": {
            "type": "transfer", "fromAccountId": "bank", "fromAccountName": "old",
            "toAccountId": "cash", "toAccountName": "-",
        },
        "gone": {"accountId": "unknown"},
        "none": {},
    }.items():
        _push(client, phone, "main", "transaction", key, {
            "syncId": key, "amount": 8.60, "type": "expense", "happenedAt": AT, **fields,
        })
    _tx(api, "refund", origin="pending", amount=2)
    online = _online(api)
    assert {r["id"]: r for r in _page(api)["items"]} == online
    assert online["pending"]["account_name"] == "bank"
    assert online["both"]["from_account_name"] == "bank"
    assert online["both"]["to_account_name"] == "Cash"
    assert online["one"]["from_account_name"] == "old"
    assert online["one"]["to_account_name"] == "Cash"
    assert online["gone"]["account_name"] is None
    assert online["none"]["account_name"] is None
    path = "/api/v1/read/ledgers/main/transactions"
    pending = client.get(path, headers=web, params={"reimbursement": "pending"}).json()
    assert [row["account_name"] for row in pending] == ["bank"]
    refund = client.get(path, headers=web, params={"tx_type": "income"}).json()[0]
    assert refund["settlement_original"]["account_name"] == "bank"
    with sessions() as db:
        ledger_id = db.scalar(select(Ledger.id).where(Ledger.external_id == "main"))
        assert db.get(ReadTxProjection, (ledger_id, "pending")).account_name is None


def test_shared_ledger_resolves_only_its_owners_accounts(api):
    client, _, _, sessions = api
    email = "member@example.org"
    member = {"Authorization": "Bearer " + _login(client, email, device_id="member")}
    reader = {"Authorization": "Bearer " + _login(client, email, client_type="web", device_id="reader")}
    _push(client, member, None, "account", "bank", {"syncId": "bank", "name": "Private"}, device_id="member")
    with sessions() as db:
        ledger_id = db.scalar(select(Ledger.id).where(Ledger.external_id == "main"))
        uid = db.scalar(select(User.id).where(User.email == email))
        db.add(LedgerMember(ledger_id=ledger_id, user_id=uid, role="editor"))
        db.commit()
    for book in ("main", "mine"):
        _push(client, member, book, "transaction", "same", {
            "syncId": "same", "type": "expense", "amount": 1, "happenedAt": AT, "accountId": "bank",
        }, device_id="member")
    rows = client.get("/api/v1/read/workspace/transactions", headers=reader).json()["items"]
    assert {r["ledger_id"]: r["account_name"] for r in rows} == {"main": "bank", "mine": "Private"}
    assert client.get(FEED, headers=reader).json()["items"][0]["account_name"] == "bank"
    _push(client, member, None, "account", "bank", {"type": "credit_card"}, device_id="member")
    for book in ("main", "mine"):
        _push(client, member, book, "transaction", "same-transfer", {
            "syncId": "same-transfer", "type": "transfer", "amount": 5, "happenedAt": AT,
            "fromAccountId": "other", "toAccountId": "bank", "toAccountName": "Stored",
        }, device_id="member")
    items = client.get("/api/v1/read/workspace/transactions", headers=reader).json()["items"]
    assert {r["ledger_id"]: r["to_account_type"] for r in items if r["id"] == "same-transfer"} == {
        "main": "cash", "mine": "credit_card",
    }


def test_initial_pages_are_workspace_rows_and_replay_writes_before_frozen_cursor(api):
    _tx(api, "b")
    _tx(api, "c", origin="b", amount=3)
    _tx(api, "b", ledger="work", amount=700)
    baseline = _online(api)
    first = _page(api, limit=1)
    assert first["reset"] and first["dictionaries_changed"] and first["next_after"]
    assert first["items"] == [baseline["b"]]
    assert first["items"][0]["revision"] > 0
    assert first["items"][0]["attachments"][0]["fileName"] == "receipt.png"
    assert first["items"][0]["settlement_totals"]["refund_minor"] == 300

    _tx(api, "a")  # sorts before our last key, committed between pages
    second = _page(api, limit=1, since=0, after=first["next_after"])
    assert second["cursor"] == first["cursor"]
    assert second["source_change_id"] == first["source_change_id"]
    assert not second["reset"] and second["next_after"] is None
    assert second["items"] == [baseline["c"]]
    delta = _page(api, since=first["cursor"])
    assert not delta["reset"]
    assert delta["items"] == [_online(api)["a"]]


def test_change_window_includes_same_device_deduplicates_and_pages_tombstones(api):
    client, phone, web, _ = api
    _tx(api, "b")
    _tx(api, "c")
    start = _page(api)
    own = client.post(
        "/api/v1/write/ledgers/main/transactions",
        headers=web,
        json={
            "base_change_id": start["source_change_id"],
            "tx_type": "expense",
            "amount": 12,
            "happened_at": AT,
            "note": "same browser",
        },
    )
    assert own.status_code == 200, own.text
    key = own.json()["entity_id"]
    _tx(api, "b", amount=25)
    _tx(api, "b", amount=35)
    _push(client, phone, "main", "transaction", "c", {}, action="delete")
    _tx(api, "c", ledger="work")
    params = {"since": start["cursor"], "limit": 1}
    items, deleted = [], []
    for i in range(3):
        page = _page(api, **params)
        assert not page["reset"] and not page["dictionaries_changed"]
        items.extend(page["items"])
        deleted.extend(page["deleted_ids"])
        if i < 2:
            assert page["next_after"]
            params["after"] = page["next_after"]
    assert page["next_after"] is None
    assert deleted == ["c"]
    assert len(items) == 2
    assert {r["id"]: r for r in items} == _online(api)
    assert {r["id"] for r in items} == {key, "b"}
    assert _online(api)["b"]["amount"] == 35
    _tx(api, "another", ledger="work")
    idle = _page(api, since=page["cursor"])
    assert idle["cursor"] == page["cursor"]
    assert not idle["items"] and not idle["deleted_ids"]


def test_receipt_republishes_original_and_siblings(api):
    _tx(api, "expense")
    _tx(api, "sibling", origin="expense", amount=3)
    _tx(api, "unrelated")
    start = _page(api)
    _tx(api, "new", origin="expense", amount=4)
    page = _page(api, since=start["cursor"])
    assert not page["reset"]
    online = _online(api)
    assert {r["id"]: r for r in page["items"]} == {
        k: online[k] for k in ("expense", "sibling", "new")
    }
    assert online["expense"]["settlement_totals"]["refund_minor"] == 700


def test_owner_rename_and_rollback_request_full_refresh(api):
    client, phone, _, _ = api
    _tx(api, "a")
    start = _page(api)
    _push(client, phone, None, "account", "bank", {"syncId": "bank", "name": "renamed"})
    _tx(api, "b")  # transaction head is ahead of the dictionary head
    refreshed = _page(api, since=start["cursor"])
    assert refreshed["reset"] and refreshed["dictionaries_changed"]
    assert {r["id"]: r for r in refreshed["items"]} == _online(api)
    assert refreshed["items"][0]["account_name"] == "renamed"
    assert _page(api, since=refreshed["cursor"] + 1234) == refreshed
    idle = _page(api, since=refreshed["cursor"])
    assert not idle["reset"] and not idle["items"]


def test_page_cannot_change_scope_or_bypass_revoked_access(api):
    client, _, web, sessions = api
    _tx(api, "a")
    _tx(api, "b")
    token = _page(api, limit=1)["next_after"]
    assert client.get(FEED, headers=web, params={"after": "!"}).status_code == 400
    assert client.get(FEED, headers=web, params={"after": token, "since": 1}).status_code == 400
    assert (
        client.get(FEED.replace("main", "work"), headers=web, params={"after": token}).status_code
        == 400
    )
    email = "reader@example.org"
    reader = {"Authorization": "Bearer " + _login(client, email, client_type="web")}
    assert client.get(FEED, headers=reader).status_code == 404
    with sessions() as db:
        ledger_id = db.scalar(select(Ledger.id).where(Ledger.external_id == "main"))
        user_id = db.scalar(select(User.id).where(User.email == email))
        db.add(LedgerMember(ledger_id=ledger_id, user_id=user_id, role="viewer"))
        db.commit()
    shared = client.get(FEED, headers=reader, params={"limit": 1})
    assert shared.status_code == 200
    assert shared.json()["cursor"] == _page(api)["cursor"]
    with sessions() as db:
        db.delete(db.get(LedgerMember, (ledger_id, user_id)))
        db.commit()
    denied = client.get(FEED, headers=reader, params={"after": shared.json()["next_after"]})
    assert denied.status_code == 404 and denied.json()["error"]["code"] == "LEDGER_NOT_FOUND"
    with sessions() as db:
        ledger = db.get(Ledger, ledger_id)
        db.add(
            SyncChange(
                ledger_id=ledger_id,
                user_id=ledger.user_id,
                entity_type="ledger_snapshot",
                entity_sync_id="main",
                action="delete",
                payload_json={},
                updated_at=ledger.created_at,
            )
        )
        db.commit()
    assert client.get(FEED, headers=web, params={"after": token}).status_code == 404


def _version(api, headers=None):
    client, _, web, _ = api
    response = client.get("/api/v1/read/local-version", headers=headers or web)
    assert response.status_code == 200, response.text
    assert "no-store" in response.headers["cache-control"]
    return response.json()


def test_version_matches_feed_and_detects_rollback_and_tombstones(api):
    _, _, _, sessions = api
    _tx(api, "a")
    page = _page(api)
    before = _version(api)
    assert before == {
        "user_cursor": before["user_cursor"],
        "ledgers": [
            {"ledger_id": "main", "role": "owner", "cursor": page["cursor"]},
            {"ledger_id": "work", "role": "owner", "cursor": before["user_cursor"]},
        ],
    }
    assert 0 < before["user_cursor"] < page["cursor"]
    with sessions() as db:
        # Simulate restoring a backup whose newest transaction is absent.
        db.delete(db.get(SyncChange, page["source_change_id"]))
        db.commit()
    restored = _version(api)
    assert restored["ledgers"][0]["cursor"] == before["user_cursor"]
    assert _page(api, since=page["cursor"])["reset"]
    with sessions() as db:
        ledger = db.scalar(select(Ledger).where(Ledger.external_id == "main"))
        for action, key, expected in (
            ("delete", "main", ["work"]),
            # An ordinary snapshot after the delete is an old client replay.
            ("upsert", "main", ["work"]),
            ("upsert", "ledger_snapshot_restore", ["main", "work"]),
        ):
            db.add(
                SyncChange(
                    ledger_id=ledger.id,
                    user_id=ledger.user_id,
                    entity_type="ledger_snapshot",
                    entity_sync_id=key,
                    action=action,
                    payload_json={},
                    updated_at=ledger.created_at,
                )
            )
            db.commit()
            assert [item["ledger_id"] for item in _version(api)["ledgers"]] == expected


def test_version_separates_personal_dictionary_and_shared_owner_heads(api):
    client, phone, _, sessions = api
    email = "shared-version@example.org"
    reader_phone = {"Authorization": "Bearer " + _login(client, email, device_id="reader-phone")}
    reader = {
        "Authorization": "Bearer "
        + _login(client, email, device_id="reader-browser", client_type="web")
    }
    assert _version(api, reader) == {"ledgers": [], "user_cursor": 0}
    _push(
        client,
        reader_phone,
        None,
        "tag",
        "mine",
        {"syncId": "mine", "name": "mine"},
        device_id="reader-phone",
    )
    personal = _version(api, reader)["user_cursor"]
    assert personal > 0
    with sessions() as db:
        ledger_id = db.scalar(select(Ledger.id).where(Ledger.external_id == "main"))
        user_id = db.scalar(select(User.id).where(User.email == email))
        db.add(LedgerMember(ledger_id=ledger_id, user_id=user_id, role="viewer"))
        db.commit()
    opening = _version(api, reader)
    assert opening == {
        "user_cursor": personal,
        "ledgers": [
            {"ledger_id": "main", "role": "viewer", "cursor": _page(api)["cursor"]},
        ],
    }
    assert opening["ledgers"][0]["cursor"] < personal
    _push(client, phone, None, "account", "bank", {"syncId": "bank", "name": "changed"})
    with sessions() as db:
        db.get(LedgerMember, (ledger_id, user_id)).role = "editor"
        db.commit()
    updated = _version(api, reader)
    assert updated == {
        "user_cursor": personal,
        "ledgers": [
            {"ledger_id": "main", "role": "editor", "cursor": _page(api)["cursor"]},
        ],
    }
    assert updated["ledgers"][0]["cursor"] > personal
    with sessions() as db:
        db.delete(db.get(LedgerMember, (ledger_id, user_id)))
        db.commit()
    assert _version(api, reader) == {"ledgers": [], "user_cursor": personal}


def test_version_query_count_is_independent_of_ledger_count(api):
    from sqlalchemy import event

    _, _, _, sessions = api
    with sessions() as db:
        user = db.scalar(select(User).where(User.email == "replica@example.org"))
        for i in range(20):
            ledger = Ledger(external_id=f"book-{i:03}", user_id=user.id)
            ledger.members = [LedgerMember(user_id=user.id, role="owner")]
            db.add(ledger)
        db.commit()
        engine = db.get_bind()
    reads = []

    def record(conn, cursor, statement, parameters, context, executemany):
        if "sync_changes" in statement:
            reads.append(statement)

    event.listen(engine, "before_cursor_execute", record)
    try:
        version = _version(api)
        assert len(version["ledgers"]) == 22
        assert version["ledgers"][0]["ledger_id"] == "book-000"
        assert len(reads) == 1 and "payload_json" not in reads[0]
    finally:
        event.remove(engine, "before_cursor_execute", record)
