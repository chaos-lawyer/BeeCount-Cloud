"""Settlement display rows must never change amounts, history or original links."""

from copy import deepcopy

import pytest
from test_account_hidden_sync import _login, _make_client, _push

from src.main import app

LIST = "/api/v1/read/workspace/transactions"
WRITE = "/api/v1/write/ledgers/main/"
AT = "2026-06-18T14:30:00Z"


@pytest.fixture
def api():
    c, _ = _make_client()
    try:
        phone = {"Authorization": "Bearer " + _login(c, "reports@example.org")}
        web = {
            "Authorization": "Bearer "
            + _login(c, "reports@example.org", client_type="web", device_id="browser")
        }
        for book in ("main", "work"):
            _push(c, phone, book, "ledger", book, {"syncId": book, "ledgerName": book})
        for key in ("bank", "cash"):
            _push(
                c,
                phone,
                None,
                "account",
                key,
                {"syncId": key, "name": key, "currency": "CNY", "type": "cash"},
            )
        yield c, web, phone
    finally:
        app.dependency_overrides.clear()
        c.close()


def _add(
    api,
    key,
    origin=None,
    *,
    batch=None,
    book="main",
    account="bank",
    at=AT,
    amount=1.01,
    refund=False,
):
    c, _, phone = api
    detail = {"reimbursable": True}
    if origin:
        detail = {
            "settlement_kind": "refund" if refund else "reimbursement_receipt",
            "original_transaction_id": origin,
        }
        if batch:
            detail["reimbursement_batch_id"] = batch
    return _push(
        c,
        phone,
        book,
        "transaction",
        key,
        {
            "syncId": key,
            "type": "income" if origin else "expense",
            "amount": amount,
            "happenedAt": at if origin else "2026-01-01T12:00:00Z",
            "note": key + " " + book,
            "accountId": account,
            "accountName": account,
            "financialDetails": detail,
        },
    )


def _page(api, **params):
    c, web, _ = api
    r = c.get(LIST, headers=web, params={"group_reimbursements": True, **params})
    assert r.status_code == 200, r.text
    return r.json()


def _batch(api):
    for key in ("a", "b"):
        _add(api, key, amount=20)
    rows = _page(api, ledger_id="main")["items"]
    return {
        "base_change_id": 0,
        "account_id": "bank",
        "account_name": "bank",
        "currency": "CNY",
        "happened_at": AT,
        "allocations": [
            {
                "original_transaction_id": r["id"],
                "amount_minor": 1200,
                "expected_revision": r["revision"],
                "remaining_minor": 2000,
            }
            for r in rows
        ],
    }


def _submit(api, payload, key="batch-1"):
    c, web, _ = api
    return c.post(WRITE + "reimbursements", headers={**web, "Idempotency-Key": key}, json=payload)


def test_batch_receipts_are_one_display_row_and_traceable_without_double_counting(api):
    c, web, phone = api
    payload = _batch(api)
    response = _submit(api, payload)
    assert response.status_code == 200, response.text
    batch = response.json()["entity_id"]
    assert _submit(api, payload).json()["idempotency_replayed"]
    page = _page(api, limit=1)
    assert page["total"] == 3
    members = page["items"][0]["reimbursement_group"]
    assert len(members) == 2
    assert {m["settlement_original"]["note"] for m in members} == {"a main", "b main"}
    assert {m["financial_details"]["reimbursement_batch_id"] for m in members} == {batch}
    assert all(m["amount"] == 12 and m["exclude_from_stats"] for m in members)
    assert {
        r["settlement_totals"]["reimbursement_minor"] for r in _page(api, offset=1)["items"]
    } == {1200}
    assert _page(api, group_reimbursements=False)["total"] == 4
    assert c.get("/api/v1/read/workspace/accounts", headers=web).json()[0]["balance"] == -16
    changes = c.get("/api/v1/sync/pull?since=0", headers=phone).json()["changes"]
    assert (
        len(
            [
                r
                for r in changes
                if (r["payload"].get("financialDetails") or {}).get("reimbursement_batch_id")
                == batch
            ]
        )
        == 2
    )
    # Partial mobile edits must retain both links.
    key = members[0]["id"]
    _push(c, phone, "main", "transaction", key, {"note": "touched"})
    updated = _page(api, ledger_id="main", tx_sync_id=key)["items"][0]
    assert updated["financial_details"]["reimbursement_batch_id"] == batch
    assert updated["settlement_original"]["id"] == members[0]["settlement_original"]["id"]
    assert not updated["reimbursement_group"]


def test_stale_partial_refund_blocks_entire_batch_and_can_be_traced_across_months(api):
    payload = _batch(api)
    _add(api, "refund", "a", refund=True, amount=4)
    assert _submit(api, payload).status_code == 409
    assert _page(api)["total"] == 3
    row = _page(api, date_from="2026-06-01T00:00:00Z")["items"][0]
    assert row["amount"] == 4 and row["settlement_original"]["note"] == "a main"
    assert not row["reimbursement_group"]
    assert _page(api, tx_sync_id="a")["items"][0]["settlement_totals"] == {
        "reimbursement_minor": 0,
        "refund_minor": 400,
    }
    next(item for item in payload["allocations"] if item["original_transaction_id"] == "a")[
        "remaining_minor"
    ] = 1600
    assert _submit(api, payload).status_code == 200
    assert _page(api, tx_type="income")["total"] == 2


