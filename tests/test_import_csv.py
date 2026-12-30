"""账本导入端到端测试 —— upload / preview / execute(SSE) + parser unit。

设计:.docs/web-ledger-import.md §3.9
"""
from __future__ import annotations

import io
import json
from datetime import datetime, timezone
from decimal import Decimal

import pytest
from fastapi.testclient import TestClient
from sqlalchemy import create_engine, select
from sqlalchemy.orm import sessionmaker
from sqlalchemy.pool import StaticPool

from src.database import Base, get_db
from src.main import app
from src.models import ReadTxProjection
from src.services.import_data import (
    ImportFieldMapping,
    apply_mapping,
    parse_csv_text,
)
from src.services.import_data.cache import clear_all
from src.services.import_data.parsers.beecount import BeeCountParser
from src.services.import_data.parsers.generic import GenericParser


# ──────────────────── infra ────────────────────


def _make_client() -> TestClient:
    engine = create_engine(
        "sqlite://",
        connect_args={"check_same_thread": False},
        poolclass=StaticPool,
    )
    Base.metadata.create_all(bind=engine)
    Session = sessionmaker(bind=engine, autocommit=False, autoflush=False)

    def override_get_db():
        db = Session()
        try:
            yield db
        finally:
            db.close()

    app.dependency_overrides[get_db] = override_get_db
    return TestClient(app)


def _login(client: TestClient, email: str = "imp@test.com") -> str:
    client.post(
        "/api/v1/auth/register",
        json={
            "email": email,
            "password": "Pa$$word1!",
            "device_id": "d-web",
            "client_type": "web",
            "device_name": "pytest",
            "platform": "test",
        },
    )
    r = client.post(
        "/api/v1/auth/login",
        json={
            "email": email,
            "password": "Pa$$word1!",
            "device_id": "d-web",
            "client_type": "web",
            "device_name": "pytest",
            "platform": "test",
        },
    )
    return r.json()["access_token"]


def _make_ledger(client: TestClient, token: str) -> str:
    r = client.post(
        "/api/v1/write/ledgers",
        json={"ledger_name": "imp", "currency": "CNY"},
        headers={"Authorization": f"Bearer {token}", "X-Device-ID": "d-web"},
    )
    return r.json()["entity_id"]


@pytest.fixture(autouse=True)
def _clear_cache():
    clear_all()
    yield
    clear_all()


def test_qianji_preview_authenticates_and_does_not_add_ledger_transactions():
    client = _make_client()
    token = _login(client)
    ledger_id = _make_ledger(client, token)
    source = [
        {"key": "original", "type": "Spend", "money": 100, "currency": "CNY",
         "date": "2026-03-01 12:00:00", "asset": 1},
        {"key": "refund", "type": "Refund", "money": 30, "currency": "CNY",
         "date": "2026-04-01 12:00:00", "asset": 2, "sourceid": "original"},
    ]
    path = "/api/v1/import/qianji/preview"
    files = {"file": ("book.txt", json.dumps(source).encode(), "application/json")}
    assert client.post(path, files=files, data={"ledger_name": "Test"}).status_code == 401

    headers = {"Authorization": f"Bearer {token}"}
    preview = client.post(path, headers=headers, files=files, data={"ledger_name": "Test"})
    assert preview.status_code == 200
    assert preview.json() == {"ledgers": {"Test": {
        "source_records": 2,
        "by_source_type": {"Refund": 1, "Spend": 1},
        "by_disposition": {"ready": 2, "clearing": 0, "history": 0},
        "linked_adjustments": 1,
        "unlinked_adjustments": 0,
        "excess_adjustment_groups": 0,
    }}}
    transactions = client.get(f"/api/v1/read/ledgers/{ledger_id}/transactions", headers=headers)
    assert transactions.status_code == 200
    assert transactions.json() == []


def test_recording_financial_details_survive_web_reads_and_full_sync():
    client = _make_client()
    token = _login(client)
    ledger_id = _make_ledger(client, token)
    headers = {"Authorization": f"Bearer {token}"}
    path = f"/api/v1/write/ledgers/{ledger_id}/transactions"
    original = client.post(path, headers=headers, json={
        "base_change_id": 0, "tx_type": "expense", "amount": 95,
        "happened_at": "2026-03-01T04:00:00Z",
        "financial_details": {"reimbursable": True, "discount_minor": 500},
    })
    assert original.status_code == 200
    tx_id = original.json()["entity_id"]
    updated = client.patch(f"{path}/{tx_id}", headers=headers, json={
        "base_change_id": original.json()["new_change_id"], "note": "older editor",
    })
    assert updated.status_code == 200
    read = client.get(f"/api/v1/read/ledgers/{ledger_id}/transactions", headers=headers)
    assert read.json()[0]["amount"] == 95
    assert read.json()[0]["financial_details"]["discount_minor"] == 500
    assert read.json()[0]["financial_details"]["reimbursable"] is True
    full = client.get("/api/v1/sync/full", params={"ledger_id": ledger_id}, headers=headers)
    assert full.status_code == 200
    snapshot = json.loads(full.json()["snapshot"]["payload"]["content"])
    assert snapshot["items"][0]["financialDetails"]["discount_minor"] == 500

    cleared = client.patch(f"{path}/{tx_id}", headers=headers, json={
        "base_change_id": updated.json()["new_change_id"], "financial_details": None,
    })
    assert cleared.status_code == 200
    final = client.get(f"/api/v1/read/ledgers/{ledger_id}/transactions", headers=headers)
    assert final.json()[0]["financial_details"] is None


