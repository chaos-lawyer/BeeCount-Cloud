"""HTTP contract for private statement review, using synthetic mail and real sync endpoints."""

from concurrent.futures import ThreadPoolExecutor
from datetime import datetime, timezone
from email.message import EmailMessage
from threading import Barrier
from types import SimpleNamespace
from unittest.mock import AsyncMock

import pytest
from fastapi import FastAPI, HTTPException
from fastapi.testclient import TestClient
from sqlalchemy import create_engine, func, select
from sqlalchemy.orm import sessionmaker
from sqlalchemy.pool import QueuePool

from src.database import Base, get_db
from src.models import (
    AuditLog,
    BankStatement,
    Device,
    Ledger,
    LedgerMember,
    ReadTxProjection,
    StatementLine,
    StatementReceipt,
    SyncChange,
    User,
    UserAccountProjection,
    UserCategoryProjection,
)
from src.routers import reconciliation, sync
from src.routers.reconciliation import endpoints
from src.security import SCOPE_APP_WRITE, SCOPE_WEB_READ, SCOPE_WEB_WRITE, create_access_token

ROOT = "/api/v1/reconciliation"
ROWS = [(2, "水果铺", 1234), (3, "书店", 986), (8, "文具", 327), (9, "跨期", 750)]
CREATE = {"action": "create", "category_id": "food"}
IGNORE = {"action": "ignore", "reason": "已在其他账本记录"}


def _mail(rows=ROWS, *, delta=0, year=2031, cards=None):
    def row(*cells):
        return "<tr>" + "".join(f"<td>{c}</td>" for c in cells) + "</tr>"

    def money(minor):
        return f"{'-' if minor < 0 else ''}{abs(minor) // 100}.{abs(minor) % 100:02}"

    balance = 10000 + sum(amount for _, _, amount in rows) + delta
    entries = "".join(
        row(f"01/{day:02}", f"01/{day:02}", (cards or {}).get(day, "0033"), desc, money(amount))
        for day, desc, amount in rows
    )
    mail = EmailMessage()
    mail["Subject"] = "private-subject"
    mail.set_content(
        "<table>"
        + row("光大银行信用卡")
        + row("账单周期", f"{year}/01/01-{year}/01/31")
        + row("上期欠款余额：100.00")
        + "</table><table>"
        + row("交易日", "记账日", "卡号末四位", "交易说明", "金额 Amount(RMB)")
        + entries
        + "</table><table>"
        + row("本期欠款余额：" + money(balance))
        + "</table>",
        subtype="html",
    )
    return mail.as_bytes()


def _auth(user="owner", scopes=(SCOPE_WEB_READ, SCOPE_WEB_WRITE), *, device_id=None):
    token, _ = create_access_token(
        user, scopes=list(scopes), client_type="app" if SCOPE_APP_WRITE in scopes else "web",
        device_id=device_id or ("phone" if user == "owner" else "other-phone"),
    )
    return {"Authorization": f"Bearer {token}"}


def _ok(response):
    assert response.status_code == 200, response.text
    return response.json()


def _error(response, status, code):
    assert response.status_code == status, response.text
    assert response.json()["detail"] == code


def _upload(client, raw=None, **kwargs):
    data = _mail() if raw is None else raw
    return client.post(
        ROOT + "/uploads", files={"file": ("fake.eml", data, "message/rfc822")}, **kwargs
    )


def _mobile_tx(client, tx, day, amount, note, *, utc_time="02:33:00"):
    response = client.post(
        "/api/v1/sync/push",
        headers=_auth(scopes=[SCOPE_APP_WRITE]),
        json={
            "device_id": "phone",
            "changes": [
                {
                    "ledger_id": "mine",
                    "entity_type": "transaction",
                    "entity_sync_id": tx,
                    "action": "upsert",
                    "updated_at": datetime.now(timezone.utc).isoformat(),
                    "payload": {
                        "syncId": tx,
                        "type": "expense",
                        "amount": amount,
                        "currencyCode": "CNY",
                        "happenedAt": f"2031-01-{day:02}T{utc_time}Z",
                        "note": note,
                        "accountId": "card",
                        "accountName": "Card",
                        "categoryId": "food",
                        "categoryName": "Food",
                        "excludeFromBudget": True,
                    },
                }
            ],
        },
    )
    assert _ok(response)["accepted"] == 1


