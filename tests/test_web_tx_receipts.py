"""A Web queue retry uses its original key and request, including the revision."""

from datetime import timedelta
from uuid import uuid4

import pytest
from sqlalchemy import select
from test_account_hidden_sync import _login, _make_client, _push

from src.main import app
from src.models import AuditLog, ReadTxProjection, SyncChange, SyncPushIdempotency
from src.routers.write import _shared

TX = "/api/v1/write/ledgers/main/transactions"
CREATE = {
    "base_change_id": 0,
    "amount": 12.5,
    "happened_at": "2026-06-18T14:30:00Z",
    "note": "queue",
}


def _web(client, email, browser):
    access = _login(client, email, client_type="web", device_id=browser)
    return {"Authorization": "Bearer " + access, "X-Device-ID": browser}


def _setup(client, email):
    device = str(uuid4())
    phone = {"Authorization": "Bearer " + _login(client, email, device_id=device)}
    _push(
        client,
        phone,
        "main",
        "ledger",
        "main",
        {"syncId": "main", "ledgerName": "Main"},
        device_id=device,
    )
    return _web(client, email, "original" if email == "owner@example.org" else "other-browser")


@pytest.fixture
def api():
    client, sessions = _make_client()
    try:
        yield client, _setup(client, "owner@example.org"), sessions
    finally:
        app.dependency_overrides.clear()
        client.close()


def _write(client, headers, method, path, key, payload):
    response = client.request(
        method, path, headers={**headers, "Idempotency-Key": key}, json=payload
    )
    assert response.status_code == 200, response.text
    return response.json()


def test_retry_crud_after_relogin_and_purge_never_mutates_again(api, monkeypatch):
    client, web, sessions = api
    operations = []

    def write(method, path, payload):
        key = f"web-tx:{uuid4()}"
        result = _write(client, web, method, path, key, payload)
        assert not result["idempotency_replayed"]
        operations.append((method, path, key, payload, result))
        return result

    created = write("POST", TX, CREATE)
    path = f"{TX}/{created['entity_id']}"
    edited = write(
        "PATCH",
        path,
        {
            "base_change_id": 0,
            "expected_revision": created["new_change_id"],
            "amount": 25,
        },
    )
    write("DELETE", path, {"base_change_id": 0, "expected_revision": edited["new_change_id"]})
    relogin = _web(client, "owner@example.org", "after-login")
    later = _shared._utcnow() + timedelta(days=35)
    monkeypatch.setattr(_shared, "_utcnow", lambda: later)
    for method, path, key, payload, result in operations:
        replay = _write(client, relogin, method, path, key, payload)
        assert replay == {**result, "idempotency_replayed": True}
    with sessions() as db:
        assert db.scalar(select(ReadTxProjection)) is None
        events = db.scalars(select(SyncChange).where(SyncChange.entity_type == "transaction")).all()
        assert len(events) == 3
        assert all(e.updated_by_device_id == "original" for e in events)
        audits = db.scalars(select(AuditLog).where(AuditLog.action.like("web_tx_%"))).all()
        assert len(audits) == 3
        assert all(e.metadata_json["deviceId"] == "original" for e in audits)
        assert len(db.scalars(select(SyncPushIdempotency)).all()) == 3


def test_key_binds_method_path_and_body_but_is_scoped_to_user(api):
    client, web, sessions = api
    key = f"web-tx:{uuid4()}"
    first = _write(client, web, "POST", TX, key, CREATE)
    headers = {**web, "Idempotency-Key": key, "X-Device-ID": "new-session"}
    for method, path, payload in (
        ("POST", TX, {**CREATE, "amount": 99}),
        ("DELETE", f"{TX}/{first['entity_id']}", {"base_change_id": 0}),
    ):
        conflict = client.request(method, path, headers=headers, json=payload)
        assert conflict.status_code == 409
        assert conflict.json()["error"]["code"] == "IDEMPOTENCY_KEY_REUSED"
    second = _write(client, _setup(client, "other@example.org"), "POST", TX, key, CREATE)
    assert not second["idempotency_replayed"] and first["entity_id"] != second["entity_id"]
    with sessions() as db:
        assert len(db.scalars(select(ReadTxProjection)).all()) == 2


def test_recheck_after_writer_lock_precedes_revision_check_but_new_keys_conflict(api, monkeypatch):
    client, web, _ = api
    first = _write(client, web, "POST", TX, f"web-tx:{uuid4()}", CREATE)
    path = f"{TX}/{first['entity_id']}"
    key = f"web-tx:{uuid4()}"
    edit = {"base_change_id": 0, "expected_revision": first["new_change_id"], "amount": 33}
    updated = _write(client, web, "PATCH", path, key, edit)
    # Simulate the pre-lock lookup missing a concurrent writer's receipt.
    original = _shared._load_idempotent_response

    def miss_once(*args, **kwargs):
        monkeypatch.setattr(_shared, "_load_idempotent_response", original)
        return None

    monkeypatch.setattr(_shared, "_load_idempotent_response", miss_once)
    replay = _write(client, web, "PATCH", path, key, edit)
    assert replay == {**updated, "idempotency_replayed": True}
    for method in ("PATCH", "DELETE"):
        payload = edit if method == "PATCH" else {k: v for k, v in edit.items() if k != "amount"}
        response = client.request(
            method, path, headers={**web, "Idempotency-Key": f"web-tx:{uuid4()}"}, json=payload
        )
        assert response.status_code == 409
        assert response.json()["error"]["code"] == "REVISION_CONFLICT"


def test_unrelated_keys_remain_device_scoped_and_expire(api):
    client, web, sessions = api
    key = "web-tx:not-a-uuid"
    a = _write(client, web, "POST", TX, key, CREATE)
    b = _write(client, {**web, "X-Device-ID": "other"}, "POST", TX, key, CREATE)
    assert a["entity_id"] != b["entity_id"]
    with sessions() as db:
        rows = db.scalars(select(SyncPushIdempotency)).all()
        assert {row.device_id for row in rows} == {"original", "other"}
        assert all(row.expires_at - row.created_at == timedelta(days=1) for row in rows)