def test_adjusted_transfer_keeps_distinct_debit_and_credit():
    client = _make_client()
    token = _login(client)
    ledger_id = _make_ledger(client, token)
    headers = {"Authorization": f"Bearer {token}"}
    account_ids = {}
    for name in ("Cash", "Credit"):
        result = client.post(
            f"/api/v1/write/ledgers/{ledger_id}/accounts", headers=headers,
            json={"base_change_id": 0, "name": name, "currency": "CNY", "account_type": "cash"},
        )
        assert result.status_code == 200
        account_ids[name] = result.json()["entity_id"]

    tx = {
        "base_change_id": 0, "tx_type": "transfer", "amount": 1000,
        "happened_at": "2026-03-01T04:00:00Z",
        "from_account_id": account_ids["Cash"], "to_account_id": account_ids["Credit"],
        "financial_details": {"fee_minor": 100, "discount_minor": 400},
    }
    endpoint = f"/api/v1/write/ledgers/{ledger_id}/transactions"
    assert client.post(endpoint, headers=headers, json=tx).status_code == 200
    invalid = {**tx, "financial_details": {"discount_minor": 100001}}
    assert client.post(endpoint, headers=headers, json=invalid).status_code == 422
    result = client.get("/api/v1/read/workspace/accounts", headers=headers)
    assert result.status_code == 200
    balances = {item["name"]: item["balance"] for item in result.json()}
    assert balances == {"Cash": -997.0, "Credit": 1000.0}


def test_linked_receipts_record_actual_cash_and_allocate_once():
    client = _make_client()
    token = _login(client)
    ledger_id = _make_ledger(client, token)
    headers = {"Authorization": f"Bearer {token}"}
    write_path = f"/api/v1/write/ledgers/{ledger_id}"
    read_path = f"/api/v1/read/ledgers/{ledger_id}"
    account = client.post(f"{write_path}/accounts", headers=headers, json={
        "base_change_id": 0, "name": "Cash", "currency": "CNY", "account_type": "cash",
    })
    assert account.status_code == 200
    cash_id = account.json()["entity_id"]
    expense = client.post(f"{write_path}/transactions", headers=headers, json={
        "base_change_id": 0, "tx_type": "expense", "amount": 100,
        "happened_at": "2026-03-01T04:00:00Z", "account_id": cash_id,
        "financial_details": {"reimbursable": True},
    })
    assert expense.status_code == 200, expense.text
    original_id = expense.json()["entity_id"]

    def receipt(kind, amount, when, account_id=cash_id):
        return client.post(f"{write_path}/transactions", headers=headers, json={
            "base_change_id": 0, "tx_type": "income", "amount": amount,
            "happened_at": when, "account_id": account_id,
            "financial_details": {"settlement_kind": kind, "original_transaction_id": original_id},
        })

    assert receipt("refund", 30, "2026-04-01T04:00:00Z", None).status_code == 409
    assert receipt("refund", 30, "2026-04-01T04:00:00Z").status_code == 200
    assert receipt("reimbursement_receipt", 40, "2026-05-01T04:00:00Z").status_code == 200
    summary_url = f"{read_path}/transactions/{original_id}/settlement"
    summary = client.get(summary_url, headers=headers).json()
    assert (summary["received_minor"], summary["remaining_minor"], summary["excess_minor"]) == (7000, 3000, 0)
    assert client.get(read_path, headers=headers).json()["expense_total"] == 0

    expense_url = f"{write_path}/transactions/{original_id}"
    closed = client.patch(expense_url, headers=headers, json={
        "base_change_id": expense.json()["new_change_id"],
        "financial_details": {"reimbursable": True, "reimbursement_closed": True},
    })
    assert closed.status_code == 200, closed.text
    assert client.get(read_path, headers=headers).json()["expense_total"] == 30
    assert receipt("refund", 45, "2026-06-01T04:00:00Z").status_code == 200
    summary = client.get(summary_url, headers=headers).json()
    assert [r["applied_minor"] for r in summary["receipts"]] == [3000, 4000, 3000]
    assert summary["excess_minor"] == 1500
    totals = client.get(read_path, headers=headers).json()
    assert (totals["income_total"], totals["expense_total"]) == (15, 0)
    assert client.get("/api/v1/read/workspace/accounts", headers=headers).json()[0]["balance"] == 15
    assert client.request("DELETE", expense_url, headers=headers, json={
        "base_change_id": closed.json()["new_change_id"],
    }).status_code == 409