def _pull(client, since=0):
    return _ok(
        client.get(
            "/api/v1/sync/pull", params={"since": since}, headers=_auth(scopes=[SCOPE_APP_WRITE])
        )
    )["changes"]


@pytest.fixture
def api():
    # No src.main bootstrap, schedulers or device callbacks against the configured database.
    # Queue concurrent requests on one in-memory connection. StaticPool would let
    # two worker threads begin independent transactions on that very same connection.
    engine = create_engine(
        "sqlite://",
        connect_args={"check_same_thread": False},
        poolclass=QueuePool,
        pool_size=1,
        max_overflow=0,
        pool_timeout=3,
    )
    Base.metadata.create_all(engine)
    sessions = sessionmaker(engine, autoflush=False)
    with sessions.begin() as db:
        # Flush parents first so the same fixture also works on databases
        # that enforce immediate foreign keys (including PostgreSQL).
        db.add_all([
            User(id="owner", email="owner@example.test", password_hash="unused"),
            User(id="other", email="other@example.test", password_hash="unused", is_admin=True),
        ])
        db.flush()
        db.add_all([
            Device(id="phone", user_id="owner"),
            Device(id="other-phone", user_id="other"),
            Ledger(id="L", external_id="mine", user_id="owner"),
            Ledger(id="S", external_id="shared", user_id="owner"),
            Ledger(id="T", external_id="theirs", user_id="other"),
        ])
        db.flush()
        db.add_all(
            [
                LedgerMember(ledger_id="L", user_id="owner", role="owner"),
                LedgerMember(ledger_id="S", user_id="owner", role="owner"),
                LedgerMember(ledger_id="S", user_id="other", role="editor"),
                LedgerMember(ledger_id="T", user_id="other", role="owner"),
                UserCategoryProjection(
                    user_id="owner", sync_id="food", name="Food", kind="expense"
                ),
            ]
        )
        for uid, key, kind in [
            ("owner", "card", "credit_card"),
            ("owner", "bank", "bank_card"),
            ("owner", "card2", "credit_card"),
            ("other", "foreign", "credit_card"),
        ]:
            db.add(
                UserAccountProjection(
                    user_id=uid, sync_id=key, name=key.title(), currency="CNY", account_type=kind
                )
            )

    def connection():
        with sessions() as db:
            yield db

    app = FastAPI()
    app.include_router(reconciliation.router, prefix=ROOT)
    app.include_router(sync.router, prefix="/api/v1/sync")
    app.dependency_overrides[get_db] = connection
    app.state.ws_manager = SimpleNamespace(broadcast_to_user=AsyncMock(), disconnect_device=AsyncMock())
    with TestClient(app, headers=_auth()) as client:
        yield client, sessions, app.state.ws_manager.broadcast_to_user
    engine.dispose()


def _bound(client, raw=None):
    s = _ok(_upload(client, raw))
    path = ROOT + "/statements/" + s["id"]
    detail = _ok(
        client.put(
            path + "/bindings",
            json={"version": s["version"], "ledger_id": "mine", "bindings": {"0033": "card"}},
        )
    )
    assert detail["status"] == "pending"
    return path, detail


def _draft(client, path, version, drafts):
    result = _ok(client.put(path + "/draft", json={"version": version, "drafts": drafts}))
    return {"version": result["version"], "line_ids": list(drafts)}


def _preview(client, path, selection):
    result = _ok(client.post(path + "/preview", json=selection))
    return result, {**selection, "preview_id": result["preview_id"]}


def _commit(client, path, body, key="commit-key"):
    return client.post(path + "/commit", headers={"Idempotency-Key": key}, json=body)