def test_37_receipts_page_as_one_and_filter_before_grouping(api):
    for i in range(37):
        _add(api, "o" + str(i))
        _add(
            api,
            "r" + str(i),
            "o" + str(i),
            batch="travel",
            amount=0.11,
            account="cash" if i == 2 else "bank",
        )
    rows = _page(api, limit=1, tx_type="income")
    assert rows["total"] == 1
    members = rows["items"][0]["reimbursement_group"]
    assert len(members) == 37 and sum(round(m["amount"] * 100) for m in members) == 407
    assert (
        len(_page(api, account_sync_id="bank", tx_type="income")["items"][0]["reimbursement_group"])
        == 36
    )
    assert not _page(api, account_sync_id="cash")["items"][0]["reimbursement_group"]
    assert not _page(api, limit=1, offset=1)["items"][0]["reimbursement_group"]


def test_group_members_keep_each_receipts_excess_across_read_paths(api):
    client, web, _ = api
    for book, amount in (("main", 5), ("work", 7.75)):
        _add(api, "trip", book=book, amount=amount)
        _add(api, "meal", book=book, amount=10)
        _add(api, "trip-paid", "trip", book=book, batch="travel", amount=7.75)
        _add(api, "meal-paid", "meal", book=book, batch="travel", amount=4.20)

    def excess(rows):
        return {row["id"]: row["settlement_excess_native"] for row in rows if row["tx_type"] == "income"}

    groups = _page(api, tx_type="income")["items"]
    assert len(groups) == 2
    for group in groups:
        book = group["ledger_id"]
        expected = {"trip-paid": 2.75 if book == "main" else 0, "meal-paid": 0}
        assert excess(group["reimbursement_group"]) == expected
        assert group["settlement_excess_native"] == expected[group["id"]]
        plain = _page(api, ledger_id=book, group_reimbursements=False)["items"]
        assert excess(plain) == expected
        path = f"/api/v1/read/ledgers/{book}/"
        assert excess(client.get(path + "transactions", headers=web).json()) == expected
        replica = client.get(path + "local-changes", headers={**web, "X-Device-ID": "browser"})
        assert excess(replica.json()["items"]) == expected


def test_historical_inference_and_explicit_batches_never_mix_ledgers_accounts_or_refunds(api):
    for book in ("main", "work"):
        for key in ("a", "b"):
            _add(api, key, book=book)
            _add(api, "rx" + key, key, book=book)
            _add(api, "x" + key, key, book=book, batch="x")
            _add(api, "y" + key, key, book=book, batch="y")
        _add(api, "one", "a", book=book, account="cash")
        _add(api, "next", "b", book=book, at="2026-06-18T14:30:01Z")
        _add(api, "rf", "b", book=book, refund=True)
    rows = _page(api, tx_type="income")
    assert rows["total"] == 12
    groups = [r["reimbursement_group"] for r in rows["items"] if r["reimbursement_group"]]
    assert len(groups) == 6
    for group in groups:
        assert len(group) == 2 and len({r["ledger_id"] for r in group}) == 1
        assert all(r["settlement_original"]["note"].endswith(r["ledger_id"]) for r in group)
    _add(api, "duplicate", "a")
    assert _page(api, tx_type="income", ledger_id="main")["total"] == 8


def test_invalid_or_unauthorized_batch_has_no_partial_writes(api):
    c, _, _ = api
    payload = _batch(api)
    for field, value in [
        ("account_id", "missing"),
        ("account_name", "renamed"),
        ("currency", "USD"),
    ]:
        assert _submit(api, {**payload, field: value}).status_code in {409, 422}
    duplicate = deepcopy(payload)
    duplicate["allocations"][0] = duplicate["allocations"][1]
    assert _submit(api, duplicate).status_code == 422
    other = {
        "Authorization": "Bearer " + _login(c, "outsider@example.org", client_type="web"),
        "Idempotency-Key": "no-access",
    }
    assert c.post(WRITE + "reimbursements", headers=other, json=payload).status_code in {403, 404}
    assert not c.get(LIST, headers=other, params={"group_reimbursements": True}).json()["items"]
    assert _page(api)["total"] == 2


def test_two_individual_receipts_in_one_second_stay_separate(api):
    c, web, _ = api
    _batch(api)
    route = WRITE + "transactions"
    for key in ("a", "b"):
        headers = {**web, "Idempotency-Key": "single-" + key}
        details = {"settlement_kind": "reimbursement_receipt", "original_transaction_id": key}
        payload = {
            "base_change_id": 0,
            "tx_type": "income",
            "amount": 2,
            "happened_at": AT,
            "account_id": "bank",
            "account_name": "bank",
            "financial_details": details,
        }
        response = c.post(route, json=payload, headers=headers)
        assert response.status_code == 200, response.text
        assert c.post(route, json=payload, headers=headers).json()["idempotency_replayed"]
        summary = c.get(f"/api/v1/read/ledgers/main/transactions/{key}/settlement", headers=web)
        receipt = summary.json()["receipts"][0]
        assert receipt["happened_at"] in (AT, AT.replace("Z", "+00:00"))
        details.update(settlement_kind="refund", reimbursement_batch_id="wrong")
        assert c.post(route, json=payload, headers=web).status_code == 422
    rows = _page(api, tx_type="income")["items"]
    assert len(rows) == 2 and not any(r["reimbursement_group"] for r in rows)
    assert len({r["financial_details"]["reimbursement_batch_id"] for r in rows}) == 2