def test_reimbursement_views_follow_app_push_and_keep_refunds_separate():
    client = _make_client()
    token = _login(client)
    ledger_id = _make_ledger(client, token)
    headers = {"Authorization": f"Bearer {token}"}
    write = f"/api/v1/write/ledgers/{ledger_id}"
    read = f"/api/v1/read/ledgers/{ledger_id}/transactions"
    account = client.post(f"{write}/accounts", headers=headers, json={
        "base_change_id": 0, "name": "Cash", "currency": "CNY", "account_type": "cash",
    }).json()["entity_id"]
    mobile = client.post("/api/v1/auth/login", json={
        "email": "imp@test.com", "password": "Pa$$word1!",
        "device_id": "d-reimbursement", "client_type": "app", "platform": "android",
    })
    assert mobile.status_code == 200, mobile.text
    mobile_headers = {"Authorization": f"Bearer {mobile.json()['access_token']}"}

    def push(sync_id, kind, amount, when, details, action="upsert"):
        result = client.post("/api/v1/sync/push", headers=mobile_headers, json={
            "device_id": "d-reimbursement", "return_results": True,
            "changes": [{
                "ledger_id": ledger_id, "entity_type": "transaction", "action": action,
                "entity_sync_id": sync_id, "updated_at": when,
                "payload": {"syncId": sync_id, "type": kind, "amount": amount,
                            "happenedAt": when, "accountId": account, "financialDetails": details},
            }],
        })
        assert result.status_code == 200 and result.json()["accepted"] == 1, result.text

    def ids(view=None):
        response = client.get(read, params={"reimbursement": view} if view else {}, headers=headers)
        assert response.status_code == 200, response.text
        return [row["id"] for row in response.json()]

    origin = {"reimbursable": True}
    receipt = {"settlement_kind": "reimbursement_receipt", "original_transaction_id": "advance"}
    refund = {**receipt, "settlement_kind": "refund"}
    push("advance", "expense", 100, "2026-03-01T04:00:00Z", origin)
    push("refund", "income", 30, "2026-04-01T04:00:00Z", refund)
    push("partial", "income", 60, "2026-04-02T04:00:00Z", receipt)
    assert ids("pending") == ["advance"]
    assert ids("closed") == []
    assert ids("receipts") == ["partial"]
    assert ids() == ["partial", "refund", "advance"]

    pulled = client.get("/api/v1/sync/pull", params={"since": 0}, headers=mobile_headers)
    assert pulled.status_code == 200, pulled.text
    details = {
        change["entity_sync_id"]: change["payload"].get("financialDetails")
        for change in pulled.json()["changes"] if change["entity_type"] == "transaction"
    }
    assert details["advance"]["reimbursable"] is True
    assert details["partial"]["original_transaction_id"] == "advance"
    assert details["partial"]["settlement_kind"] == "reimbursement_receipt"

    push("rest", "income", 10, "2026-05-01T04:00:00Z", receipt)
    assert ids("pending") == []
    assert ids("closed") == ["advance"]
    assert ids("receipts") == ["rest", "partial"]
    push("rest", "income", 10, "2026-05-02T04:00:00Z", receipt, action="delete")
    assert ids("pending") == ["advance"]


def _apply_qianji_review(client, headers, source):
    review = {"imp": {"此轮暂缓笔数": len(source), "暂缓交易": [
        {"钱迹原始记录": row} for row in source
    ]}}
    return client.post("/api/v1/import/qianji/apply", headers=headers,
                       files={"file": ("review.json", json.dumps(review), "application/json")})


def test_qianji_apply_posts_receipts_and_clearing_once_and_archives_zero_amount():
    client = _make_client()
    token = _login(client)
    ledger_id = _make_ledger(client, token)
    headers = {"Authorization": f"Bearer {token}"}
    base = {"currency": "CNY", "date": "2026-03-01 12:00:00", "category": "餐饮"}
    source = [
        {**base, "key": "paid", "type": "Reimburse record", "money": 40,
         "asset": 2, "sourceid": "original"},
        {**base, "key": "original", "type": "Reimburse", "money": 100, "asset": 1},
        {**base, "key": "zero", "type": "Reimburse record", "money": 0,
         "asset": 2, "sourceid": "original"},
        {**base, "key": "clearing", "type": "Repayment", "money": 20, "from": 1},
    ]
    result = _apply_qianji_review(client, headers, source)
    assert result.status_code == 200, (result.status_code, result.json())
    outcome = result.json()["ledgers"]["imp"]
    assert (outcome["created"], outcome["clearing"], outcome["history"]) == (3, 1, 1)
    retry = _apply_qianji_review(client, headers, source)
    assert retry.status_code == 200
    assert retry.json()["ledgers"]["imp"]["already_processed"] == 4
    assert retry.json()["ledgers"]["imp"]["new_change_id"] == outcome["new_change_id"]
    archive = client.get(f"/api/v1/import/qianji/history/{ledger_id}", headers=headers).json()["records"]
    archived = {row["id"]: row for row in archive}
    assert archived["zero"]["disposition"] == "history"
    assert archived["zero"]["transaction_id"] is None
    original = archived["original"]["transaction_id"]
    totals = client.get(f"/api/v1/read/ledgers/{ledger_id}/transactions/{original}/settlement",
                        headers=headers).json()
    assert (totals["received_minor"], totals["remaining_minor"]) == (4000, 6000)
    accounts = client.get("/api/v1/read/workspace/accounts", headers=headers).json()
    clearing = next(row for row in accounts if row["name"] == "钱迹迁移清算")
    assert clearing["balance"] == 20
    assert clearing["exclude_from_total"] is True

    # Check the actual incremental payload, independent of any read-side name lookup.
    changes = client.get("/api/v1/sync/pull?since=0", headers=headers).json()["changes"]
    items = {
        row["entity_sync_id"]: row["payload"] for row in changes if row["entity_type"] == "transaction"
    }
    account_ids = {row["name"]: row["id"] for row in accounts}
    for key, name in (("original", "钱迹账户-1"), ("paid", "钱迹账户-2")):
        item = items[archived[key]["transaction_id"]]
        assert (item["accountId"], item["accountName"]) == (account_ids[name], name)
    transfer = items[archived["clearing"]["transaction_id"]]
    assert transfer["financialDetails"]["debt_kind"] == "repay"
    assert "is_repayment" not in transfer["financialDetails"]
    assert (transfer["fromAccountId"], transfer["fromAccountName"]) == (account_ids["钱迹账户-1"], "钱迹账户-1")
    assert (transfer["toAccountId"], transfer["toAccountName"]) == (clearing["id"], clearing["name"])


