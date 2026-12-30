"""Regression tests for collisions across cards, reviews and edited booking dates."""

from email import policy
from email.parser import BytesParser

import pytest
from sqlalchemy import select
from sqlalchemy.exc import IntegrityError
from test_statement_reconciliation import (
    CREATE,
    ROOT,
    ROWS,
    _bound,
    _commit,
    _draft,
    _error,
    _mail,
    _mobile_tx,
    _ok,
    _preview,
    _upload,
)
from test_statement_reconciliation import api as api

from src.models import ReadTxProjection, StatementLine


def test_one_expense_cannot_be_reassigned_to_a_second_card(api):
    client, sessions, _ = api
    # Two cards in one billing cycle with otherwise identical purchases.
    message = BytesParser(policy=policy.default).parsebytes(_mail([ROWS[0], ROWS[0]]))
    html = message.get_content().replace("<td>0033</td>", "<td>0044</td>", 1)
    message.set_content(html, subtype="html")
    statement = _ok(_upload(client, message.as_bytes()))
    path = ROOT + "/statements/" + statement["id"]
    s = _ok(
        client.put(
            path + "/bindings",
            json={
                "version": statement["version"],
                "ledger_id": "mine",
                "bindings": {"0044": "card", "0033": "card2"},
            },
        )
    )
    first, second = (line["id"] for line in s["lines"])
    selected = _draft(client, path, s["version"], {first: CREATE})
    _, body = _preview(client, path, selected)
    receipt = _ok(_commit(client, path, body))
    linked, open_line = _ok(client.get(path))["lines"]
    assert not open_line["candidates"]
    assert not _ok(client.post(path + "/transactions/search", json={}))
    # A refund can still reference this already-reconciled original expense.
    (original,) = _ok(client.post(path + "/transactions/search", json={"original": True}))
    assert original["id"] == linked["result"]["tx_id"]
    update = {
        "action": "update",
        "fields": ["account"],
        "tx_id": original["id"],
        "revision": original["revision"],
    }
    selected = _draft(client, path, receipt["version"], {second: update})
    _error(client.post(path + "/preview", json=selected), 409, "ALREADY_LINKED")
    with sessions() as db:
        tx = db.get(ReadTxProjection, ("L", original["id"]))
        assert tx.account_sync_id == "card"
        # The database enforces the same invariant even if the planner is bypassed.
        other = db.get(StatementLine, second)
        other.ledger_id, other.card_id, other.tx_id = "L", "card2", original["id"]
        with pytest.raises(IntegrityError):
            db.flush()
        db.rollback()


@pytest.mark.parametrize("year", [2031, 2030])
@pytest.mark.parametrize("acknowledged", [False, True])
def test_preview_detects_phone_upload_on_the_chosen_date(api, year, acknowledged):
    client, sessions, _ = api
    path, s = _bound(client, _mail([ROWS[0]], year=year))
    line_id = s["lines"][0]["id"]
    choice = {**CREATE, "date": "2031-01-23"}
    if acknowledged:
        choice["reason"] = "distinct"
    selection = _draft(client, path, s["version"], {line_id: choice})
    _, body = _preview(client, path, selection)
    _mobile_tx(client, "phone", 23, 12.34, "水果铺")
    expected = "PREVIEW_CHANGED" if acknowledged else "POSSIBLE_DUPLICATE"
    _error(_commit(client, path, body), 409, expected)
    line = _ok(client.get(path))["lines"][0]
    assert line["candidates"][0]["id"] == "phone"
    with sessions() as db:
        assert db.scalars(select(ReadTxProjection)).one().sync_id == "phone"


def test_corrected_day_does_not_claim_the_original_or_neighboring_days(api):
    client, _, _ = api
    path, s = _bound(client, _mail([ROWS[0]]))
    choice = {**CREATE, "date": "2031-01-23"}
    selection = _draft(client, path, s["version"], {s["lines"][0]["id"]: choice})
    _, body = _preview(client, path, selection)
    for day in (2, 22, 24):
        _mobile_tx(client, f"other-{day}", day, 12.34, "水果铺")
    assert not _ok(client.get(path))["lines"][0]["candidates"]
    assert _ok(_commit(client, path, body))["processed"] == 1


@pytest.mark.parametrize("occurred,expected", [("01/02", "purchase"), ("", "posting")])
def test_bank_statement_uses_posting_date_only_when_purchase_date_missing(api, occurred, expected):
    client, _, _ = api
    _mobile_tx(client, "purchase", 2, 12.34, "水果铺")
    _mobile_tx(client, "posting", 3, 12.34, "水果铺")
    message = BytesParser(policy=policy.default).parsebytes(_mail([ROWS[0]]))
    html = message.get_content().replace("<td>01/02</td><td>01/02</td>", f"<td>{occurred}</td><td>01/03</td>")
    message.set_content(html, subtype="html")
    _, s = _bound(client, message.as_bytes())
    (line,) = s["lines"]
    assert line["match"] == "exact"
    assert [tx["id"] for tx in line["candidates"]] == [expected]
    assert {tx["id"] for tx in s["ledger_only"]} == {"purchase", "posting"} - {expected}


@pytest.mark.parametrize("day", ["", "0001-01-01", "9999-12-31", "2031-02-29"])
def test_invalid_draft_date_blocks_only_its_own_decision(api, day):
    client, _, _ = api
    path, s = _bound(client)
    first, second = (line["id"] for line in s["lines"][:2])
    selection = _draft(client, path, s["version"], {first: {**CREATE, "date": day}, second: CREATE})
    _error(client.post(path + "/preview", json=selection), 422, "INVALID_DATE")
    assert _ok(client.get(path))["lines"][0]["draft"]["date"] == day
    _preview(client, path, {**selection, "line_ids": [second]})


@pytest.mark.parametrize("choice", [{"action": "link"}, {"action": "update", "write_note": True}])
def test_amount_difference_requires_explicit_choice_to_keep_it(api, choice):
    client, sessions, _ = api
    _mobile_tx(client, "tx", 2, 11.23, "水果铺")
    path, s = _bound(client)
    line = s["lines"][0]
    draft = {**choice, "tx_id": "tx", "revision": line["candidates"][0]["revision"]}
    version = s["version"]
    for reason in [None, "distinct", "keep_difference"]:
        selection = _draft(client, path, version, {line["id"]: {**draft, "reason": reason}})
        version = selection["version"]
        if reason != "keep_difference":
            _error(client.post(path + "/preview", json=selection), 422, "INVALID_ACTION")
    preview, body = _preview(client, path, selection)
    assert preview["impacts"] == {}
    _ok(_commit(client, path, body))
    with sessions() as db:
        assert db.get(ReadTxProjection, ("L", "tx")).amount == 11.23