def test_private_upload_scope_ownership_and_content_deduplication(api):
    c, sessions, _ = api
    app = _auth(scopes=[SCOPE_APP_WRITE])
    readonly = _auth(scopes=[SCOPE_WEB_READ])
    other = _auth("other")
    assert c.get(ROOT + "/statements", headers=app).status_code == 403
    assert _upload(c, headers=readonly).status_code == 403
    assert _upload(c, headers=app).status_code == 403
    _error(_upload(c, b"private-subject"), 422, "INVALID_STATEMENT")
    rows = [*ROWS, ROWS[0]]
    s = _ok(_upload(c, _mail(rows)))
    assert s["total"] == 5 and not s["duplicate"] and s["status"] == "unbound"
    again = _ok(_upload(c, b"X-Delivery: retry\r\n" + _mail(rows[::-1])))
    assert again["duplicate"] and again["id"] == s["id"]
    path = ROOT + "/statements/" + s["id"]
    res = c.get(path, headers=readonly)
    assert res.headers["cache-control"] == "no-store"
    statement = _ok(res)
    assert "private-subject" not in res.text
    assert len({line["id"] for line in statement["lines"]}) == 5
    assert [x["id"] for x in statement["ledgers"]] == ["mine"]
    assert all(x["id"] != "foreign" for x in statement["accounts"])
    assert all(not line["candidates"] for line in statement["lines"])
    selection = {"version": s["version"], "line_ids": [statement["lines"][0]["id"]]}
    _error(c.post(path + "/preview", json=selection), 422, "INVALID_BINDINGS")
    assert c.post(path + "/preview", json=selection, headers=readonly).status_code == 403
    assert _ok(c.get(ROOT + "/statements", headers=other)) == []
    _error(c.get(path, headers=other), 404, "STATEMENT_NOT_FOUND")
    _error(c.post(path + "/preview", json=selection, headers=other), 404, "STATEMENT_NOT_FOUND")
    _error(
        c.post(path + "/transactions/search", json={}, headers=other), 404, "STATEMENT_NOT_FOUND"
    )
    assert _ok(_upload(c, _mail(rows), headers=other))["id"] != s["id"]
    for ledger, card in [
        ("shared", "card"),
        ("theirs", "card"),
        ("mine", "foreign"),
        ("mine", "bank"),
    ]:
        bind = {"ledger_id": ledger, "bindings": {"0033": card}, "version": s["version"]}
        _error(c.put(path + "/bindings", json=bind), 422, "INVALID_BINDINGS")
    assert _pull(c) == []
    with sessions() as db:
        assert db.scalar(select(func.count()).select_from(BankStatement)) == 2
        assert db.scalar(select(func.count()).select_from(StatementLine)) == 10
        assert db.scalar(select(ReadTxProjection)) is None


def test_review_links_corrects_creates_ignores_and_syncs_only_confirmed_fields(api):
    c, sessions, ws = api
    _mobile_tx(c, "linked", 2, 12.34, "水果铺")
    _mobile_tx(c, "wrong", 3, 8.69, "书店")
    _mobile_tx(c, "other", 24, 61, "下期结算")
    cursor = _pull(c)[-1]["change_id"]
    path, statement = _bound(c)
    first, second, third, fourth = statement["lines"]
    assert first["match"] == "exact" and second["candidates"][0]["reason"] == "amount"
    assert third["match"] == fourth["match"] == "missing"
    assert [tx["id"] for tx in statement["ledger_only"]] == ["other"]
    plan = _draft(
        c,
        path,
        statement["version"],
        {
            first["id"]: {
                "action": "link",
                "tx_id": "linked",
                "draft_note": "private-link-note",
                "revision": first["candidates"][0]["revision"],
            },
            second["id"]: {
                "action": "update",
                "tx_id": "wrong",
                "fields": ["amount"],
                "revision": second["candidates"][0]["revision"],
                "draft_note": "private-note",
            },
            third["id"]: {**CREATE, "draft_note": "  文具转账  "},
            fourth["id"]: IGNORE,
        },
    )
    preview, body = _preview(c, path, plan)
    assert preview["impacts"] == {"card": -444}
    assert preview["items"][1]["after"]["note"] == "书店"
    assert preview["items"][2]["after"]["note"] == "文具转账"
    assert _pull(c, cursor) == []
    ws.reset_mock()
    result = _ok(_commit(c, path, body))
    assert result["processed"] == 4 and result["change_id"] > cursor
    assert _ok(_commit(c, path, body)) == result
    _error(_commit(c, path, {**body, "preview_id": "0" * 64}), 409, "IDEMPOTENCY_CONFLICT")
    _error(_commit(c, path, body, "other-key"), 409, "STALE_VERSION")
    tx_events = [call.args for call in ws.await_args_list if call.args[1]["type"] == "sync_change"]
    assert len(tx_events) == 1 and tx_events[0][0] == "owner"
    assert tx_events[0][1]["serverCursor"] == result["change_id"]
    assert "private" not in str(tx_events)
    changes = _pull(c, cursor)
    assert len(changes) == 2 and all(x["entity_type"] == "transaction" for x in changes)
    assert "private" not in str(changes) and "draft_note" not in str(changes)
    final = _ok(c.get(path))
    assert final["status"] == "complete"
    created_id = final["lines"][2]["result"]["tx_id"]
    assert {x["entity_sync_id"] for x in changes} == {"wrong", created_id}
    with sessions() as db:
        assert db.get(ReadTxProjection, ("L", "linked")).note == "水果铺"
        revised = db.get(ReadTxProjection, ("L", "wrong"))
        assert revised.amount == 9.86 and revised.note == "书店" and revised.exclude_from_budget
        assert db.get(ReadTxProjection, ("L", created_id)).note == "文具转账"
        receipt = db.get(StatementReceipt, ("owner", "commit-key"))
        assert receipt.response == result and "文具" not in str(receipt.response)
        audit = db.scalars(select(AuditLog).where(AuditLog.action == "reconciliation_commit")).one()
        assert "private" not in str(audit.metadata_json) and "文具" not in str(audit.metadata_json)
    opened = _ok(
        c.post(path + "/reopen", json={"version": result["version"], "line_ids": [third["id"]]})
    )
    assert opened["processed"] == 3 and opened["lines"][2]["result"] is None
    assert opened["lines"][2]["candidates"][0]["id"] == created_id
    assert _pull(c, result["change_id"]) == []