def test_qianji_import_reuses_only_owner_accounts_and_tracks_renames():
    client = _make_client()
    token = _login(client)
    ledger_id = _make_ledger(client, token)
    headers = {"Authorization": f"Bearer {token}"}
    other = _login(client, "other@test.com")
    other_ledger = _make_ledger(client, other)
    second = client.post("/api/v1/write/ledgers", headers=headers, json={
        "ledger_name": "second", "currency": "CNY",
    }).json()["entity_id"]

    def create_account(owner, ledger):
        return client.post(f"/api/v1/write/ledgers/{ledger}/accounts", headers={
            "Authorization": f"Bearer {owner}",
        }, json={
            "base_change_id": 0, "name": "钱迹账户-1", "currency": "CNY", "account_type": "cash",
        }).json()["entity_id"]

    create_account(other, other_ledger)
    account_id = create_account(token, second)
    base = {"currency": "CNY", "date": "2026-03-01 12:00:00", "money": 25}
    source = [
        {**base, "key": "spent", "type": "Spend", "asset": 1},
        {**base, "key": "moved", "type": "Transfer", "from": 2, "target": 1},
        {**base, "key": "received", "type": "Income", "asset": 2},
    ]
    result = _apply_qianji_review(client, headers, source)
    assert result.status_code == 200, result.text

    def check_names(name):
        full = client.get("/api/v1/sync/full", params={"ledger_id": ledger_id}, headers=headers)
        snapshot = json.loads(full.json()["snapshot"]["payload"]["content"])
        items = {row["type"]: row for row in snapshot["items"]}
        expense, transfer, income = items["expense"], items["transfer"], items["income"]
        assert (expense["accountId"], expense["accountName"]) == (account_id, name)
        assert (transfer["toAccountId"], transfer["toAccountName"]) == (account_id, name)
        assert transfer["fromAccountName"] == income["accountName"] == "钱迹账户-2"
        assert transfer["fromAccountId"] == income["accountId"] != account_id

    check_names("钱迹账户-1")
    renamed = client.patch(f"/api/v1/write/ledgers/{second}/accounts/{account_id}", headers=headers,
                           json={"base_change_id": 0, "name": "工资卡"})
    assert renamed.status_code == 200, renamed.text
    retry = _apply_qianji_review(client, headers, source)
    assert retry.json()["ledgers"]["imp"]["already_processed"] == len(source)
    check_names("工资卡")


def test_linked_debt_transfers_cap_principal_and_keep_fees_separate():
    client = _make_client()
    token = _login(client)
    ledger_id = _make_ledger(client, token)
    headers = {"Authorization": f"Bearer {token}"}
    write = f"/api/v1/write/ledgers/{ledger_id}"
    read = f"/api/v1/read/ledgers/{ledger_id}"
    ids = {}
    for name, kind in [("Cash", "cash"), ("Personal loan", "loan")]:
        account = client.post(f"{write}/accounts", headers=headers, json={
            "base_change_id": 0, "name": name, "currency": "CNY", "account_type": kind,
        })
        assert account.status_code == 200
        ids[kind] = account.json()["entity_id"]

    def transfer(amount, kind, source, destination, **fields):
        return client.post(f"{write}/transactions", headers=headers, json={
            "base_change_id": 0, "tx_type": "transfer", "amount": amount,
            "happened_at": "2026-03-01T04:00:00Z",
            "from_account_id": ids[source], "to_account_id": ids[destination],
            "financial_details": {"debt_kind": kind, **fields},
        })

    loan = transfer(100, "borrow", "loan", "cash")
    assert loan.status_code == 200, loan.json()
    loan_id = loan.json()["entity_id"]
    payment = transfer(40, "repay", "cash", "loan", debt_origin_id=loan_id, fee_minor=100)
    assert payment.status_code == 200, payment.json()
    assert transfer(61, "repay", "cash", "loan", debt_origin_id=loan_id).status_code == 409
    assert transfer(10, "repay", "loan", "cash", debt_origin_id=loan_id).status_code == 409
    assert transfer(10, "collect", "loan", "cash", debt_origin_id=loan_id).status_code == 409
    result = client.get(f"{read}/transactions/{loan_id}/debt", headers=headers).json()
    assert (result["principal_minor"], result["paid_minor"], result["remaining_minor"]) == (10000, 4000, 6000)
    assert client.get(read, headers=headers).json()["expense_total"] == 1
    balances = client.get("/api/v1/read/workspace/accounts", headers=headers).json()
    assert {row["name"]: row["balance"] for row in balances} == {"Cash": 59, "Personal loan": -60}


