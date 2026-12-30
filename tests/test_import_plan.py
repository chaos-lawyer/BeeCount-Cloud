"""Ordinary file import tests. All API calls use a fresh in-memory SQLite."""
from __future__ import annotations

from datetime import date, datetime
from io import BytesIO

import pytest
from openpyxl import Workbook
from test_import_csv import _iter_sse, _login, _make_client, _make_ledger

from src.main import app
from src.services.import_data.cache import clear_all


@pytest.fixture
def book():
    client = _make_client()
    token = _login(client)
    ledger_id = _make_ledger(client, token)
    headers = {"Authorization": f"Bearer {token}"}

    class Book:
        def upload(self, data, tz_offset=480):
            name = "book.xlsx" if isinstance(data, bytes) else "book.csv"
            response = client.post(
                "/api/v1/import/upload", headers=headers, files={"file": (name, data)},
                data={"target_ledger_id": ledger_id, "tz_offset_minutes": str(tz_offset)},
            )
            assert response.status_code == 200, response.text
            self.token = response.json()["import_token"]
            self.signature = response.json()["preview_id"]
            return response.json()

        def preview(self, **kwargs):
            response = client.post(f"/api/v1/import/{self.token}/preview", headers=headers, json=kwargs)
            assert response.status_code == 200, response.text
            self.signature = response.json()["preview_id"]
            return response.json()

        def execute(self, expected="complete"):
            with client.stream(
                "POST", f"/api/v1/import/{self.token}/execute", headers=headers,
                params={"preview_id": self.signature},
            ) as response:
                assert response.status_code == 200, response.read()
                last = list(_iter_sse(response))[-1]
            assert last["event"] == expected, last
            return last["data"]

        def transactions(self):
            return client.get(f"/api/v1/read/ledgers/{ledger_id}/transactions", headers=headers).json()

        def accounts(self):
            return {a["name"]: a["balance"] for a in
                    client.get("/api/v1/read/workspace/accounts", headers=headers).json()}

        def expense(self):
            return client.get(f"/api/v1/read/ledgers/{ledger_id}", headers=headers).json()["expense_total"]

        def reject_stale_execute(self, signature):
            response = client.post(
                f"/api/v1/import/{self.token}/execute", headers=headers, params={"preview_id": signature},
            )
            assert response.status_code == 409
            assert response.json()["error_code"] == "IMPORT_PREVIEW_CHANGED"

        def other_ledger(self):
            response = client.post(
                "/api/v1/write/ledgers", headers=headers, json={"ledger_name": "second", "currency": "CNY"},
            )
            return response.json()["entity_id"]

        def history(self, suffix="", *, data=None, expected=200, ledger=None):
            url = f"/api/v1/import/history/{ledger or ledger_id}{suffix}"
            response = client.get(url, headers=headers) if data is None else client.post(
                url, headers=headers, json=data,
            )
            assert response.status_code == expected, response.text
            return response.json()

        def edit(self, tid):
            response = client.patch(f"/api/v1/write/ledgers/{ledger_id}/transactions/{tid}", headers=headers, json={
                "base_change_id": 0, "note": "Updated",
            })
            assert response.status_code == 200, response.text

        def refund(self, tid):
            account = self.transactions()[0]["account_id"]
            response = client.post(f"/api/v1/write/ledgers/{ledger_id}/transactions", headers=headers, json={
                "base_change_id": 0, "tx_type": "income", "amount": 1,
                "happened_at": "2026-12-28T04:00:00Z", "account_id": account,
                "financial_details": {"settlement_kind": "refund", "original_transaction_id": tid},
            })
            assert response.status_code == 200, response.text

        def link_payment(self, tid):
            transfer = next(row for row in self.transactions() if row["id"] == tid)
            path = f"/api/v1/write/ledgers/{ledger_id}/transactions"
            principal = client.patch(f"{path}/{tid}", headers=headers, json={
                "base_change_id": 0, "financial_details": {"debt_kind": "borrow"},
            })
            assert principal.status_code == 200, principal.text
            result = client.post(path, headers=headers, json={
                "base_change_id": 0, "tx_type": "transfer", "amount": 1,
                "happened_at": "2026-12-28T04:00:00Z",
                "from_account_id": transfer["to_account_id"], "to_account_id": transfer["from_account_id"],
                "financial_details": {"debt_kind": "repay", "debt_origin_id": tid},
            })
            assert result.status_code == 200, result.text

        def concurrent_change(self):
            response = client.post(f"/api/v1/write/ledgers/{ledger_id}/transactions", headers=headers, json={
                "base_change_id": 0, "tx_type": "expense", "amount": 20,
                "happened_at": "2026-12-23T04:00:00Z", "note": "Changed",
            })
            assert response.status_code == 200

    try:
        yield Book()
    finally:
        clear_all()
        app.dependency_overrides.clear()


