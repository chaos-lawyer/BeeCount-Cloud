"""The optional recent view is not a replay page or a cursor acknowledgement."""
from datetime import datetime, timezone

from sqlalchemy import event, select
from test_account_hidden_sync import _login, _push
from test_web_local_changes import api as api

from src.models import Ledger, LedgerMember, SyncChange, SyncCursor, User, UserTagProjection

PATH = "/api/v1/sync/pull"


def _pull(api, **params):
    client, phone, _, _ = api
    response = client.get(PATH, headers=phone, params=params)
    assert response.status_code == 200, response.text
    return response.json()


def _tx(api, key, day, *, book="main", device="d1", **extras):
    client, phone, _, _ = api
    _push(client, phone, book, "transaction", key, {
        "syncId": key, "type": "expense", "amount": 12.5,
        "happenedAt": f"2026-01-{day:02}T10:00:00Z", **extras,
    }, device_id=device)


def _ids(changes):
    return [row["entity_sync_id"] for row in changes]


def test_optional_preview_preserves_original_page_and_every_cursor(api):
    client, phone, _, sessions = api
    _tx(api, "late", 20)
    _tx(api, "backdated", 1)
    normal = _pull(api, limit=1, restore_device_id="d1")
    assert set(normal) == {"changes", "server_cursor", "has_more"}
    assert _pull(api, limit=1, recent_limit=0) == normal
    for bound in (-1, 101):
        assert client.get(PATH, headers=phone, params={"recent_limit": bound}).status_code == 422

    def cursors():
        with sessions() as db:
            return dict(db.execute(select(SyncCursor.ledger_external_id, SyncCursor.last_cursor)
                                   .where(SyncCursor.device_id == "d1")).all())

    before = cursors()
    assert before
    page = _pull(api, limit=1, recent_limit=1, restore_device_id="d1")
    assert cursors() == before
    recent = page.pop("recent_changes")
    assert page == normal
    assert _ids(recent) == ["late"]
    assert recent[0]["change_id"] > page["server_cursor"]
    tail = _pull(api, since=page["server_cursor"], recent_limit=100, restore_device_id="d1")
    assert not tail["has_more"] and "recent_changes" not in tail
    assert recent[0] in tail["changes"]
    assert _ids(tail["changes"])[-2:] == ["late", "backdated"]


def test_stable_order_current_dependencies_delete_and_scoped_identity(api):
    client, phone, _, _ = api
    _push(client, phone, None, "category", "parent", {"name": "Dining", "kind": "expense", "level": 1})
    _push(client, phone, None, "category", "child", {
        "name": "Supper", "kind": "expense", "level": 2, "parentSyncId": "parent",
    })
    _push(client, phone, None, "tag", "weekend", {"name": "Weekend"})
    refs = {"categoryId": "child", "tagIds": ["weekend"], "accountId": "bank"}
    _tx(api, "equal", 22, **refs)
    _tx(api, "equal", 22, book="work", **refs)
    _tx(api, "same", 25, **refs)
    _tx(api, "gone", 31)
    _push(client, phone, "main", "transaction", "gone", {}, action="delete")
    _tx(api, "same", 2, **refs)
    _push(client, phone, None, "category", "parent", {"name": "Food", "kind": "expense", "level": 1})

    page = _pull(api, limit=1, recent_limit=3)
    recent = page["recent_changes"]
    assert _ids(recent) == ["bank", "weekend", "parent", "child", "equal", "equal", "same"]
    assert recent[2]["payload"]["name"] == "Food"
    assert [(row["scope"], row["ledger_id"]) for row in recent[:4]] == [("user", "__user_global__")] * 4
    assert [row["ledger_id"] for row in recent[4:]] == ["work", "main", "main"]
    assert all(row["action"] == "upsert" and row["change_id"] > page["server_cursor"] for row in recent)
    assert recent[-1]["payload"]["happenedAt"].startswith("2026-01-02")
    assert _pull(api, limit=1, recent_limit=3) == page
    # Once the bank event is covered by the page, it stays out of the preview.
    assert "bank" not in _ids(_pull(api, limit=3, recent_limit=3)["recent_changes"])


def test_restore_includes_own_changes_incremental_filters_latest_not_previous(api):
    client, phone, _, _ = api
    _login(client, "replica@example.org", device_id="d2")
    _tx(api, "covered", 2, device="d2")
    _tx(api, "changed", 4, device="d2")
    _tx(api, "changed", 5, device="d1")
    _tx(api, "remote", 3, device="d2")
    _tx(api, "local", 8, device="d1")
    normal = _pull(api, since=1, device_id="d1", limit=1, recent_limit=10)
    assert _ids(normal["changes"]) == ["covered"]
    assert _ids(normal["recent_changes"]) == ["remote"]
    restore = _pull(api, since=1, restore_device_id="d1", limit=1, recent_limit=10)
    assert _ids(restore["recent_changes"]) == ["local", "changed", "remote", "covered"]
    assert client.get(PATH, headers=phone, params={"recent_limit": 1, "device_id": "bad"}).status_code == 401


