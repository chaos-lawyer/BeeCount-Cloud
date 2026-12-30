"""Regression tests for the deleted default ledger returning after Android startup."""

import json

from sqlalchemy import func, select
from test_account_hidden_sync import _iso, _login
from test_web_local_changes import AT, FEED, _online, _tx, _version
from test_web_local_changes import api as api

from src import projection
from src.models import BackupSnapshot, Ledger, LedgerMember, ReadTxProjection, SyncChange, User

FULL = "/api/v1/sync/full"
PULL = "/api/v1/sync/pull"
WRITE = "/api/v1/write/ledgers/main"
EMPTY = {"content": json.dumps({"ledgerName": "Default", "items": []})}


def _change(kind="ledger_snapshot", key="main", action="upsert", payload=None, **extra):
    return {
        "ledger_id": "main", "entity_type": kind, "entity_sync_id": key,
        "action": action, "payload": payload or {}, "updated_at": _iso(), **extra,
    }


def _submit(api, *changes, headers=None, device="d1"):
    client, phone, _, _ = api
    response = client.post(
        "/api/v1/sync/push",
        headers=headers or phone,
        json={"device_id": device, "changes": list(changes), "return_results": True},
    )
    assert response.status_code == 200, response.text
    return response.json()


def _full(api, *, key="main", headers=None):
    client, phone, _, _ = api
    response = client.get(FULL, headers=headers or phone, params={"ledger_id": key})
    assert response.status_code == 200, response.text
    return response.json()


def _visible(api, *keys):
    client, phone, web, _ = api
    for path, headers in (("sync", phone), ("read", web)):
        listing = client.get(f"/api/v1/{path}/ledgers", headers=headers)
        assert listing.status_code == 200, listing.text
        assert {row["ledger_id"] for row in listing.json()} == set(keys)
    assert {row["ledger_id"] for row in _version(api)["ledgers"]} == set(keys)


def _content(api):
    full = _full(api)
    assert "deleted_change_id" not in full
    return json.loads(full["snapshot"]["payload"]["content"])


def _delete(api):
    result = _submit(api, _change(action="delete", operation_id="delete"))["results"][0]
    assert result["status"] == "accepted"
    return result["change_id"]


def test_historical_empty_upload_cannot_unhide_a_deleted_ledger_or_replace_a_projection(api):
    client, _, web, sessions = api
    _tx(api, "before-delete")
    assert _content(api)["items"][0]["syncId"] == "before-delete"  # warm cache
    deleted = _delete(api)
    with sessions() as db:
        ledger = db.scalar(select(Ledger).where(Ledger.external_id == "main"))
        # Reproduce the original bad log directly. No destructive repair is needed.
        db.add(SyncChange(
            ledger_id=ledger.id, user_id=ledger.user_id, entity_type="ledger_snapshot",
            entity_sync_id="main", action="upsert", payload_json=EMPTY,
            updated_at=ledger.created_at, updated_by_device_id="old-android",
        ))
        db.commit()
        assert projection.rebuild_all(db) == 0
        assert db.get(ReadTxProjection, (ledger.id, "before-delete")) is not None
        history = db.scalar(select(func.count()).select_from(SyncChange))

    _visible(api, "work")
    assert not _online(api)
    assert client.get(FEED, headers=web).status_code == 404
    assert client.get("/api/v1/read/ledgers/main/stats", headers=web).status_code == 404
    assert client.get("/api/v1/read/ledgers/work/stats", headers=web).json()["transaction_total"] == 0
    assert client.post(WRITE + "/transactions", headers=web, json={
        "base_change_id": 0, "tx_type": "expense", "amount": 42, "happened_at": AT,
    }).status_code == 404
    full = _full(api)
    assert full["snapshot"] is None and full["deleted_change_id"] == deleted
    assert full["latest_cursor"] >= deleted
    for key in ("main", "another-sync-id", "ledger_snapshot_restore"):
        stale = _change(key=key, payload=EMPTY, updated_at="2099-01-01T00:00:00Z")
        result = _submit(api, stale)["results"][0]
        assert result["status"] == "conflict" and result["reason"] == "ledger_deleted"
        assert result["change_id"] == result["winner"]["change_id"] == deleted
        assert result["winner"]["action"] == "delete"
    # A repeated web delete must not prune a mobile delete's history.
    retry = client.delete(WRITE, headers=web).json()
    assert retry["idempotency_replayed"] and retry["new_change_id"] == deleted
    with sessions() as db:
        assert db.scalar(select(func.count()).select_from(SyncChange)) == history