def test_note_only_draft_cas_rebinding_and_explicit_clear_in_sync(api):
    c, _, _ = api
    _mobile_tx(c, "orig", 2, 12.34, "水果铺")
    path, statement = _bound(c)
    line = statement["lines"][0]
    line_id = line["id"]
    initial = statement["version"]
    save = _draft(c, path, initial, {line_id: {"draft_note": "临时备注"}})
    _error(c.post(path + "/preview", json=save), 422, "INVALID_ACTION")
    stale = {"version": initial, "drafts": {line_id: {"draft_note": "另一设备"}}}
    _error(c.put(path + "/draft", json=stale), 409, "STALE_VERSION")
    assert _ok(c.get(path))["lines"][0]["draft"] == {"draft_note": "临时备注"}
    edit = {
        "action": "update",
        "tx_id": "orig",
        "revision": line["candidates"][0]["revision"],
        "write_note": True,
        "draft_note": "临时备注",
    }
    plan = _draft(c, path, save["version"], {line_id: edit})
    _, old_body = _preview(c, path, plan)
    clear = {**edit, "draft_note": ""}
    changed = _draft(c, path, plan["version"], {line_id: clear})
    _error(_commit(c, path, old_body), 409, "STALE_VERSION")
    _error(_commit(c, path, {**old_body, "version": changed["version"]}), 409, "PREVIEW_CHANGED")
    # Rebasing a statement onto another card must not carry over a selected transaction.
    for card in ["card2", "card"]:
        changed = _ok(
            c.put(
                path + "/bindings",
                json={
                    "version": changed["version"],
                    "ledger_id": "mine",
                    "bindings": {"0033": card},
                },
            )
        )
        assert changed["lines"][0]["draft"] == {"draft_note": ""}
        assert changed["lines"][0]["description"] == "水果铺"
    plan = _draft(c, path, changed["version"], {line_id: clear})
    preview, body = _preview(c, path, plan)
    assert preview["items"][0]["before"]["note"] == "水果铺"
    assert preview["items"][0]["after"]["note"] is None
    assert preview["impacts"] == {}
    cursor = edit["revision"]
    assert _pull(c, cursor) == []
    _ok(_commit(c, path, body))
    (event,) = _pull(c, cursor)
    assert event["entity_sync_id"] == "orig" and event["payload"]["note"] is None
    assert event["payload"]["amount"] == 12.34
    assert _ok(c.get(path))["lines"][0]["current_tx"]["note"] is None


