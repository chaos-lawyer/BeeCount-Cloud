"""Synthetic statements only. Never use the configured mailbox or database."""

from sqlalchemy import select
from test_statement_payments import EXPENSE, HEADER, _bind, _confirm, _file
from test_statement_reconciliation import (
    CREATE,
    IGNORE,
    _auth,
    _bound,
    _error,
    _mail,
    _mobile_tx,
    _ok,
    _pull,
)
from test_statement_reconciliation import api as api

from src.models import UserAccountProjection
from src.security import SCOPE_WEB_READ


def _change(c, path, s, action, **values):
    return c.put(path + "/closing", json={
        "version": s["version"], "stamp": s["closing"]["stamp"], "action": action, **values,
    })


def test_close_requires_a_balanced_statement_and_detects_later_edits(api):
    c, sessions, _ = api
    with sessions.begin() as db:
        card = db.scalar(select(UserAccountProjection).filter_by(user_id="owner", sync_id="card"))
        card.initial_balance = -100
    path, detail = _bound(c, _mail([(2, "水果铺", 1234)]))
    assert detail["closing"]["ledger_minor"] == 10000
    assert detail["closing"]["difference_minor"] == -1234
    _error(_change(c, path, detail, "close"), 422, "NOT_BALANCED")
    _error(_change(c, path, detail, "balance", bank_minor=10000), 422, "INVALID_ACTION")
    _confirm(c, path, detail, CREATE, "new")
    current = _ok(c.get(path))
    assert current["closing"]["can_close"]
    assert current["closing"]["ledger_minor"] == current["closing"]["bank_minor"] == 11234
    closed = _ok(_change(c, path, current, "close"))
    assert closed["closing"]["snapshot"]["ledger_minor"] == 11234 and not closed["closing"]["stale"]
    _error(c.post(path + "/reopen", json={
        "line_ids": [closed["lines"][0]["id"]], "version": closed["version"],
    }), 409, "CLOSED_PERIOD")
    assert len(_pull(c)) == 1
    _mobile_tx(c, "late", 15, 36, "迟到流水")
    changed = _ok(c.get(path))
    assert changed["closing"]["stale"]
    assert changed["closing"]["difference_minor"] == 3600
    assert changed["closing"]["pending"] == 1
    assert changed["closing"]["snapshot"] == closed["closing"]["snapshot"]
    reopened = _ok(_change(c, path, changed, "reopen"))
    assert reopened["closing"]["snapshot"] is None
    assert reopened["processed"] == 1
    assert len(_pull(c)) == 2


def test_ledger_only_marks_follow_correct_account_and_recheck_latest_revision(api):
    c, _, _ = api
    _mobile_tx(c, "extra", 10, 36, "跨期消费")
    path, data = _bound(c, _mail([(2, "水果铺", 1234)]))
    _confirm(c, path, data, IGNORE, "a")
    done = _ok(c.get(path))
    assert done["processed"] == done["total"] == 1 and done["closing"]["pending"] == 1
    _error(_change(c, path, done, "mark", tx_id="other", state="resolved"), 422, "INVALID_ACTION")
    marked = _ok(_change(c, path, done, "mark", tx_id="extra", state="cross_period"))
    assert marked["closing"]["followups"][0]["state"] == "cross_period"
    _error(_change(c, path, done, "mark", tx_id="extra", state="resolved"), 409, "STALE_VERSION")
    next_path, later = _bound(c, _mail([(2, "水果铺", 12)], year=2032))
    assert later["closing"]["followups"][0]["carried"]
    assert later["closing"]["followups"][0]["state"] == "cross_period"
    resolved = _ok(_change(c, next_path, later, "mark", tx_id="extra", state="resolved"))
    assert resolved["closing"]["pending"] == 0
    assert _ok(c.get(next_path))["closing"]["pending"] == 0
    _mobile_tx(c, "extra", 10, 36, "已改备注")
    assert _ok(c.get(next_path))["closing"]["pending"] == 1


def test_generic_balance_is_unverified_until_explicitly_entered_and_uses_period_cutoff(api):
    c, _, _ = api
    path, detail = _bind(c, _file(c, HEADER + EXPENSE), {"余额": "card"})
    _confirm(c, path, detail, CREATE, "cash")
    _mobile_tx(c, "later", 3, 20, "下期")
    detail = _ok(c.get(path))
    work = detail["closing"]
    assert work["bank_minor"] is None and work["difference_minor"] is None
    assert work["ledger_minor"] == 400 and work["basis"] == "debt"
    assert not work["can_close"]
    body = dict(version=detail["version"], stamp=work["stamp"], action="balance", bank_minor=400)
    assert c.put(path + "/closing", json=body, headers=_auth("other")).status_code == 404
    assert c.put(path + "/closing", json=body, headers=_auth(scopes=[SCOPE_WEB_READ])).status_code == 403
    balanced = _ok(_change(c, path, detail, "balance", bank_minor=400))
    assert balanced["closing"]["can_close"]
    _mobile_tx(c, "late", 2, 8, "迟到流水")
    _error(_change(c, path, balanced, "close"), 409, "PREVIEW_CHANGED")
    reset = _ok(_change(c, path, _ok(c.get(path)), "balance", bank_minor=None))
    assert reset["closing"]["bank_minor"] is None