def test_import_matches_accounts_and_normalizes_timezone_and_amount(book):
    data = (
        "Type,Category,Subcategory,Amount,Account,From Account,To Account,Note,Time,Tags,Attachments\n"
        "Expense,Food,Lunch,20.00,微信,,,午餐,2026-12-23 12:00:00,,\n"
        "Expense,Travel,Train,20.00,支付宝,,,地铁充值,2026-12-23 12:00:00,,\n"
    )
    stats = book.upload(data)["stats"]
    assert (stats["create_count"], stats["skipped_dedup"]) == (2, 0)
    result = book.execute()
    assert result["created_tx_count"] == 2 and result["skipped_count"] == 0
    assert book.accounts() == {"微信": -20, "支付宝": -20}
    ids = {r["source_row_number"]: r["transaction_id"] for r in result["rows"]}
    assert {r["id"]: (r["account_name"], r["note"]) for r in book.transactions()} == {
        ids[2]: ("微信", "午餐"), ids[3]: ("支付宝", "地铁充值"),
    }
    for retry in (data, data.replace("20.00", "20").replace(" 12:00:00", "T04:00:00Z")):
        stats = book.upload(retry)["stats"]
        assert (stats["create_count"], stats["skipped_dedup"]) == (0, 2)
        replay = book.execute()
        assert replay["created_tx_count"] == 0 and replay["skipped_count"] == 2
        assert replay["new_change_id"] == result["new_change_id"]
        assert {r["source_row_number"]: r["transaction_id"] for r in replay["rows"]} == ids
        assert book.accounts() == {"微信": -20, "支付宝": -20}


def meals(*stamps, note="午餐"):
    return "类型,金额,时间,分类,账户,备注\n" + "".join(
        f"支出,20,{stamp},餐饮,现金,{note}\n" for stamp in stamps
    )


def test_explicit_card_payment_preserved_without_reclassifying_legacy_transfers(book):
    header = "类型,金额,时间,分类,转出账户,转入账户,备注\n"
    payment = "信用卡还款,30,2026-12-23 08:00,,现金,卡,本月账单\n"
    transfer = "转账,15,2026-12-23 20:00,,现金,卡,还款\n"
    data = header + payment + transfer
    assert book.upload(data)["stats"]["create_count"] == 2
    assert book.execute()["created_tx_count"] == 2
    rows = {tx["amount"]: tx for tx in book.transactions()}
    assert rows[30]["tx_type"] == rows[15]["tx_type"] == "transfer"
    assert rows[30]["financial_details"]["is_repayment"] is True
    assert rows[15]["financial_details"] is None
    assert book.accounts() == {"现金": -45, "卡": 45}
    assert book.upload(data)["stats"]["skipped_dedup"] == 2
    assert book.upload(header + payment.replace("信用卡还款", "转账"))["stats"]["review_count"] == 1
    assert book.upload(header + payment.replace("现金,卡", "现金,"))["stats"]["parse_errors_total"] == 1