def test_mobile_settlement_conflict_does_not_rollback_valid_push_rows():
    client = _make_client()
    token = _login(client)
    ledger_id = _make_ledger(client, token)
    headers = {"Authorization": f"Bearer {token}"}
    write = f"/api/v1/write/ledgers/{ledger_id}"
    account = client.post(f"{write}/accounts", headers=headers, json={
        "base_change_id": 0, "name": "Cash", "currency": "CNY", "account_type": "cash",
    }).json()["entity_id"]
    origin = client.post(f"{write}/transactions", headers=headers, json={
        "base_change_id": 0, "tx_type": "expense", "amount": 100, "account_id": account,
        "happened_at": "2026-03-01T04:00:00Z",
    }).json()["entity_id"]
    now = "2026-04-01T04:00:00Z"
    common = {"ledger_id": ledger_id, "entity_type": "transaction", "action": "upsert", "updated_at": now}
    mobile = client.post("/api/v1/auth/login", json={
        "email": "imp@test.com", "password": "Pa$$word1!",
        "device_id": "d-mobile-test", "client_type": "app",
    })
    assert mobile.status_code == 200
    mobile_headers = {"Authorization": f"Bearer {mobile.json()['access_token']}"}
    response = client.post("/api/v1/sync/push", headers=mobile_headers, json={
        "device_id": "d-mobile-test",
        "return_results": True,
        "changes": [
            {**common, "entity_sync_id": sync_id, "payload": {
                "syncId": sync_id, "type": "income", "amount": 20,
                "accountId": account, "happenedAt": now,
                "financialDetails": {"settlement_kind": "refund", "original_transaction_id": original},
            }}
            for sync_id, original in [("orphan", "missing"), ("receipt", origin)]
        ],
    })
    assert response.status_code == 200, response.json()
    result = response.json()
    assert result["accepted"] == 1
    assert result["rejected"] == 1
    assert result["results"][0]["reason"] == "settlement_conflict"
    read = f"/api/v1/read/ledgers/{ledger_id}/transactions/{origin}/settlement"
    assert client.get(read, headers=headers).json()["remaining_minor"] == 8000


# ──────────────────── unit: parsers ────────────────────


def test_beecount_parser_sniff_and_mapping():
    csv = (
        "Type,Category,Subcategory,Amount,Account,From Account,To Account,Note,Time,Tags,Attachments\n"
        "Expense,餐饮,午餐,35.00,招行,,,星巴克,2024-05-01 12:30:00,商务,\n"
    )
    data = parse_csv_text(raw_text=csv)
    assert data.source_format == "beecount"
    assert data.suggested_mapping.required_complete
    assert data.suggested_mapping.tx_type is not None
    assert data.suggested_mapping.amount is not None


def test_generic_parser_fuzzy_columns():
    csv = "类型,金额,时间,备注\n支出,35.00,2024-05-01 12:30,星巴克\n"
    data = parse_csv_text(raw_text=csv)
    assert data.source_format == "generic"
    assert data.suggested_mapping.tx_type == "类型"
    assert data.suggested_mapping.amount == "金额"
    assert data.suggested_mapping.happened_at == "时间"
    assert data.suggested_mapping.note == "备注"


def test_alipay_columns_via_generic():
    """支付宝特有列名 → generic parser 应该识别(全集 alias)。"""
    csv = (
        "交易时间,商品说明,金额(元),收/支,类别,收/付款方式\n"
        "2024-05-01,星巴克,35,支出,餐饮,招行\n"
    )
    data = parse_csv_text(raw_text=csv)
    assert data.source_format == "generic"
    m = data.suggested_mapping
    assert m.tx_type == "收/支"
    assert m.amount == "金额(元)"
    assert m.happened_at == "交易时间"
    assert m.category_name == "类别"
    assert m.note == "商品说明"


def test_wechat_columns_via_generic():
    csv = (
        "交易时间,交易类型,商品,金额(元),收/支\n"
        "2024-05-01,商品消费,星巴克,35,支出\n"
    )
    data = parse_csv_text(raw_text=csv)
    assert data.source_format == "generic"
    m = data.suggested_mapping
    assert m.tx_type == "收/支"
    assert m.happened_at == "交易时间"
    # 「交易类型」当作 category_name(wechat 这列实际意思就是分类)
    assert m.category_name == "交易类型"


def test_generic_does_not_sniff_branded():
    p = GenericParser()
    assert p.sniff("anything") is False


# ──────────────────── unit: transformer ────────────────────


def test_apply_mapping_happy_path():
    csv = "类型,金额,时间,分类,备注\n支出,35.00,2024-05-01 12:30,餐饮,星巴克\n"
    data = parse_csv_text(raw_text=csv)
    mapping = data.suggested_mapping
    txs, errors, _ = apply_mapping(rows=data.rows, mapping=mapping)
    assert errors == []
    assert len(txs) == 1
    assert txs[0].tx_type == "expense"
    assert txs[0].amount == Decimal("35.00")
    assert txs[0].note == "星巴克"
    assert txs[0].category_name == "餐饮"


def test_apply_mapping_required_field_missing():
    csv = "金额,时间\n35,2024-05-01\n"  # 没 type 列
    data = parse_csv_text(raw_text=csv)
    mapping = data.suggested_mapping
    # generic parser 认不出 tx_type
    assert mapping.tx_type is None
    txs, errors, _ = apply_mapping(rows=data.rows, mapping=mapping)
    # 必填映射不全 → 单条 PARSE_MAPPING_INCOMPLETE
    assert len(errors) == 1
    assert errors[0].code == "PARSE_MAPPING_INCOMPLETE"
    assert txs == []


def test_apply_mapping_tz_offset_local_to_utc():
    """issue #314: CSV 里是用户本地墙钟,应按客户端时区 offset 换算成 UTC,
    而不是直接当 UTC(否则 UTC+8 用户导入后会整体晚 8 小时)。"""
    csv = "类型,金额,时间,分类\n支出,35.00,2024-08-29 23:16,餐饮\n"
    data = parse_csv_text(raw_text=csv)
    mapping = data.suggested_mapping
    mapping.tz_offset_minutes = 480  # UTC+8(北京)
    txs, errors, _ = apply_mapping(rows=data.rows, mapping=mapping)
    assert errors == []
    # 23:16 北京时间 == 15:16 UTC
    assert txs[0].happened_at == datetime(2024, 8, 29, 15, 16, tzinfo=timezone.utc)