def test_tombstone_wins_inside_push_batch_and_isolated_retries_do_not_duplicate(api):
    _, _, _, sessions = api
    prior = _change("ledger", operation_id="rename", payload={"ledgerName": "Name"})
    original = _submit(api, prior)["results"][0]
    delete = _change(action="delete", operation_id="delete")
    ignored = [
        _change(payload={"content": json.dumps({"items": [{"syncId": "old"}]})}),
        _change("ledger", payload={"ledgerName": "Stale"}),
        _change("transaction", "t", payload={"syncId": "t", "amount": 1}),
        _change("budget", "b", payload={"syncId": "b", "amount": 2}),
    ]
    response = _submit(
        api, delete, *ignored, delete, _change("transaction", "t", "delete", operation_id="cascade"),
        _change("tag", "global", payload={"name": "global", "syncId": "global"}),
    )
    assert response["accepted"] == 4
    assert response["conflict_count"] == response["rejected"] == len(ignored)
    result = response["results"]
    deleted = result[0]["change_id"]
    assert deleted == result[-3]["change_id"] == result[-2]["change_id"]
    for row in result[1:5]:
        assert row["reason"] == "ledger_deleted" and row["status"] == "conflict"
        assert row["winner"]["entity_type"] == "ledger_snapshot"
        assert row["winner"]["change_id"] == row["change_id"] == deleted
    assert json.loads(_full(api, key="work")["snapshot"]["payload"]["content"])["tags"][0]["name"] == "global"
    retry, mismatch = _submit(api, prior, {**prior, "entity_sync_id": "other"})["results"]
    assert retry["status"] == "accepted" and retry["change_id"] == original["change_id"]
    assert retry["winner"]["change_id"] == deleted
    assert mismatch["reason"] == "operation_identity_mismatch"
    _visible(api, "work")
    with sessions() as db:
        assert db.scalar(select(func.count()).select_from(ReadTxProjection)) == 0
        assert db.scalar(select(func.max(SyncChange.change_id)).where(
            SyncChange.ledger_id == select(Ledger.id).where(Ledger.external_id == "main").scalar_subquery()
        )) == deleted


def test_pull_and_recent_preview_only_replay_tombstone_and_do_not_skip_other_pages(api):
    client, phone, _, sessions = api
    _tx(api, "gone")
    _tx(api, "kept", ledger="work")
    deleted = _delete(api)
    with sessions() as db:
        ledger = db.scalar(select(Ledger).where(Ledger.external_id == "main"))
        for kind in ("ledger", "ledger_snapshot", "budget"):
            db.add(SyncChange(
                ledger_id=ledger.id, user_id=ledger.user_id, entity_type=kind,
                entity_sync_id="main", action="upsert", payload_json=EMPTY,
                updated_at=ledger.created_at, updated_by_device_id="old-android",
            ))
        db.commit()
    _tx(api, "last", ledger="work")
    cursor, changes, recent = 0, [], []
    while True:
        response = client.get(PULL, headers=phone, params={
            "since": cursor, "limit": 1, "recent_limit": 10, "restore_device_id": "d1",
        })
        assert response.status_code == 200, response.text
        page = response.json()
        assert len(page["changes"]) == 1
        assert cursor < page["server_cursor"] == page["changes"][0]["change_id"]
        cursor = page["server_cursor"]
        changes.extend(page["changes"])
        recent.extend(page.get("recent_changes", []))
        if not page["has_more"]:
            break
    assert [c["change_id"] for c in changes if c["ledger_id"] == "main"] == [deleted]
    assert [(c["entity_type"], c["entity_sync_id"]) for c in changes] == [
        ("ledger", "work"), ("account", "bank"), ("transaction", "kept"),
        ("ledger_snapshot", "main"), ("transaction", "last"),
    ]
    assert recent and all(c["ledger_id"] != "main" for c in recent)
    idle = client.get(PULL, headers=phone, params={"since": cursor}).json()
    assert not idle["changes"] and idle["server_cursor"] == cursor