@pytest.mark.parametrize("offset,late,midnight", [
    (480, "2026-12-23T15:59:59Z", "2026-12-23T16:00:00Z"),
    (-300, "2026-12-24T04:59:59Z", "2026-12-24T05:00:00Z"),
])
def test_import_compares_calendar_dates_in_mapping_timezone(book, offset, late, midnight):
    book.upload(meals("2026-12-23"), offset)
    existing = book.execute()["rows"][0]["transaction_id"]
    original = book.transactions()[0]
    preview = book.upload(meals(late, midnight), offset)
    assert [tx["action"] for tx in preview["sample_transactions"]] == ["skip", "create"]
    rows = book.execute()["rows"]
    assert rows[0]["transaction_id"] == existing
    saved = next(r for r in book.transactions() if r["id"] == existing)
    assert saved["happened_at"] == original["happened_at"]
    assert book.accounts() == {"现金": -40}


def test_import_pairs_each_purchase_once_and_prefers_closest_time(book):
    book.upload(meals("2026-12-23 20:00"))
    dinner = book.execute()["rows"][0]["transaction_id"]
    preview = book.upload(meals("2026-12-23 08:02", "2026-12-23 20:01"))
    assert [tx["action"] for tx in preview["sample_transactions"]] == ["create", "skip"]
    breakfast, matched = book.execute()["rows"]
    assert matched["transaction_id"] == dinner
    assert book.accounts() == {"现金": -40}
    # Both rows are now on the books. File order is immaterial.
    book.upload(meals("2026-12-23 19:55", "2026-12-23 08:00"))
    retry = book.execute()
    assert retry["created_tx_count"] == 0
    assert [r["transaction_id"] for r in retry["rows"]] == [dinner, breakfast["transaction_id"]]


def test_import_reviews_ambiguous_time_and_shows_nearest_candidate(book):
    preview = book.upload(meals("2026-12-23 08:00", "2026-12-23 20:00"))
    assert preview["stats"]["create_count"] == 2
    _, evening = book.execute()["rows"]
    for stamp in ["2026-12-23", "2026-12-23 14:00"]:
        assert book.upload(meals(stamp))["stats"]["review_count"] == 1
    review = book.upload(meals("2026-12-23 19:59", note="晚餐"))["review_transactions"][0]
    assert review["transaction_id"] == evening["transaction_id"]
    assert "20:00" in review["matched_description"]
    assert book.preview(decisions={2: "skip"})["stats"]["skipped_dedup"] == 1
    assert book.execute()["created_tx_count"] == 0
    assert book.accounts() == {"现金": -40}


def test_xlsx_date_alone_does_not_rank_like_explicit_midnight(book):
    book.upload(meals("2026-12-23 08:00", "2026-12-23 20:00"))
    morning, evening = book.execute()["rows"]
    for value, expected in [
        (date(2026, 12, 23), None),
        (datetime(2026, 12, 23), morning),
        (datetime(2026, 12, 23, 19, 59), evening),
    ]:
        workbook = Workbook()
        sheet = workbook.active
        sheet.append(["类型", "金额", "时间", "分类", "账户", "备注"])
        sheet.append(["支出", 20, value, "餐饮", "现金", "午餐"])
        buf = BytesIO()
        workbook.save(buf)
        row = book.upload(buf.getvalue())["sample_transactions"][0]
        if expected:
            assert row["has_time"] and row["action"] == "skip"
            assert row["transaction_id"] == expected["transaction_id"]
        else:
            assert not row["has_time"] and row["action"] == "review"