def test_create_after_mobile_upload_requires_new_preview_even_with_duplicate_reason(api):
    c, sessions, _ = api
    path, statement = _bound(c)
    line = statement["lines"][0]["id"]
    choice = {**CREATE, "reason": "两次购物", "draft_note": "第二次"}
    selection = _draft(c, path, statement["version"], {line: choice})
    _, body = _preview(c, path, selection)
    _mobile_tx(c, "phone-added", 2, 12.34, "水果铺")
    _error(_commit(c, path, body), 409, "PREVIEW_CHANGED")
    current = _ok(c.get(path))
    assert current["lines"][0]["draft"] == choice and current["processed"] == 0
    assert current["lines"][0]["candidates"][0]["id"] == "phone-added"
    blocked = _draft(c, path, current["version"], {line: CREATE})
    _error(c.post(path + "/preview", json=blocked), 409, "POSSIBLE_DUPLICATE")
    with sessions() as db:
        assert db.scalar(select(StatementReceipt)) is None
        assert db.scalar(select(func.count()).select_from(ReadTxProjection)) == 1


def test_new_revision_and_ledger_sharing_invalidate_pending_writes(api):
    c, sessions, _ = api
    _mobile_tx(c, "before", 2, 12.34, "水果铺")
    path, s = _bound(c)
    line = s["lines"][0]
    selection = _draft(
        c,
        path,
        s["version"],
        {
            line["id"]: {
                "action": "link",
                "tx_id": "before",
                "revision": line["candidates"][0]["revision"],
            },
        },
    )
    _, body = _preview(c, path, selection)
    _mobile_tx(c, "before", 2, 17.99, "手机修订")
    _error(_commit(c, path, body), 409, "TRANSACTION_CHANGED")
    activity = _ok(c.get(path))
    assert activity["lines"][0]["draft"]["tx_id"] == "before"
    other = activity["lines"][1]["id"]
    selection = _draft(c, path, activity["version"], {other: CREATE})
    _, body = _preview(c, path, selection)
    with sessions.begin() as db:
        db.add(LedgerMember(ledger_id="L", user_id="other", role="editor"))
    _error(_commit(c, path, body), 422, "INVALID_BINDINGS")
    _error(c.post(path + "/transactions/search", json={}), 422, "INVALID_BINDINGS")
    assert _ok(c.get(path))["status"] == "unbound"
    assert len(_pull(c)) == 2


def test_batch_error_rolls_back_projection_sync_receipt_status_and_retains_drafts(api, monkeypatch):
    c, sessions, ws = api
    path, s = _bound(c)
    drafts = {line["id"]: {**CREATE, "draft_note": "keep this"} for line in s["lines"][:2]}
    selection = _draft(c, path, s["version"], drafts)
    _, body = _preview(c, path, selection)
    real_write = endpoints.apply_transaction
    writes = []

    def fail_second(*args, **kwargs):
        writes.append(real_write(*args, **kwargs))
        if len(writes) == 2:
            raise HTTPException(409, "SIMULATED_FAILURE")
        return writes[-1]

    ws.reset_mock()
    with monkeypatch.context() as scoped:
        scoped.setattr(endpoints, "apply_transaction", fail_second)
        _error(_commit(c, path, body), 409, "SIMULATED_FAILURE")
    assert len(writes) == 2
    assert not ws.await_count
    with sessions() as db:
        for model in [ReadTxProjection, SyncChange, StatementReceipt, AuditLog]:
            assert db.scalar(select(model)) is None
    current = _ok(c.get(path))
    assert current["processed"] == 0 and current["version"] == selection["version"]
    assert {x["id"]: x["draft"] for x in current["lines"][:2]} == drafts
    assert _ok(_commit(c, path, body))["processed"] == 2
    assert len(_pull(c)) == 2


def test_one_target_cannot_be_linked_twice_or_replayed_under_new_key(api):
    c, _, _ = api
    _mobile_tx(c, "unique", 2, 12.34, "水果铺")
    path, s = _bound(c, _mail([ROWS[0], ROWS[0]]))
    first, second = s["lines"]
    assert first["match"] == second["match"] == "multiple"
    link = {"action": "link", "tx_id": "unique", "revision": first["candidates"][0]["revision"]}
    plan = _draft(c, path, s["version"], {first["id"]: link, second["id"]: link})
    _error(c.post(path + "/preview", json=plan), 409, "ALREADY_LINKED")
    _, body = _preview(c, path, {**plan, "line_ids": [first["id"]]})
    result = _ok(_commit(c, path, body))
    assert result["processed"] == 1 and result["change_id"] is None
    _error(_commit(c, path, body, "fresh-key"), 409, "STALE_VERSION")
    _error(
        c.post(path + "/preview", json={"line_ids": [second["id"]], "version": result["version"]}),
        409,
        "ALREADY_LINKED",
    )
    assert _pull(c, link["revision"]) == []