def test_payment_allocation_checks_card_amount_cycle_version_and_scope(api):
    from datetime import datetime, timezone

    from test_statement_reconciliation import ROOT

    from src.models import ReadTxProjection

    c, sessions, _ = api
    with sessions.begin() as db:
        card = db.scalar(select(UserAccountProjection).filter_by(user_id="owner", sync_id="card"))
        card.billing_day = 31
        db.add(ReadTxProjection(
            user_id="owner", ledger_id="L", sync_id="pay", source_change_id=55,
            happened_at=datetime(2031, 2, 27, 16, 1, tzinfo=timezone.utc), amount=500,
            tx_type="transfer", from_account_sync_id="bank", to_account_sync_id="card",
        ))
    path = ROOT + "/credit-allocations"
    params = dict(since="2031-02-01")
    body = dict(
        account_id="card", statement_date="2031-02-28", rule="next_cycle",
        ledger_id="mine", tx_id="pay", revision=55, amount_minor=40000, offset_minutes=480, version=0,
    )
    assert c.put(path, json=body, headers=_auth(scopes=[SCOPE_WEB_READ])).status_code == 403
    assert c.put(path, json=body, headers=_auth("other")).status_code == 404
    _error(c.put(path, json={**body, "amount_minor": 50001}), 422, "INVALID_AMOUNT")
    _error(c.put(path, json={**body, "statement_date": "2031-01-31"}), 422, "INVALID_DATE")
    _error(c.put(path, json={**body, "revision": 54}), 409, "TRANSACTION_CHANGED")
    result = _ok(c.put(path, json=body))
    assert _ok(c.get(path, params=params)) == [result]
    assert _ok(c.get(path, params=params, headers=_auth("other"))) == []
    _error(c.put(path, json=body), 409, "STALE_VERSION")
    reset = _ok(c.put(path, json={**body, "version": result["version"], "amount_minor": None}))
    assert _ok(c.get(path, params=params)) == [reset]
    assert _pull(c) == []


def test_card_allocation_and_matching_exclude_explicit_transfers_and_loans(api):
    from datetime import datetime, timezone

    from test_statement_reconciliation import ROOT, _draft

    from src.models import ReadTxProjection

    c, sessions, _ = api
    with sessions.begin() as db:
        card = db.scalar(select(UserAccountProjection).filter_by(user_id="owner", sync_id="card"))
        card.billing_day = 31
        for uid, details in {
            "ordinary": {"is_repayment": False},
            "debt": {"debt_kind": "repay"},
            "legacy": None,
            "payment": {"is_repayment": True},
        }.items():
            db.add(ReadTxProjection(
                user_id="owner", ledger_id="L", sync_id=uid, source_change_id=55,
                happened_at=datetime(2031, 1, 5, 3, tzinfo=timezone.utc), amount=35,
                tx_type="transfer", from_account_sync_id="bank", to_account_sync_id="card",
                financial_details=details,
            ))
    path, statement = _bound(c, _mail([(5, "还款", -3500)]))
    (line,) = statement["lines"]
    assert {tx["id"] for tx in line["candidates"]} == {"legacy", "payment"}
    assert {tx["id"] for tx in statement["ledger_only"]} == {"ordinary", "debt"}
    assert statement["closing"]["ledger_minor"] == -14000
    found = _ok(c.post(path + "/transactions/search", json={"q": "35"}))
    assert {tx["id"] for tx in found} == {"legacy", "payment"}
    for key in ("ordinary", "debt", "legacy", "payment"):
        response = c.put(ROOT + "/credit-allocations", json={
            "account_id": "card", "statement_date": "2030-12-31", "rule": "next_cycle",
            "ledger_id": "mine", "tx_id": key, "revision": 55,
            "amount_minor": 3500, "offset_minutes": 480, "version": 0,
        })
        if key in ("ordinary", "debt"):
            _error(response, 422, "INVALID_ACTION")
        else:
            assert _ok(response)["tx_id"] == key
    linked = {"action": "link", "tx_id": "ordinary", "revision": 55}
    body = _draft(c, path, statement["version"], {line["id"]: linked})
    _error(c.post(path + "/preview", json=body), 422, "INVALID_ACTION")
    assert _pull(c) == []