def test_apply_mapping_tz_offset_none_keeps_utc():
    """未传 tz_offset(老客户端)→ 保持旧行为:naive 当 UTC,向后兼容不破坏。"""
    csv = "类型,金额,时间,分类\n支出,35.00,2024-08-29 23:16,餐饮\n"
    data = parse_csv_text(raw_text=csv)
    mapping = data.suggested_mapping
    assert mapping.tz_offset_minutes is None
    txs, errors, _ = apply_mapping(rows=data.rows, mapping=mapping)
    assert errors == []
    assert txs[0].happened_at == datetime(2024, 8, 29, 23, 16, tzinfo=timezone.utc)


def test_apply_mapping_user_override():
    """generic parser 没识别 tx_type 时,用户手填映射应该工作。"""
    csv = "状态,金额,时间,分类\n支出,35,2024-05-01,餐饮\n"
    data = parse_csv_text(raw_text=csv)
    # 默认 mapping 推断不出 tx_type
    assert data.suggested_mapping.tx_type is None
    # 用户手填:状态 列 = tx_type
    mapping = ImportFieldMapping(
        tx_type="状态",
        amount="金额",
        happened_at="时间",
        category_name="分类",
    )
    txs, errors, _ = apply_mapping(rows=data.rows, mapping=mapping)
    assert errors == []
    assert len(txs) == 1
    assert txs[0].tx_type == "expense"


def test_datetime_explicit_format():
    """歧义日期 1/2/2024 在 MM/DD vs DD/MM 应该解析出不同月份。"""
    csv = "类型,金额,时间,分类\n支出,35,1/2/2024,餐饮\n"
    data = parse_csv_text(raw_text=csv)
    # MM/DD/YYYY → 1月2日
    m_us = ImportFieldMapping(
        tx_type="类型", amount="金额", happened_at="时间", category_name="分类",
        datetime_format="%m/%d/%Y",
    )
    txs, _, _ = apply_mapping(rows=data.rows, mapping=m_us)
    assert txs[0].happened_at.month == 1
    assert txs[0].happened_at.day == 2
    # DD/MM/YYYY → 2月1日
    m_eu = ImportFieldMapping(
        tx_type="类型", amount="金额", happened_at="时间", category_name="分类",
        datetime_format="%d/%m/%Y",
    )
    txs2, _, _ = apply_mapping(rows=data.rows, mapping=m_eu)
    assert txs2[0].happened_at.month == 2
    assert txs2[0].happened_at.day == 1


def test_expense_is_negative_option():
    """- 35.00 + expense_is_negative=True → tx_type=expense + amount=35。"""
    csv = "类型,金额,时间,分类\n,−35.00,2024-05-01,餐饮\n"  # type 空,靠负数判断
    data = parse_csv_text(raw_text=csv)
    mapping = ImportFieldMapping(
        tx_type="类型", amount="金额", happened_at="时间", category_name="分类",
        expense_is_negative=True,
        strip_currency_symbols=True,
    )
    txs, errors, _ = apply_mapping(rows=data.rows, mapping=mapping)
    assert errors == [], errors
    assert txs[0].tx_type == "expense"
    assert txs[0].amount == Decimal("35.00")


def test_xlsx_parse():
    """openpyxl 解析 .xlsx → 跟 CSV 走同一条路径,headers + rows 等价。"""
    from openpyxl import Workbook
    import io as _io

    wb = Workbook()
    ws = wb.active
    ws.append(["类型", "金额", "时间", "分类", "备注"])
    ws.append(["支出", 35.5, "2024-05-01 12:30", "餐饮", "星巴克"])
    ws.append(["收入", 8000, "2024-05-05", "工资", "5月工资"])
    buf = _io.BytesIO()
    wb.save(buf)

    from src.services.import_data import parse_excel_bytes
    data = parse_excel_bytes(payload=buf.getvalue())
    assert data.source_format == "generic"
    assert len(data.rows) == 2
    txs, errors, _ = apply_mapping(rows=data.rows, mapping=data.suggested_mapping)
    assert errors == [], errors
    assert len(txs) == 2
    assert txs[0].tx_type == "expense"
    assert txs[0].amount == Decimal("35.5")
    assert txs[1].tx_type == "income"
    assert txs[1].amount == Decimal("8000")


def test_currency_symbol_stripped():
    # 千分位 1,234 必须 quote 才能合法 CSV
    csv = '类型,金额,时间,分类\n支出,"¥1,234.50",2024-05-01,餐饮\n'
    data = parse_csv_text(raw_text=csv)
    txs, errors, _ = apply_mapping(rows=data.rows, mapping=data.suggested_mapping)
    assert errors == [], errors
    assert txs[0].amount == Decimal("1234.50")


# ──────────────────── e2e: upload / preview / execute ────────────────────


def _beecount_csv() -> str:
    return (
        "Type,Category,Subcategory,Amount,Account,From Account,To Account,Note,Time,Tags,Attachments\n"
        "Expense,Food,Lunch,35.00,招行,,,星巴克,2024-05-01 12:30:00,,\n"
        "Expense,Food,Coffee,28.00,微信,,,瑞幸,2024-05-02 09:15:00,,\n"
        "Income,Salary,,8000.00,招行,,,5月工资,2024-05-05 18:00:00,,\n"
    )