def test_only_explicit_owner_restore_can_replace_the_current_tombstone(api):
    client, phone, web, sessions = api
    _tx(api, "old")
    email = "editor@example.org"
    editor = {"Authorization": "Bearer " + _login(client, email, device_id="editor")}
    with sessions() as db:
        user_id = db.scalar(select(User.id).where(User.email == email))
        ledger_id = db.scalar(select(Ledger.id).where(Ledger.external_id == "main"))
        db.add(LedgerMember(ledger_id=ledger_id, user_id=user_id, role="editor"))
        db.commit()
    deleted = _delete(api)
    assert _full(api, headers=editor)["deleted_change_id"] == deleted
    restored = _change(restore_after_change_id=deleted, operation_id="restore", payload={
        "content": json.dumps({
            "items": [{"syncId": "replacement", "type": "income", "amount": 19, "happenedAt": AT}],
            "accounts": [{"syncId": "bank", "name": "stale"}],
        }),
    })
    assert _submit(api, restored, headers=editor, device="editor")["results"][0]["reason"] == "ledger_owner_required"
    assert _submit(api, {**restored, "restore_after_change_id": deleted + 1})["results"][0]["reason"] == "restore_version_mismatch"
    for payload in ({}, {"content": "invalid"}, {"content": '{"items":[{}]}'}):
        bad = _submit(api, {**restored, "payload": payload})["results"][0]
        assert bad["reason"] == "invalid_ledger_snapshot"
    assert _full(api)["deleted_change_id"] == deleted
    delayed = _change(action="delete", operation_id="retry-delete")
    assert _submit(api, delayed)["results"][0]["change_id"] == deleted
    accepted = _submit(api, restored)["results"][0]
    assert accepted["status"] == "accepted" and accepted["change_id"] > deleted
    assert _submit(api, restored)["results"][0]["change_id"] == accepted["change_id"]
    assert _submit(api, delayed)["results"][0]["change_id"] == deleted
    _visible(api, "main", "work")
    content = _content(api)
    assert [row["syncId"] for row in content["items"]] == ["replacement"]
    assert content["accounts"][0]["name"] == "bank"
    assert set(_online(api)) == {"replacement"}
    assert client.get(FEED, headers=web).status_code == 200
    pull = client.get(PULL, headers=phone).json()["changes"]
    assert [c["change_id"] for c in pull if c["ledger_id"] == "main"] == [accepted["change_id"]]
    newer = _submit(api, _change(action="delete", operation_id="delete-again"))["results"][0]["change_id"]
    assert newer > accepted["change_id"]
    assert _submit(api, {**restored, "operation_id": "delayed"})["results"][0]["reason"] == "restore_version_mismatch"
    assert _full(api)["deleted_change_id"] == newer


def test_web_delete_idempotency_survives_backup_restore_and_unauthorized_probe(api):
    client, _, web, sessions = api
    key = {**web, "Idempotency-Key": "remove-main"}
    deleted = client.delete(WRITE, headers=key).json()["new_change_id"]
    stranger = {"Authorization": "Bearer " + _login(client, "other@example.org", device_id="other")}
    for missing in (_full(api, key="absent"), _full(api, headers=stranger)):
        assert "deleted_change_id" not in missing and missing["snapshot"] is None
    assert _submit(api, _change(restore_after_change_id=deleted, payload=EMPTY),
                   headers=stranger, device="other")["results"][0]["reason"] == "ledger_unavailable"
    assert client.get("/api/v1/sync/ledgers", headers=stranger).json() == []
    assert _submit(api, _change(payload=EMPTY), headers=stranger, device="other")["accepted"] == 1
    assert _full(api, headers=stranger)["snapshot"] is not None
    assert _full(api)["deleted_change_id"] == deleted
    with sessions() as db:
        tombstone = db.get(SyncChange, deleted)
        backup = BackupSnapshot(
            user_id=tombstone.user_id, ledger_id=tombstone.ledger_id, snapshot_json=json.dumps(EMPTY),
        )
        db.add(backup)
        db.commit()
        restore_id = backup.id
    response = client.post("/api/v1/admin/backups/restore", headers=web, json={"snapshot_id": restore_id})
    assert response.status_code == 200, response.text
    retry = client.delete(WRITE, headers=key).json()
    assert retry["idempotency_replayed"] and retry["new_change_id"] == deleted
    _visible(api, "main", "work")
    assert _content(api)["items"] == []