def test_import_reserves_details_and_orders_before_looking_at_time(book):
    book.upload(meals("2026-12-23 20:00"))
    book.execute()
    data = meals("2026-12-23 20:01", note="晚餐") + meals("2026-12-23 09:00").splitlines(True)[1]
    assert [r["action"] for r in book.upload(data)["sample_transactions"]] == ["create", "skip"]
    header = "类型,金额,时间,分类,账户,来源,订单号,备注\n"
    known = "支出,30,2026-12-23 20:00,餐饮,现金,A,01,午餐\n"
    book.upload(header + known)
    book.execute()
    other = "支出,30,2026-12-23 20:01,餐饮,现金,,,午餐\n"
    retry = book.upload(header + other + known.replace("12-23", "12-24"))
    assert [r["reason"] for r in retry["sample_transactions"]] == ["new", "order"]


def test_order_key_scoped_to_platform_and_can_only_skip_matching_orders(book):
    csv = (
        "类型,金额,时间,分类,账户,来源,订单号,备注\n"
        "支出,20,2026-12-23 12:00,餐饮,现金,A,01,午餐\n"
        "支出,20,2026-12-23 12:00,餐饮,现金,A,02,午餐\n"
        "支出,20,2026-12-23 12:00,餐饮,现金,B,01,午餐\n"
        "支出,20,2026-12-23 12:00,餐饮,现金,A,01,午餐已核对\n"
    )
    preview = book.upload(csv)
    assert preview["stats"]["skipped_dedup"] == 1
    assert preview["sample_transactions"][3]["matched_row"] == 2
    result = book.execute()
    assert result["created_tx_count"] == 3 and result["skipped_count"] == 1
    assert result["rows"][-1]["transaction_id"] == result["rows"][0]["transaction_id"]
    preview = book.upload(csv.replace("午餐", "新备注"))
    assert preview["stats"]["skipped_dedup"] == 4
    assert book.execute()["created_tx_count"] == 0
    assert book.accounts() == {"现金": -60}


def test_duplicate_in_file_and_insert_all_are_previewed_exactly(book):
    data = "类型,金额,时间,分类,账户,备注\n" + "支出,20,2026-12-23,餐饮,现金,午餐\n" * 2
    preview = book.upload(data)
    assert preview["stats"]["skipped_dedup"] == 1
    assert preview["sample_transactions"][1]["reason"] == "exact"
    assert book.execute()["created_tx_count"] == 1
    book.upload(data)
    stats = book.preview(dedup_strategy="insert_all")["stats"]
    assert stats["create_count"] == 2 and stats["skipped_dedup"] == 0
    assert book.execute()["created_tx_count"] == 2
    assert book.accounts() == {"现金": -60}


@pytest.mark.parametrize("decision,count", [("skip", 1), ("create", 2)])
def test_uncertain_matches_require_decision_and_can_keep_both(book, decision, count):
    preview = book.upload(
        "类型,金额,时间,分类,账户,商户,备注\n"
        "支出,20,2026-12-23,餐饮,现金,A,午餐\n"
        "支出,20,2026-12-23,餐饮,现金,B,午餐\n"
    )
    assert preview["stats"]["review_count"] == 1 and preview["stats"]["skipped_dedup"] == 0
    assert preview["review_transactions"][0]["source_row_number"] == 3
    assert book.execute("error")["code"] == "IMPORT_REVIEW_REQUIRED"
    assert book.transactions() == []
    assert book.preview(decisions={3: decision})["stats"]["create_count"] == count
    assert book.execute()["created_tx_count"] == count
    assert len(book.transactions()) == count