def test_upload_and_preview_happy_path():
    client = _make_client()
    try:
        token = _login(client, "imp1@test.com")
        ledger_id = _make_ledger(client, token)

        files = {"file": ("test.csv", _beecount_csv().encode("utf-8"), "text/csv")}
        r = client.post(
            "/api/v1/import/upload",
            files=files,
            data={"target_ledger_id": ledger_id},
            headers={"Authorization": f"Bearer {token}"},
        )
        assert r.status_code == 200, r.text
        body = r.json()
        assert body["source_format"] == "beecount"
        assert body["stats"]["total_rows"] == 3
        assert body["stats"]["by_type"]["expense_count"] == 2
        assert body["stats"]["by_type"]["income_count"] == 1
        assert body["import_token"]
        assert len(body["sample_rows"]) == 3
    finally:
        app.dependency_overrides.clear()


def test_upload_with_tz_offset_localizes_happened_at():
    """issue #314: upload 带 tz_offset_minutes 时,CSV 本地时间应换算成正确 UTC,
    而非直接当 UTC(否则返回的 sample_transactions / 之后 execute 全偏 +8h)。"""
    client = _make_client()
    try:
        token = _login(client, "imptz@test.com")
        ledger_id = _make_ledger(client, token)
        csv = "类型,分类,金额,账户,时间\n支出,彩票,819.19,工行,2026-05-23 21:28:52\n"
        files = {"file": ("t.csv", csv.encode("utf-8"), "text/csv")}
        r = client.post(
            "/api/v1/import/upload",
            files=files,
            data={"target_ledger_id": ledger_id, "tz_offset_minutes": "480"},
            headers={"Authorization": f"Bearer {token}"},
        )
        assert r.status_code == 200, r.text
        ts = r.json()["sample_transactions"][0]["happened_at"]
        # 21:28:52 北京(UTC+8)== 13:28:52 UTC;修复前会是 "2026-05-23T21:28:52+00:00"
        assert datetime.fromisoformat(ts) == datetime(
            2026, 5, 23, 13, 28, 52, tzinfo=timezone.utc
        )
    finally:
        app.dependency_overrides.clear()


def test_preview_recompute_when_target_ledger_changes():
    client = _make_client()
    try:
        token = _login(client, "imp2@test.com")
        ledger_a = _make_ledger(client, token)

        files = {"file": ("test.csv", _beecount_csv().encode("utf-8"), "text/csv")}
        r = client.post(
            "/api/v1/import/upload",
            files=files,
            data={"target_ledger_id": ledger_a},
            headers={"Authorization": f"Bearer {token}"},
        )
        token_id = r.json()["import_token"]
        # 默认 target → ledger_a,无现有数据,所有 accounts 都是新建
        assert len(r.json()["stats"]["accounts"]["new_names"]) >= 1

        # 在 ledger_a 上手动建一个 account "招行" → 再 preview,应该统计为 matched
        client.post(
            f"/api/v1/write/ledgers/{ledger_a}/accounts",
            json={"name": "招行", "currency": "CNY", "base_change_id": 0},
            headers={"Authorization": f"Bearer {token}", "X-Device-ID": "d-web"},
        )
        r2 = client.post(
            f"/api/v1/import/{token_id}/preview",
            json={"target_ledger_id": ledger_a},
            headers={"Authorization": f"Bearer {token}"},
        )
        assert r2.status_code == 200, r2.text
        accounts = r2.json()["stats"]["accounts"]
        assert "招行" in accounts["matched_names"]
        assert "招行" not in accounts["new_names"]
    finally:
        app.dependency_overrides.clear()


def test_upload_too_large_returns_413():
    client = _make_client()
    try:
        token = _login(client, "imp3@test.com")
        big = b"x" * (11 * 1024 * 1024)
        files = {"file": ("big.csv", big, "text/csv")}
        r = client.post(
            "/api/v1/import/upload",
            files=files,
            headers={"Authorization": f"Bearer {token}"},
        )
        assert r.status_code == 413, r.text
    finally:
        app.dependency_overrides.clear()


def test_upload_no_rows_returns_400():
    client = _make_client()
    try:
        token = _login(client, "imp4@test.com")
        files = {"file": ("empty.csv", b"header_only\n", "text/csv")}
        r = client.post(
            "/api/v1/import/upload",
            files=files,
            headers={"Authorization": f"Bearer {token}"},
        )
        assert r.status_code == 400, r.text
    finally:
        app.dependency_overrides.clear()


def test_token_expired_returns_410():
    client = _make_client()
    try:
        token = _login(client, "imp5@test.com")
        r = client.post(
            "/api/v1/import/imp_does_not_exist/preview",
            json={},
            headers={"Authorization": f"Bearer {token}"},
        )
        assert r.status_code == 410, r.text
    finally:
        app.dependency_overrides.clear()