def test_unverified_content_and_true_correction_are_isolated(api):
    c, _, _ = api
    path, s = _bound(c)
    line = s["lines"][0]["id"]
    plan = _draft(c, path, s["version"], {line: CREATE})
    _, body = _preview(c, path, plan)
    malformed = _ok(_upload(c, _mail(delta=1)))
    assert malformed["status"] == "invalid" and not malformed["verified"]
    bad = ROOT + "/statements/" + malformed["id"]
    invalid_line = _ok(c.get(bad))["lines"][0]["id"]
    _error(
        c.post(
            bad + "/preview", json={"version": malformed["version"], "line_ids": [invalid_line]}
        ),
        422,
        "UNVERIFIED",
    )
    assert _ok(c.get(path))["status"] == "pending"
    corrected = _ok(_upload(c, _mail([(2, "更正版", 1235), *ROWS[1:]])))
    assert corrected["status"] == "conflict"
    assert _ok(c.get(path))["status"] == "conflict"
    _error(_commit(c, path, body), 409, "STALE_VERSION")
    assert _pull(c) == []


def test_transfer_and_refund_require_payer_and_original(api):
    c, _, _ = api
    _mobile_tx(c, "purchase", 2, 12.34, "水果铺")
    path, s = _bound(c, _mail([(5, "还款", -3500), (7, "退款", -200)]))
    transfer, refund = (line["id"] for line in s["lines"])
    invalid = _draft(c, path, s["version"], {transfer: {"action": "create"}})
    _error(c.post(path + "/preview", json=invalid), 422, "INVALID_ACCOUNT")
    invalid = _draft(c, path, invalid["version"], {refund: {"action": "create"}})
    _error(c.post(path + "/preview", json=invalid), 422, "INVALID_ORIGINAL")
    plan = _draft(
        c,
        path,
        invalid["version"],
        {
            transfer: {"action": "create", "from_account_id": "bank"},
            refund: {"action": "create", "original_id": "purchase", "draft_note": "退回"},
        },
    )
    preview, body = _preview(c, path, plan)
    assert preview["impacts"] == {"card": 3700, "bank": -3500}
    _ok(_commit(c, path, body))
    details = _ok(c.get(path))
    payment, receipt = [line["current_tx"] for line in details["lines"]]
    assert (payment["type"], payment["from_account_id"], payment["account_id"]) == (
        "transfer",
        "bank",
        "card",
    )
    assert receipt["type"] == "income" and receipt["note"] == "退回"
    assert _pull(c)[-2]["payload"]["financialDetails"]["is_repayment"] is True
    assert _pull(c)[-1]["payload"]["financialDetails"]["original_transaction_id"] == "purchase"


def test_two_web_tabs_retrying_identical_requests_receive_one_receipt(api):
    c, sessions, _ = api

    def pair(request):
        barrier = Barrier(2, timeout=5)

        def send():
            barrier.wait()
            return _ok(request())

        with ThreadPoolExecutor(max_workers=2) as threads:
            futures = [threads.submit(send) for _ in range(2)]
            return [job.result(timeout=10) for job in futures]

    first, second = pair(lambda: _upload(c))
    assert first["id"] == second["id"]
    assert first["duplicate"] != second["duplicate"]
    path, s = _bound(c)
    plan = _draft(c, path, s["version"], {s["lines"][0]["id"]: CREATE})
    _, body = _preview(c, path, plan)
    first, second = pair(lambda: _commit(c, path, body))
    assert first == second and first["processed"] == 1
    assert len(_pull(c)) == 1
    with sessions() as db:
        for model in (BankStatement, StatementReceipt, ReadTxProjection, SyncChange):
            assert db.scalar(select(func.count()).select_from(model)) == 1