def test_xlsx_keeps_distinct_currencies_and_requires_base_amounts(book):
    workbook = Workbook()
    sheet = workbook.active
    sheet.append(["类型", "金额", "币种", "时间", "分类", "账户", "本位币金额"])
    sheet.append(["支出", 20, "CNY", "2026-12-23", "餐饮", "现金", None])
    sheet.append(["支出", 20, "usd", "2026-12-23", "餐饮", "现金", None])
    sheet.append(["支出", 20, "EUR", "2026-12-23", "餐饮", "欧元", 150])
    buf = BytesIO()
    workbook.save(buf)
    data = buf.getvalue()
    preview = book.upload(data)
    assert preview["stats"]["missing_rates"] == ["USD"]
    assert preview["stats"]["total_signed_amount"] is None
    assert [r["currency"] for r in preview["stats"]["currency_totals"]] == ["CNY", "EUR", "USD"]
    assert preview["sample_transactions"][1]["account_name"] == "现金 (USD)"
    assert book.execute("error")["code"] == "IMPORT_REVIEW_REQUIRED"
    assert book.accounts() == {}
    updated = book.preview(rates={"USD": "7.2"})
    assert updated["stats"]["total_signed_amount"] == "-314.00"
    assert book.execute()["created_tx_count"] == 3
    assert book.expense() == 314
    assert book.accounts() == {"现金": -20, "现金 (USD)": -20, "欧元": -20}
    assert book.upload(data)["stats"]["missing_rates"] == []
    assert book.execute()["skipped_count"] == 3


def test_beecount_currency_and_source_account_pair_round_trip(book):
    csv = (
        "Type,Category,Subcategory,Amount,Currency,Account,From Account,To Account,Note,Time,Tags,Attachments,Native Amount\n"
        "Transfer,,,20,USD,,A,B,Pay,2026-12-23 12:00:00,,,143\n"
        "Transfer,,,20,USD,,A,C,Pay,2026-12-23 12:00:00,,,143\n"
    )
    preview = book.upload(csv)
    assert preview["current_mapping"]["currency"] == "Currency"
    assert preview["stats"]["create_count"] == 2
    book.execute()
    assert book.accounts() == {"A": -40, "B": 20, "C": 20}
    assert book.upload(csv)["stats"]["skipped_dedup"] == 2


def test_changed_ledger_requires_new_confirmation(book):
    book.upload("类型,金额,时间,分类\n支出,20,2026-12-23 12:00,餐饮\n")
    book.concurrent_change()
    assert book.execute("error")["code"] == "IMPORT_PREVIEW_CHANGED"
    assert len(book.transactions()) == 1
    assert book.preview()["stats"]["review_count"] == 1


def test_invalid_currency_and_precision_never_silently_change_money(book):
    preview = book.upload(
        "类型,金额,币种,时间,分类\n"
        "支出,20,C$,2026-12-23,餐饮\n"
        "支出,20.001,CNY,2026-12-23,餐饮\n"
    )
    assert preview["stats"]["parse_errors_total"] == 2
    assert book.execute("error")["code"] == "PARSE_INVALID_FIELD"
    assert book.transactions() == []

def test_switching_target_or_mapping_invalidates_previous_confirmation(book):
    preview = book.upload("类型,金额,时间,分类,备注,补充\n支出,20,2026-12-23,餐饮,午餐,地铁\n")
    changed = book.preview(target_ledger_id=book.other_ledger())
    book.reject_stale_execute(preview["preview_id"])
    book.preview(mapping={**changed["current_mapping"], "note": "补充"})
    book.reject_stale_execute(changed["preview_id"])
    assert book.transactions() == []


def test_old_entry_without_order_id_is_not_duplicated_silently_by_new_export(book):
    book.upload("类型,金额,时间,分类,账户\n支出,20,2026-12-23,餐饮,现金\n")
    assert book.execute()["created_tx_count"] == 1
    preview = book.upload("类型,金额,时间,分类,账户,来源,订单号\n支出,20,2026-12-23,餐饮,现金,A,1\n")
    assert preview["stats"]["review_count"] == 1
    assert book.execute("error")["code"] == "IMPORT_REVIEW_REQUIRED"
    assert book.accounts() == {"现金": -20}

