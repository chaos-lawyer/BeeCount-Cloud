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


READ_BATCH = "/api/v1/read/ledgers/main/reimbursements/"


def _receipts(api, key):
    c, web, _ = api
    response = c.get(READ_BATCH + key, headers=web)
    assert response.status_code == 200, response.text
    return response.json()


def _edit_payload(rows):
    return {
        "base_change_id": rows[0]["last_change_id"],
        "reimbursement_batch_id": rows[0]["financial_details"].get("reimbursement_batch_id"),
        "currency": rows[0]["currency_code"] or "CNY",
        "account_id": None,
        "account_name": None,
        "happened_at": None,
        "allocations": [
            {
                "receipt_id": row["id"],
                "original_transaction_id": row["settlement_original"]["id"],
                "expected_revision": row["revision"],
                "amount_minor": round(row["amount"] * 100),
                "remaining_minor": row["remaining_minor"],
            }
            for row in rows
        ],
    }


def _edit(api, payload, key="edit-1"):
    c, web, _ = api
    return c.patch(WRITE + "reimbursements", headers={**web, "Idempotency-Key": key}, json=payload)


def test_edit_changes_cash_once_preserves_links_and_publishes_existing_ids(api):
    c, web, phone = api
    batch = _submit(api, _batch(api)).json()["entity_id"]
    seed = _page(api, limit=1)["items"][0]["id"]
    _push(c, phone, "main", "transaction", seed, {
        "note": "keep", "tags": ["travel"], "tagIds": ["tag"],
        "attachments": [{"cloudFileId": "file", "fileName": "proof.jpg"}],
    })
    _add(api, "refund", "a", amount=3, refund=True)
    before = _receipts(api, seed)
    assert {r["ledger_id"] for r in before} == {"main"}
    assert {r["settlement_original"]["id"]: r["remaining_minor"] for r in before} == {
        "a": 1700, "b": 2000,
    }
    payload = _edit_payload(before)
    payload.update(account_id="cash", account_name="cash", happened_at="2026-05-03T08:17:00+08:00")
    amounts = {"a": 1001, "b": 2234}
    for edit in payload["allocations"]:
        edit["amount_minor"] = amounts[edit["original_transaction_id"]]
    result = _edit(api, payload)
    assert result.status_code == 200, result.text
    assert result.json()["entity_id"] == batch
    assert _edit(api, payload).json()["idempotency_replayed"]
    assert _edit(api, {**payload, "happened_at": AT}).status_code == 409
    assert _edit(api, payload, key="replayed-with-new-key").status_code == 409

    after = {row["id"]: row for row in _receipts(api, seed)}
    assert set(after) == {row["id"] for row in before}
    for original in before:
        item = after[original["id"]]
        assert item["account_id"] == item["account_name"] == "cash"
        assert item["happened_at"].startswith("2026-05-03T00:17:00")
        assert item["revision"] > original["revision"]
        assert item["amount"] == item["native_amount"] == amounts[item["settlement_original"]["id"]] / 100
        for field in (
            "note", "tags", "tag_ids", "attachments", "financial_details",
            "exclude_from_stats", "exclude_from_budget", "settlement_original",
        ):
            assert item[field] == original[field]
    assert _page(api, group_reimbursements=False)["total"] == 5
    accounts = c.get("/api/v1/read/workspace/accounts", headers=web).json()
    assert {row["id"]: row["balance"] for row in accounts} == {"bank": -37, "cash": 32.35}
    url = "/api/v1/read/ledgers/main/transactions/"
    assert c.get(url + "a/settlement", headers=web).json()["remaining_minor"] == 699
    assert c.get(url + "b/settlement", headers=web).json()["excess_minor"] == 234
    pull = c.get("/api/v1/sync/pull", headers=phone, params={"since": payload["base_change_id"]})
    changes = pull.json()["changes"]
    assert len(changes) == 2 and {r["entity_sync_id"] for r in changes} == set(after)
    for change in changes:
        item = change["payload"]
        assert change["action"] == "upsert"
        assert item["accountId"] == "cash"
        assert item["financialDetails"]["reimbursement_batch_id"] == batch
        assert item["amount"] == after[change["entity_sync_id"]]["amount"]


