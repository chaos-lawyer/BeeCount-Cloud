"""Owner-only card decisions and suggestions from synthetic, reconciled email statements."""

from concurrent.futures import ThreadPoolExecutor

import pytest
from sqlalchemy import select
from test_statement_parser import _BOCOM, _CEB, _CMB, _PERIOD, _email
from test_statement_reconciliation import ROOT, _auth, _bound, _error, _mail, _ok, _pull, _upload
from test_statement_reconciliation import api as api

from src.models import AuditLog, BankStatement, LedgerMember, UserAccountProjection
from src.security import SCOPE_WEB_READ

PATH = ROOT + "/credit-statements"


def _configure(sessions, day=31, rule=None, account="card", **changes):
    with sessions.begin() as db:
        card = db.get(UserAccountProjection, ("owner", account))
        card.billing_day = day
        card.billing_day_rule = rule
        for field, value in changes.items():
            setattr(card, field, value)


def _decision(**changes):
    return {
        "account_id": "card", "statement_date": "2031-02-28", "rule": "next_cycle",
        "amount_minor": 127467, "confirmed_paid": False, "version": 0, **changes,
    }


def _get(c, since="2031-01-01", **kwargs):
    response = c.get(PATH, params={"since": since}, **kwargs)
    assert response.headers["Cache-Control"] == "no-store"
    return _ok(response)


def test_confirm_reset_and_mark_paid_are_private_and_independent_of_cash(api):
    c, sessions, broadcast = api
    _configure(sessions, initial_balance=-99)
    body = _decision()
    assert _get(c) == []
    assert c.put(PATH, json=body, headers=_auth(scopes=[SCOPE_WEB_READ])).status_code == 403
    _error(c.put(PATH, json=body, headers=_auth("other")), 404, "INVALID_ACCOUNT")
    for key in ("bank", "foreign", "missing"):
        _error(c.put(PATH, json=_decision(account_id=key)), 404, "INVALID_ACCOUNT")
    _error(c.put(PATH, json=_decision(account_id="card2")), 422, "INVALID_ACTION")
    _error(c.put(PATH, json=_decision(rule="current_cycle")), 422, "INVALID_ACTION")
    _error(c.put(PATH, json=_decision(statement_date="2031-02-27")), 422, "INVALID_DATE")
    for changes in (
        {"amount_minor": True}, {"amount_minor": 1.1}, {"amount_minor": -1},
        {"amount_minor": 2**53}, {"confirmed_paid": 1}, {"version": False},
        {"version": -1}, {"statement_date": "2031-02-29"}, {"rule": "unknown"},
    ):
        assert c.put(PATH, json=_decision(**changes)).status_code == 422
    assert c.put(PATH, json={k: v for k, v in body.items() if k != "version"}).status_code == 422
    response = c.put(PATH, json=body)
    assert response.headers["Cache-Control"] == "no-store"
    saved = _ok(response)
    assert saved == {**body, "version": saved["version"], "candidate": None}
    assert saved["version"] > 0
    assert _get(c) == [saved]
    assert _get(c, "2031-03-01") == []
    assert _get(c, headers=_auth("other")) == []
    _error(c.put(PATH, json=body), 409, "STALE_VERSION")
    for amount, paid in ((127467, True), (None, True), (0, False), (None, False)):
        previous = saved["version"]
        saved = _ok(c.put(PATH, json=_decision(
            amount_minor=amount, confirmed_paid=paid, version=previous,
        )))
        assert saved["amount_minor"] == amount and saved["confirmed_paid"] is paid
        assert saved["version"] > previous and _get(c) == [saved]
    _error(c.put(PATH, json=body), 409, "STALE_VERSION")
    assert _ok(c.get(ROOT + "/credit-allocations", params={"since": "2031-01-01"})) == []
    assert _pull(c) == []
    broadcast.assert_not_called()
    with sessions() as db:
        assert db.get(UserAccountProjection, ("owner", "card")).initial_balance == -99
        assert set(db.scalars(select(AuditLog.action))) == {"credit_statement_confirmation"}


def test_first_writer_wins_and_versions_are_scoped_by_card_date_and_rule(api):
    c, sessions, _ = api
    _configure(sessions)
    with ThreadPoolExecutor(max_workers=2) as pool:
        responses = list(pool.map(lambda amount: c.put(PATH, json=_decision(amount_minor=amount)), [1, 2]))
    assert sorted(r.status_code for r in responses) == [200, 409]
    assert len(_get(c)) == 1
    _configure(sessions, account="card2", currency="USD")
    _ok(c.put(PATH, json=_decision(account_id="card2")))
    _ok(c.put(PATH, json=_decision(statement_date="2031-01-31")))
    _configure(sessions, rule="current_cycle")
    _ok(c.put(PATH, json=_decision(rule="current_cycle")))
    assert len(_get(c)) == 4
    assert len(_get(c, "2031-02-28")) == 3