def test_second_upload_evicts_first():
    """同 user 二次上传 — 第一个 token 应失效。"""
    client = _make_client()
    try:
        token = _login(client, "imp6@test.com")
        ledger_id = _make_ledger(client, token)

        # 第一次
        r = client.post(
            "/api/v1/import/upload",
            files={"file": ("a.csv", _beecount_csv().encode("utf-8"), "text/csv")},
            data={"target_ledger_id": ledger_id},
            headers={"Authorization": f"Bearer {token}"},
        )
        first_token = r.json()["import_token"]

        # 第二次
        r2 = client.post(
            "/api/v1/import/upload",
            files={"file": ("b.csv", _beecount_csv().encode("utf-8"), "text/csv")},
            data={"target_ledger_id": ledger_id},
            headers={"Authorization": f"Bearer {token}"},
        )
        second_token = r2.json()["import_token"]
        assert first_token != second_token

        # 第一个应该 expired
        r3 = client.post(
            f"/api/v1/import/{first_token}/preview",
            json={},
            headers={"Authorization": f"Bearer {token}"},
        )
        assert r3.status_code == 410
    finally:
        app.dependency_overrides.clear()


def test_execute_creates_transactions_and_atomic_rollback_on_error(monkeypatch):
    """integration: execute 走通 + mock 中间抛错验证整体回滚。"""
    client = _make_client()
    try:
        token = _login(client, "imp7@test.com")
        ledger_id = _make_ledger(client, token)

        # upload
        r = client.post(
            "/api/v1/import/upload",
            files={"file": ("ok.csv", _beecount_csv().encode("utf-8"), "text/csv")},
            data={"target_ledger_id": ledger_id},
            headers={"Authorization": f"Bearer {token}"},
        )
        import_token = r.json()["import_token"]

        # execute happy path (SSE)
        with client.stream(
            "POST",
            f"/api/v1/import/{import_token}/execute",
            headers={"Authorization": f"Bearer {token}"},
        ) as resp:
            assert resp.status_code == 200, resp.read()
            events = list(_iter_sse(resp))

        complete = next((e for e in events if e["event"] == "complete"), None)
        assert complete is not None, events
        assert complete["data"]["created_tx_count"] == 3
        assert complete["data"]["skipped_count"] == 0

        # 验证写入
        db = next(app.dependency_overrides[get_db]())
        try:
            txs = db.scalars(select(ReadTxProjection)).all()
            assert len(txs) == 3, [t.note for t in txs]
        finally:
            db.close()
    finally:
        app.dependency_overrides.clear()


def test_execute_rollback_when_mutator_raises(monkeypatch):
    """mock create_transaction 在第 2 笔抛错 → 整批 rollback,ledger 仍空。"""
    from src.routers.import_data import endpoints as ep

    call_count = {"n": 0}
    real_create_transaction = ep.create_transaction

    def boom(snapshot, payload):
        call_count["n"] += 1
        if call_count["n"] == 2:
            raise ValueError("boom on 2nd row")
        return real_create_transaction(snapshot, payload)

    monkeypatch.setattr(ep, "create_transaction", boom)

    client = _make_client()
    try:
        token = _login(client, "imp8@test.com")
        ledger_id = _make_ledger(client, token)

        r = client.post(
            "/api/v1/import/upload",
            files={"file": ("ok.csv", _beecount_csv().encode("utf-8"), "text/csv")},
            data={"target_ledger_id": ledger_id},
            headers={"Authorization": f"Bearer {token}"},
        )
        import_token = r.json()["import_token"]

        with client.stream(
            "POST",
            f"/api/v1/import/{import_token}/execute",
            headers={"Authorization": f"Bearer {token}"},
        ) as resp:
            assert resp.status_code == 200, resp.read()
            events = list(_iter_sse(resp))

        err = next((e for e in events if e["event"] == "error"), None)
        assert err is not None, events
        assert err["data"]["code"] == "WRITE_TX_FAILED"

        # Ledger 应该完全没数据(整体回滚)
        db = next(app.dependency_overrides[get_db]())
        try:
            txs = db.scalars(select(ReadTxProjection)).all()
            assert txs == [], [t.note for t in txs]
        finally:
            db.close()
    finally:
        app.dependency_overrides.clear()


def test_cancel_token():
    client = _make_client()
    try:
        token = _login(client, "imp9@test.com")
        ledger_id = _make_ledger(client, token)
        r = client.post(
            "/api/v1/import/upload",
            files={"file": ("a.csv", _beecount_csv().encode("utf-8"), "text/csv")},
            data={"target_ledger_id": ledger_id},
            headers={"Authorization": f"Bearer {token}"},
        )
        import_token = r.json()["import_token"]

        rd = client.delete(
            f"/api/v1/import/{import_token}",
            headers={"Authorization": f"Bearer {token}"},
        )
        assert rd.status_code == 200
        assert rd.json()["cancelled"] is True

        # token 已不存在
        r2 = client.post(
            f"/api/v1/import/{import_token}/preview",
            json={},
            headers={"Authorization": f"Bearer {token}"},
        )
        assert r2.status_code == 410
    finally:
        app.dependency_overrides.clear()


# ──────────────────── helper: SSE parser ────────────────────


def _iter_sse(resp):
    """简单解析 text/event-stream chunks → [{event, data}, ...]"""
    buf = ""
    for chunk in resp.iter_text():
        buf += chunk
    for block in buf.split("\n\n"):
        block = block.strip()
        if not block:
            continue
        event = ""
        data = ""
        for line in block.split("\n"):
            if line.startswith("event:"):
                event = line[len("event:"):].strip()
            elif line.startswith("data:"):
                data += line[len("data:"):].strip()
        if not event:
            continue
        try:
            parsed = json.loads(data) if data else {}
        except json.JSONDecodeError:
            parsed = {"raw": data}
        yield {"event": event, "data": parsed}