def test_edit_preserves_individual_times_accounts_and_historical_rates(api):
    c, web, phone = api
    for key, factor in (("usd", 7.1), ("card", 7.5)):
        _push(c, phone, None, "account", key, {"name": key, "currency": "USD", "type": "cash"})
        _push(c, phone, "main", "transaction", key, {
            "type": "expense", "amount": 20, "accountId": key, "currencyCode": "USD",
            "nativeAmount": factor * 20, "happenedAt": AT,
            "financialDetails": {"reimbursable": True, "reimbursement_closed": key == "usd"},
        })
        _push(c, phone, "main", "transaction", "r-" + key, {
            "type": "income", "amount": 10, "accountId": key, "currencyCode": "USD",
            "nativeAmount": factor * 10, "happenedAt": AT if key == "usd" else "2026-04-01T10:12:19Z",
            "financialDetails": {
                "settlement_kind": "reimbursement_receipt", "original_transaction_id": key,
                "reimbursement_batch_id": "travel",
            },
        })
    rows = _receipts(api, "r-card")
    payload = _edit_payload(rows)
    assert len(rows) == 2
    payload["allocations"][0]["amount_minor"] = 400
    response = _edit(api, payload)
    assert response.status_code == 200, response.text
    modified, unchanged = _receipts(api, "r-usd")
    assert unchanged == {**rows[1], "last_change_id": response.json()["new_change_id"]}
    assert modified["account_id"] == "usd"
    assert modified["happened_at"] == rows[0]["happened_at"]
    assert modified["amount"] == 4 and modified["native_amount"] == pytest.approx(28.4)
    summary = c.get("/api/v1/read/ledgers/main/transactions/usd/settlement", headers=web).json()
    assert summary["reimbursement_closed"] and summary["remaining_minor"] == 1600


def test_edit_inferred_group_assigns_id_and_keeps_other_receipts_separate(api):
    c, web, _ = api
    for book in ("main", "work"):
        for key, suffix in (("a", ".001Z"), ("b", ".999Z")):
            _add(api, key, book=book)
            _add(api, "r" + key, key, book=book, at=AT[:-1] + suffix)
    _add(api, "explicit", "a", batch="another")
    _add(api, "refund", "b", refund=True)
    _add(api, "later", "b", at="2026-06-18T14:30:01Z")
    _add(api, "other-account", "b", account="cash")
    assert c.get(READ_BATCH + "refund", headers=web).status_code == 404
    rows = _receipts(api, "ra")
    assert {row["id"] for row in rows} == {"ra", "rb"}
    assert {row["remaining_minor"] for row in rows} == {0}
    payload = _edit_payload(rows)
    payload.update(account_id="cash", account_name="cash")
    assert _edit(api, {**payload, "reimbursement_batch_id": "another"}).status_code == 409
    response = _edit(api, payload)
    assert response.status_code == 200, response.text
    batch_id = response.json()["entity_id"]
    assert batch_id and batch_id != "another"
    assert _edit(api, payload).json()["entity_id"] == batch_id
    assert {r["financial_details"]["reimbursement_batch_id"] for r in _receipts(api, "rb")} == {batch_id}
    for row in _page(api, group_reimbursements=False, ledger_id="work", tx_type="income")["items"]:
        assert not row["financial_details"]["reimbursement_batch_id"]
        assert row["account_id"] == "bank"
    assert len(_receipts(api, "explicit")) == len(_receipts(api, "other-account")) == 1


def test_ambiguous_legacy_receipts_cannot_be_edited_together(api):
    c, web, _ = api
    for key in ("a", "b"):
        _add(api, key)
        _add(api, "r" + key, key)
    payload = _edit_payload(_receipts(api, "ra"))
    _add(api, "duplicate", "a")
    assert c.get(READ_BATCH + "rb", headers=web).status_code == 409
    assert _edit(api, payload).status_code == 409
    assert _page(api, tx_type="income")["total"] == 3


