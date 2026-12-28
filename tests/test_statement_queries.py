"""Statement date and page contracts on the isolated in-memory review fixture."""

from datetime import datetime
from email import policy
from email.parser import BytesParser

import pytest
from test_statement_reconciliation import (
    ROOT,
    _auth,
    _bound,
    _mail,
    _mobile_tx,
    _ok,
    _upload,
)
from test_statement_reconciliation import api as api

from src.models import BankStatement

LIST = ROOT + "/statements"


def test_list_orders_by_cycle_then_import_and_pages_after_both_filters(api):
    client, sessions, _ = api

    def add(year, card, imported_at):
        raw = _mail([(2, "书店", 1200)], year=year, cards={2: card})
        sid = _ok(_upload(client, raw))["id"]
        with sessions.begin() as db:
            db.get(BankStatement, sid).created_at = datetime.fromisoformat(imported_at)
        return sid

    oldest = add(2030, "0001", "2033-01-01T00:00:00Z")
    earlier = add(2031, "0002", "2032-01-31T15:59:59.999999Z")
    later = add(2031, "0003", "2032-01-31T16:00:00Z")
    newest = add(2032, "0004", "2032-01-31T16:00:00Z")

    def ids(**params):
        response = client.get(LIST, params=params)
        assert response.headers["cache-control"] == "no-store"
        return [s["id"] for s in _ok(response)]

    assert ids() == [newest, later, earlier, oldest]
    assert ids(offset=0, limit=101) == ids()
    assert ids(offset=2) == [earlier, oldest]
    assert ids(limit=1) == [newest]
    assert ids(offset=4) == []
    period = {"period_from": "2031-01-31", "period_to": "2031-01-31"}
    assert ids(**period) == [later, earlier]
    assert ids(**period, offset=1, limit=1) == [earlier]
    # The local midnight is the same instant as 16:00 UTC on the previous day.
    at_midnight = {"imported_from": "2032-02-01T00:00+08:00", "imported_to": "2032-01-31T16:00Z"}
    assert ids(**at_midnight) == [newest, later]
    assert ids(**period, **at_midnight) == [later]
    assert ids(imported_to="2032-01-31T15:59:59.999999Z") == [earlier]
    assert ids(imported_from="2032-01-31T11:00-05:00", offset=2) == [oldest]
    assert _ok(client.get(LIST, params=period, headers=_auth("other"))) == []


def test_detail_preserves_whole_period_matches_order_and_totals(api):
    client, _, _ = api
    _mobile_tx(client, "shared", 2, 12.34, "水果铺")
    _mobile_tx(client, "off-page", 8, 23, "书店")
    _mobile_tx(client, "unmatched", 24, 41, "其他")
    rows = [(8, "书店", 2300), (2, "水果铺", 1234), (3, "文具", 400), (2, "水果铺", 1234)]
    mail = BytesParser(policy=policy.default).parsebytes(_mail(rows))
    html = mail.get_content().replace(
        "<td>01/02</td><td>01/02</td>", "<td>01/02</td><td>01/04</td>", 1
    )
    mail.set_content(html.replace("<td>01/03</td>", "<td></td>", 1), subtype="html")
    path, whole = _bound(client, mail.as_bytes())
    book, first, missing_date, second = whole["lines"]
    assert missing_date["date"] is None
    assert first["match"] == second["match"] == "multiple"
    assert [t["id"] for t in whole["ledger_only"]] == ["unmatched"]
    assert "filtered_total" not in whole

    def detail(**params):
        return _ok(client.get(path, params=params))

    assert detail() == whole
    assert detail(offset=0) == {**whole, "filtered_total": 4}
    assert detail(order="asc")["lines"] == [first, second, missing_date, book]
    assert detail(order="desc")["lines"] == [book, missing_date, first, second]
    assert detail(date_field="posted", order="asc")["lines"] == [second, missing_date, first, book]
    assert detail(date_from="2031-01-03") == {
        **whole,
        "filtered_total": 2,
        "lines": [book, missing_date],
    }
    assert detail(date_field="posted", date_from="2031-01-04", date_to="2031-01-04") == {
        **whole,
        "filtered_total": 1,
        "lines": [first],
    }
    assert detail(date_to="2031-01-03", order="desc", offset=1, limit=1) == {
        **whole,
        "filtered_total": 3,
        "lines": [first],
    }
    assert detail(date_from="2031-02-01") == {**whole, "filtered_total": 0, "lines": []}
    assert detail(offset=10) == {**whole, "filtered_total": 4, "lines": []}
    assert client.get(path, params={"limit": 1}, headers=_auth("other")).status_code == 404
    assert detail() == whole


@pytest.mark.parametrize(
    "params",
    [
        {"period_to": "2031-02-29"},
        {"period_from": "20310131"},
        {"period_from": "2031-02-01", "period_to": "2031-01-31"},
        {"imported_to": "2031-01-31T12:00:00"},
        {"imported_from": "1938124800"},
        {"imported_from": "2031-01-31T01:00Z", "imported_to": "2031-01-31T08:00+08:00"},
        {"offset": -1},
        {"limit": 0},
    ],
)
def test_list_rejects_invalid_bounds(api, params):
    client, _, _ = api
    assert client.get(LIST, params=params).status_code == 422


@pytest.mark.parametrize(
    "params",
    [
        {"date_to": "2031-01-31T00:00Z"},
        {"date_from": "2031-01-32"},
        {"date_from": "2031-02-01", "date_to": "2031-01-31"},
        {"date_field": "unknown"},
        {"order": "unknown"},
        {"offset": -1},
        {"limit": 0},
    ],
)
def test_detail_rejects_invalid_bounds(api, params):
    client, _, _ = api
    path, _ = _bound(client)
    assert client.get(path, params=params).status_code == 422