def test_reference_only_installment_cannot_be_written_and_ignored_row_does_not_sync(api):
    c, _, _ = api
    message = EmailMessage()
    message.set_content(
        """
        <table>
          <tr><td>交通银行信用卡</td><td>2031/01/01-2031/01/31</td></tr>
          <tr><td>¥3.00</td><td></td><td>¥0.00</td><td></td><td>¥0.00</td><td></td>
              <td>¥3.00</td><td></td><td>¥0.00</td><td></td><td>¥0.00</td></tr>
          <tr><td>消费、取现、其他费用明细</td></tr>
          <tr><td>已转分期的商户分期不计入本期账单总额</td></tr>
          <tr><td></td><td>交易日期</td><td>记账日期</td><td>卡末四位</td>
              <td>交易说明</td><td>交易金额</td><td>入账金额</td></tr>
          <tr><td></td><td>01/04</td><td>01/04</td><td>0033</td>
              <td>消费 商户分期-测试</td><td>CNY 9.00</td><td>CNY 9.00</td></tr>
          <tr><td></td><td>01/05</td><td>01/05</td><td>0033</td>
              <td>分期 第1期</td><td>CNY 3.00</td><td>CNY 3.00</td></tr>
        </table>
    """,
        subtype="html",
    )
    path, s = _bound(c, message.as_bytes())
    original, principal = s["lines"]
    assert original["match"] == "reference" and s["total"] == 1
    _error(
        c.put(path + "/draft", json={"version": s["version"], "drafts": {original["id"]: CREATE}}),
        422,
        "INVALID_ACTION",
    )
    plan = _draft(c, path, s["version"], {principal["id"]: CREATE})
    _error(c.post(path + "/preview", json=plan), 422, "INVALID_ACTION")
    plan = _draft(c, path, plan["version"], {principal["id"]: IGNORE})
    preview, body = _preview(c, path, plan)
    assert preview["impacts"] == {}
    assert _ok(_commit(c, path, body))["change_id"] is None
    assert _ok(c.get(path))["status"] == "complete"
    assert _pull(c) == []


def test_saved_binding_reuse_is_scoped_to_owner_bank_and_available_card(api):
    c, sessions, _ = api
    _, first = _bound(c)
    second = _ok(_upload(c, _mail(year=2032)))
    assert first["id"] != second["id"]
    assert second["bindings"] == first["bindings"] and second["status"] == "pending"
    with sessions.begin() as db:
        db.get(UserAccountProjection, ("owner", "card")).hidden = True
    third = _ok(_upload(c, _mail(year=2033)))
    assert third["bindings"] == {} and third["status"] == "unbound"


def test_replacement_with_supplementary_card_freezes_overlapping_cycle_only(api):
    c, _, _ = api
    first = _ok(_upload(c))
    other = _ok(_upload(c, _mail(cards={day: "0055" for day, _, _ in ROWS})))
    assert other["status"] == "unbound"
    replacement = _ok(_upload(c, _mail([*ROWS, (12, "附卡消费", 290)], cards={12: "0066"})))
    assert replacement["status"] == "conflict"
    assert _ok(c.get(ROOT + "/statements/" + first["id"]))["status"] == "conflict"
    assert _ok(c.get(ROOT + "/statements/" + other["id"]))["status"] == "unbound"
    assert _pull(c) == []


def test_newly_synced_duplicate_flags_completed_line_without_writing(api):
    c, _, _ = api
    path, s = _bound(c)
    selected = _draft(c, path, s["version"], {s["lines"][0]["id"]: CREATE})
    _, body = _preview(c, path, selected)
    _ok(_commit(c, path, body))
    before = _ok(c.get(path))["lines"][0]
    assert not before["stale"]
    _mobile_tx(c, "unrelated", 2, 47.01, "电影票")
    _mobile_tx(c, "next-day", 3, 12.34, "水果铺")
    assert not _ok(c.get(path))["lines"][0]["stale"]
    _mobile_tx(c, "offline", 2, 12.34, "水果铺")
    events = _pull(c)
    after = _ok(c.get(path))["lines"][0]
    assert after["stale"] and before["result"] == after["result"]
    assert events == _pull(c)


def test_missing_owner_membership_blocks_pending_commit(api):
    c, sessions, _ = api
    path, s = _bound(c)
    selected = _draft(c, path, s["version"], {s["lines"][0]["id"]: CREATE})
    _, body = _preview(c, path, selected)
    with sessions() as db:
        db.delete(db.scalar(select(LedgerMember).where(LedgerMember.ledger_id == "L")))
        db.commit()
    _error(_commit(c, path, body), 422, "INVALID_BINDINGS")
    assert not _ok(c.get(path))["ledger_id"]