def test_batch_edit_rejects_stale_incomplete_or_mixed_selection_before_any_change(api):
    c, _, phone = api
    for key in ("a", "b", "c"):
        _add(api, key, amount=20)
        _add(api, "r" + key, key, batch="group", amount=3)
    _add(api, "another", "a", batch="second")
    before = _receipts(api, "rb")
    payload = _edit_payload(before)
    payload.update(account_id="cash", account_name="cash")
    for field, wrong in (
        ("account_id", "missing"), ("account_name", "stale"), ("currency", "USD"),
        ("reimbursement_batch_id", None), ("reimbursement_batch_id", "other"),
        ("allocations", payload["allocations"][:2]),
    ):
        assert _edit(api, {**payload, field: wrong}).status_code == 409
    for field, wrong in (
        ("receipt_id", "another"), ("expected_revision", 0),
        ("original_transaction_id", "other"), ("remaining_minor", 10),
    ):
        mixed = deepcopy(payload)
        mixed["allocations"][-1][field] = wrong
        assert _edit(api, mixed).status_code == 409
    for field, wrong in (
        ("amount_minor", 0), ("amount_minor", 12.1), ("amount_minor", 9_007_199_254_740_991),
        ("receipt_id", "rb"),
    ):
        invalid = deepcopy(payload)
        invalid["allocations"][-1][field] = wrong
        assert _edit(api, invalid).status_code == 422
    assert _edit(api, {**payload, "account_name": None}).status_code == 422
    assert _receipts(api, "rb") == before

    _add(api, "partial", "b", refund=True)
    conflict = _edit(api, payload)
    assert conflict.status_code == 409
    assert conflict.json()["error_code"] == "REVISION_CONFLICT"
    refreshed = _edit_payload(_receipts(api, "rb"))
    refreshed.update(account_id="cash", account_name="cash")
    _push(c, phone, "main", "transaction", "ra", {"note": "edited on another device"})
    assert _edit(api, refreshed).status_code == 409
    assert {r["account_id"] for r in _receipts(api, "rb")} == {"bank"}
    _push(c, phone, "main", "transaction", "rc", {}, action="delete")
    assert _edit(api, refreshed).status_code == 409
    assert {r["id"] for r in _receipts(api, "rb")} == {"ra", "rb"}


def test_batch_edit_requires_membership_and_receiving_account_in_owners_dictionary(api):
    c, web, phone = api
    _submit(api, _batch(api))
    seed = _page(api, tx_type="income")["items"][0]["id"]
    payload = _edit_payload(_receipts(api, seed))
    payload.update(account_id="cash", account_name="cash")
    editor = {
        "Authorization": "Bearer " + _login(c, "other@example.org", client_type="web", device_id="editor"),
        "X-Device-ID": "editor",
    }
    other = (c, editor, phone)
    assert c.get(READ_BATCH + seed, headers=editor).status_code == 404
    assert _edit(other, payload).status_code == 404
    invite = c.post("/api/v1/ledgers/main/invites", headers=web, json={"role": "editor", "expires_in_hours": 24})
    assert invite.status_code == 201, invite.text
    code = invite.json()["code"]
    accepted = c.post(f"/api/v1/invites/{code}/accept", headers=editor)
    assert accepted.status_code == 200, accepted.text
    assert _receipts(other, seed) == _receipts(api, seed)
    for field in ("excludeFromTotal", "hidden"):
        _push(c, phone, None, "account", field, {"name": field, "type": "cash", "currency": "CNY", field: True})
        assert _edit(other, {**payload, "account_id": field, "account_name": field}).status_code == 409
    result = _edit(other, payload)
    assert result.status_code == 200, result.text
    assert {row["account_id"] for row in _receipts(api, seed)} == {"cash"}


def test_late_settlement_error_rolls_back_earlier_rows_and_sync_events(api, monkeypatch):
    from src.routers.write import _shared
    from src.services.settlements import SettlementConflict

    c, _, phone = api
    _submit(api, _batch(api))
    seed = _page(api, tx_type="income")["items"][0]["id"]
    before = _receipts(api, seed)
    payload = _edit_payload(before)
    payload.update(account_id="cash", account_name="cash")
    upsert = _shared._LEDGER_PROJECTION_UPSERTERS["transaction"]
    seen = []

    def fail_on_last(db, **kwargs):
        seen.append(kwargs["payload"]["syncId"])
        if len(seen) == len(before):
            raise SettlementConflict("test concurrent conflict")
        upsert(db, **kwargs)

    with monkeypatch.context() as patch:
        patch.setitem(_shared._LEDGER_PROJECTION_UPSERTERS, "transaction", fail_on_last)
        assert _edit(api, payload).status_code == 409
    assert len(seen) == 2
    assert _receipts(api, seed) == before
    pull = c.get("/api/v1/sync/pull", headers=phone, params={"since": payload["base_change_id"]})
    assert pull.json()["changes"] == []
    assert _edit(api, payload).status_code == 200