def test_history_undo_rechecks_receipts_and_revisions_and_does_not_delete_skips(book):
    book.upload(
        "类型,金额,时间,分类,账户,来源,订单号\n"
        "支出,20,2026-12-23,餐饮,现金,A,1\n"
        "支出,25,2026-12-24,餐饮,现金,A,2\n"
        "支出,30,2026-12-25,餐饮,现金,A,3\n"
        "支出,30,2026-12-25,餐饮,现金,A,3\n"
    )
    receipt = book.execute()
    batch_id = receipt["batch_id"]
    tid1, tid2 = [r["transaction_id"] for r in receipt["rows"][:2]]
    history = book.history()
    assert history["items"][0]["batch_id"] == batch_id
    assert history["items"][0]["created"] == 3 and history["items"][0]["skipped"] == 1
    path = f"/{batch_id}"
    book.history(path, ledger=book.other_ledger(), expected=404)
    before = book.history(path)
    assert before["eligible"] == 3, before
    book.edit(tid1)
    book.refund(tid2)
    book.history(path + "/undo", data={"preview_id": before["preview_id"], "count": 3}, expected=409)
    assert len(book.transactions()) == 4
    updated = book.history(path)
    assert [r["undo_state"] for r in updated["rows"]] == ["edited", "linked", "eligible", "skipped"]
    params = {"preview_id": updated["preview_id"], "count": 1}
    result = book.history(path + "/undo", data=params)
    assert result["undone"] and result["eligible"] == 0
    assert [r["undo_state"] for r in result["rows"]] == ["edited", "linked", "undone", "skipped"]
    assert book.history(path + "/undo", data=params) == result
    assert len(book.transactions()) == 3
    assert book.accounts() == {"现金": -44}


def test_import_undo_protects_debt_principal_with_later_payments(book):
    book.upload(
        "Type,Category,Subcategory,Amount,Account,From Account,To Account,Note,Time,Tags,Attachments\n"
        "Transfer,,,20,,Loan,Cash,,2026-12-23 12:00:00,,\n"
        "Expense,Food,,10,Cash,,,,2026-12-23 12:01:00,,\n"
    )
    receipt = book.execute()
    path = f"/{receipt['batch_id']}"
    before = book.history(path)
    book.link_payment(receipt["rows"][0]["transaction_id"])
    book.history(path + "/undo", data={"preview_id": before["preview_id"], "count": 2}, expected=409)
    after = book.history(path)
    assert [row["undo_state"] for row in after["rows"]] == ["linked", "eligible"]
    book.history(path + "/undo", data={"preview_id": after["preview_id"], "count": 1})
    assert book.accounts() == {"Cash": 19, "Loan": -19}


@pytest.mark.parametrize("operation", ["execute", "undo"])
@pytest.mark.parametrize("change", ["revoked", "soft_deleted"])
def test_import_rechecks_write_access_under_lock(book, monkeypatch, operation, change):
    from sqlalchemy import update

    from src.models import Ledger, LedgerMember, SyncChange, utcnow
    from src.routers.import_data import endpoints

    book.upload("类型,金额,时间,分类,账户\n支出,20,2026-12-23,餐饮,现金\n")
    if operation == "undo":
        path = f"/{book.execute()['batch_id']}"
        receipt = book.history(path)
    before = book.transactions()
    lock = endpoints.lock_ledger_for_materialize

    def change_while_waiting(db, lid):
        lock(db, lid)
        if change == "revoked":
            db.execute(update(LedgerMember).where(LedgerMember.ledger_id == lid).values(role="viewer"))
        else:
            ledger = db.get(Ledger, lid)
            db.add(SyncChange(
                ledger_id=lid, user_id=ledger.user_id, entity_type="ledger_snapshot",
                entity_sync_id=ledger.external_id, action="delete", payload_json={}, updated_at=utcnow(),
            ))
            db.flush()

    monkeypatch.setattr(endpoints, "lock_ledger_for_materialize", change_while_waiting)
    if operation == "undo":
        book.history(path + "/undo", data={"preview_id": receipt["preview_id"], "count": 1}, expected=404)
    else:
        assert book.execute("error")["code"] == "IMPORT_LEDGER_NOT_FOUND"
    assert book.transactions() == before
    assert book.accounts() == ({"现金": -20} if operation == "undo" else {})