def test_delayed_first_delivery_after_restore_cannot_delete_or_rewrite_recovered_rows(api):
    prior = _change("transaction", "invoice", payload={
        "syncId": "invoice", "type": "expense", "amount": 8, "happenedAt": AT,
    }, operation_id="original")
    original = _submit(api, prior)["results"][0]
    stale = [
        _change("transaction", "invoice", "delete", operation_id="delayed-cascade"),
        _change("transaction", "invoice", payload={"amount": 999}),
        _change("transaction", "omitted", payload={"syncId": "omitted", "amount": 12}),
        _change("budget", "month", "delete"),
        _change("ledger", payload={"ledgerName": "Old"}),
        _change(action="delete", operation_id="delayed-book-delete"),
    ]
    deleted = _delete(api)
    recovery = _change(restore_after_change_id=deleted, payload={"content": json.dumps({
        "items": [{"syncId": "invoice", "amount": 45, "type": "expense", "happenedAt": AT}],
        "budgets": [{"syncId": "month", "amount": 200, "period": "monthly"}],
    })})
    restored = _submit(api, recovery)["results"][0]["change_id"]
    response = _submit(api, prior, *stale)
    replay, *conflicts = response["results"]
    assert replay["status"] == "accepted" and replay["change_id"] == original["change_id"]
    assert response["conflict_count"] == len(stale)
    for attempt, conflict in zip(stale, conflicts, strict=True):
        assert conflict["status"] == "conflict" and conflict["change_id"] == restored
        winner = conflict["winner"]
        assert winner["entity_sync_id"] == attempt["entity_sync_id"]
        assert winner["entity_type"] == attempt["entity_type"]
    assert conflicts[0]["winner"]["payload"]["amount"] == 45
    assert conflicts[2]["winner"]["action"] == "delete"
    assert conflicts[3]["winner"]["payload"]["amount"] == 200
    _visible(api, "main", "work")
    snapshot = _content(api)
    assert snapshot["ledgerName"] == "main"
    assert [(tx["syncId"], tx["amount"]) for tx in snapshot["items"]] == [("invoice", 45)]
    assert snapshot["budgets"][0]["syncId"] == "month"
    # The restore floor must not block subsequent legitimate edits.
    edit = _change("transaction", "invoice", payload={"amount": 51})
    assert _submit(api, edit)["accepted"] == 1
    assert _content(api)["items"][0]["amount"] == 51


def test_legacy_backup_restores_numeric_ids_and_nullable_lists_without_leaking_owner_payload(api):
    client, phone, web, sessions = api
    email = "shared-backup@example.org"
    editor = {"Authorization": "Bearer " + _login(client, email, device_id="editor")}
    payload = {"content": json.dumps({
        "items": [{"syncId": 811, "type": "expense", "amount": 19, "happenedAt": AT}],
        "accounts": [{"syncId": "bank", "name": "Bank", "initialBalance": 2345}],
        "budgets": None, "categories": None, "tags": None,
    })}
    with sessions() as db:
        user_id = db.scalar(select(User.id).where(User.email == email))
        ledger = db.scalar(select(Ledger).where(Ledger.external_id == "main"))
        db.add(LedgerMember(ledger_id=ledger.id, user_id=user_id, role="editor"))
        backup = BackupSnapshot(user_id=ledger.user_id, ledger_id=ledger.id, snapshot_json=json.dumps(payload))
        db.add(backup)
        db.commit()
        key = backup.id
    deleted = _delete(api)
    # Old backup compatibility is limited to the server backup route.
    attempt = _submit(api, _change(restore_after_change_id=deleted, payload=payload))
    assert attempt["results"][0]["reason"] == "invalid_ledger_snapshot"
    response = client.post("/api/v1/admin/backups/restore", headers=web, json={"snapshot_id": key})
    assert response.status_code == 200, response.text
    restored = response.json()["change_id"]
    assert _content(api)["items"][0]["syncId"] == "811"
    assert _content(api)["accounts"][0]["initialBalance"] == 2345
    for headers in (phone, editor):
        page = client.get(PULL, headers=headers, params={"since": deleted}).json()
        assert page["server_cursor"] == restored
        marker, = page["changes"]
        assert marker["entity_sync_id"] == "ledger_snapshot_restore"
        assert marker["action"] == "upsert"
        assert marker["payload"] == (payload if headers == phone else {})
    safe = json.loads(_full(api, headers=editor)["snapshot"]["payload"]["content"])
    assert safe["items"][0]["syncId"] == "811"
    assert safe["accounts"][0]["initialBalance"] == 0


def test_ledger_list_batches_metadata_without_scanning_all_history(api):
    from sqlalchemy import event

    client, phone, _, sessions = api
    _tx(api, "tx")
    with sessions() as db:
        engine = db.get_bind()
    queries = []

    def capture(_connection, _cursor, statement, *_args):
        if "sync_changes" in statement or "read_tx_projection" in statement:
            queries.append(statement.lower())

    event.listen(engine, "before_cursor_execute", capture)
    try:
        response = client.get("/api/v1/sync/ledgers", headers=phone)
    finally:
        event.remove(engine, "before_cursor_execute", capture)
    assert response.status_code == 200
    assert {row["ledger_id"]: row["size"] for row in response.json()} == {"main": 812, "work": 512}
    assert len(queries) == 1
    assert "group by" not in queries[0] and "order by sync_changes.change_id desc" in queries[0]