def test_only_visible_books_and_no_private_owner_dictionary_on_shared_transactions(api):
    client, phone, _, sessions = api
    outsider = {"Authorization": "Bearer " + _login(client, "elsewhere@example.org", device_id="elsewhere")}
    _push(client, outsider, None, "account", "bank", {"name": "private bank"}, device_id="elsewhere")
    for key in ("private", "shared"):
        _push(client, outsider, key, "ledger", key, {"ledgerName": key}, device_id="elsewhere")
        _tx((client, outsider, None, sessions), key, 30, device="elsewhere", book=key, accountId="bank")
    assert _pull(api, limit=1, recent_limit=10)["recent_changes"] == []
    with sessions.begin() as db:
        owner = db.scalar(select(User.id).where(User.email == "replica@example.org"))
        shared = db.scalar(select(Ledger.id).where(Ledger.external_id == "shared"))
        db.add(LedgerMember(user_id=owner, ledger_id=shared, role="viewer"))
    result = _pull(api, limit=1, recent_limit=10)["recent_changes"]
    assert _ids(result) == ["shared"]
    assert result[0]["scope"] == "ledger" and result[0]["ledger_id"] == "shared"
    assert "private bank" not in str(result)


def test_incomplete_latest_patches_and_unresolved_dependencies_stay_on_normal_path(api):
    client, phone, _, _ = api
    complete = {
        "currencyCode": "USD", "nativeAmount": 85, "accountId": "bank",
        "financialDetails": {"discount_minor": 25},
        "attachments": [{"fileName": "receipt.png", "sortOrder": 2}],
    }
    _tx(api, "complete", 1, **complete)
    for day, field in enumerate(complete, 2):
        _tx(api, field, day, **complete)
        _tx(api, field, day, **{k: v for k, v in complete.items() if k != field})
    _tx(api, "partial", 20)
    _push(client, phone, "main", "transaction", "partial", {"note": "only note"})
    _tx(api, "unknown", 31, accountId="no-such-account")
    result = _pull(api, limit=1, recent_limit=20)
    assert _ids(result["recent_changes"]) == ["bank", "complete"]
    payload = result["recent_changes"][-1]["payload"]
    assert payload["financialDetails"]["discount_minor"] == 25
    normal = _pull(api, since=result["server_cursor"])["changes"]
    assert result["recent_changes"][-1] in normal
    assert "partial" in _ids(normal)


def test_batched_dictionary_lookups_and_500_entry_limit_do_not_split_dependencies(api):
    _, _, _, sessions = api
    tags = [f"tag-{i}" for i in range(500)]
    with sessions.begin() as db:
        user = db.scalar(select(User.id).where(User.email == "replica@example.org"))
        changes = [
            SyncChange(user_id=user, scope="user", entity_type="tag", entity_sync_id=key, action="upsert",
                       payload_json={"name": key}, updated_at=datetime.now(timezone.utc))
            for key in tags
        ]
        db.add_all(changes)
        db.flush()
        db.add_all(UserTagProjection(user_id=user, sync_id=change.entity_sync_id, name=change.entity_sync_id,
                                     source_change_id=change.change_id) for change in changes)
        engine = db.get_bind()
    _tx(api, "fits", 29, tagIds=tags[:-1])
    _tx(api, "oversized", 30, tagIds=tags)
    _tx(api, "older", 28)
    statements = []

    def collect(conn, cursor, statement, params, context, many):
        if statement.startswith("SELECT"):
            statements.append(statement)

    event.listen(engine, "before_cursor_execute", collect)
    try:
        normal = _pull(api, limit=1)
        count = len(statements)
        statements.clear()
        recent = _pull(api, limit=1, recent_limit=100)
        assert len(statements) - count <= 4
    finally:
        event.remove(engine, "before_cursor_execute", collect)
    preview = recent.pop("recent_changes")
    assert recent == normal
    assert len(preview) == 500
    assert _ids(preview) == tags[:-1] + ["fits"]


def test_legacy_transfer_without_category_id_keeps_names_and_both_account_dependencies(api):
    client, phone, _, _ = api
    _push(client, phone, None, "account", "cash", {"name": "Cash"})
    _push(client, phone, None, "category", "unrelated", {"name": "其它", "kind": "expense"})
    _tx(api, "legacy", 20, type="transfer", categoryName="其它",
        fromAccountId="bank", toAccountId="cash", fromAccountName="bank", toAccountName="Cash")
    page = _pull(api, limit=1, recent_limit=1)
    recent = page["recent_changes"]
    assert _ids(recent) == ["bank", "cash", "legacy"]
    assert not recent[-1]["payload"].get("categoryId")
    assert recent[-1]["payload"]["categoryName"] == "其它"