@pytest.mark.parametrize(("html", "tails", "bank", "amount"), [
    (_BOCOM, ["0012"], "交通银行", 100495),
    (_CMB, ["0023", "0034"], "招商银行", 998),
    (_CEB, ["0033"], "光大银行", 0),
])
def test_verified_bound_statement_requires_explicit_adoption(api, html, tails, bank, amount):
    c, sessions, _ = api
    _configure(sessions, 19)
    info = _ok(_upload(c, _email(html)))
    assert _get(c) == []
    path = ROOT + "/statements/" + info["id"]
    bound = _ok(c.put(path + "/bindings", json={
        "version": info["version"], "ledger_id": "mine", "bindings": dict.fromkeys(tails, "card"),
    }))
    candidate = {"statement_id": info["id"], "bank": bank, "amount_minor": amount}
    request = _decision(statement_date="2031-01-19", amount_minor=None)
    assert _get(c, "2031-01-19") == [{**request, "candidate": candidate}]
    assert _get(c, "2031-01-20") == []
    assert _get(c, headers=_auth("other")) == []
    # Manually entering a different amount must not silently apply the bank suggestion.
    manual = _ok(c.put(PATH, json={**request, "amount_minor": 200}))
    assert manual["amount_minor"] == 200 and manual["candidate"] == candidate
    adopt = {**request, "version": manual["version"], "amount_minor": amount, "bank_statement_id": info["id"]}
    _error(c.put(PATH, json={**adopt, "amount_minor": amount + 1}), 409, "STATEMENT_CHANGED")
    _error(c.put(PATH, json={**adopt, "bank_statement_id": "unknown"}), 409, "STATEMENT_CHANGED")
    accepted = _ok(c.put(PATH, json=adopt))
    assert accepted["amount_minor"] == amount and not accepted["confirmed_paid"]
    assert _get(c) == [accepted]
    assert _ok(c.get(path))["version"] == bound["version"]
    assert _pull(c) == []
    # A rebind invalidates the stale suggestion but never modifies the confirmed amount.
    _ok(c.put(path + "/bindings", json={
        "version": bound["version"], "ledger_id": "mine", "bindings": dict.fromkeys(tails, "card2"),
    }))
    _error(c.put(PATH, json={**adopt, "version": accepted["version"]}), 409, "STATEMENT_CHANGED")
    assert _get(c) == [{**accepted, "candidate": None}]


def test_conflict_shared_ledger_and_unsupported_card_settings_suppress_suggestions(api):
    c, sessions, _ = api
    _, statement = _bound(c, _mail([(3, "交通", 420)]))
    assert _get(c) == []  # No billing day.
    _configure(sessions, 31, "next_cycle")
    assert _get(c) == []  # Last day is part of the bank period, but not this cycle.
    _configure(sessions, 31, "current_cycle", hidden=True)
    assert _get(c) == []
    _configure(sessions, 31, "current_cycle", hidden=False, currency="USD")
    assert _get(c) == []
    _configure(sessions, 31, "current_cycle", currency="CNY")
    (suggestion,) = _get(c)
    assert suggestion["statement_date"] == "2031-01-31"
    assert suggestion["candidate"]["amount_minor"] == 10420
    _ok(_upload(c, _mail([(3, "交通", 421)])))
    assert _get(c) == []
    with sessions.begin() as db:
        db.get(BankStatement, statement["id"]).conflict = False
        db.add(LedgerMember(ledger_id="L", user_id="other", role="editor"))
    assert _get(c) == []


def test_short_month_clamping_and_changed_card_number_recheck(api):
    c, sessions, _ = api
    _configure(sessions, card_last_four="0033")
    html = _CEB.replace(_PERIOD, "2031/01/31 - 2031/02/27")
    for old, new in (("12/24", "02/01"), ("12/30", "02/02"), ("01/01", "02/03"), ("01/02", "02/04")):
        html = html.replace(old, new)
    _, statement = _bound(c, _email(html))
    (suggestion,) = _get(c, "2031-02-28")
    assert suggestion["statement_date"] == "2031-02-28"
    assert suggestion["candidate"]["amount_minor"] == 0
    _configure(sessions, card_last_four="9999")
    assert _get(c) == []
    _error(c.put(PATH, json=_decision(
        bank_statement_id=statement["id"], amount_minor=0,
    )), 409, "STATEMENT_CHANGED")
    assert _get(c) == []


def test_invalid_bank_total_cannot_be_adopted_even_when_bound(api):
    c, sessions, _ = api
    _configure(sessions, 31, "current_cycle")
    info = _ok(_upload(c, _mail(delta=1)))
    assert not info["verified"]
    _ok(c.put(ROOT + "/statements/" + info["id"] + "/bindings", json={
        "version": info["version"], "ledger_id": "mine", "bindings": {"0033": "card"},
    }))
    assert _get(c) == []
    _error(c.put(PATH, json=_decision(
        rule="current_cycle", statement_date="2031-01-31", bank_statement_id=info["id"],
        amount_minor=info["closing_minor"],
    )), 409, "STATEMENT_CHANGED")


def test_ambiguous_accounts_multiple_bills_and_contradictory_due_are_not_suggested(api):
    c, sessions, _ = api
    _configure(sessions, 18, "current_cycle")
    _configure(sessions, 18, "current_cycle", account="card2")
    first = _ok(_upload(c, _email(_CMB)))
    path = ROOT + "/statements/" + first["id"] + "/bindings"
    binding = {"version": first["version"], "ledger_id": "mine", "bindings": {"0023": "card", "0034": "card2"}}
    _ok(c.put(path, json=binding))
    assert _get(c) == []
    _bound(c, _email(_CEB.replace("￥0.00", "￥50.00")))
    assert _get(c) == []
    # Two valid independent bills bound to one account cannot be summed or selected by recency.
    for tail in ("0012", "0041"):
        info = _ok(_upload(c, _email(_BOCOM.replace("0012", tail))))
        _ok(c.put(ROOT + "/statements/" + info["id"] + "/bindings", json={
            "version": info["version"], "ledger_id": "mine", "bindings": {tail: "card2"},
        }))
        assert len(_get(c)) == (1 if tail == "0012" else 0)
