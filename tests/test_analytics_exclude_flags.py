"""收支分析端点 /read/workspace/analytics 按 exclude_from_stats 过滤(D1):

- exclude_from_stats=True 的交易不计入 income/expense 汇总(summary + series + 分类排行)
- 该标记只改"统计算不算它",不改"钱的位置";余额/净值口径在另一个端点
  (net-worth-history),本测试只锁收支汇总。

push 用 app token(SCOPE_APP_WRITE),读用 web token(SCOPE_WEB_READ),
与 test_net_worth_history.py 同套 fixture。
"""
from __future__ import annotations

from datetime import datetime, timezone

from fastapi.testclient import TestClient
from sqlalchemy import create_engine
from sqlalchemy.orm import sessionmaker
from sqlalchemy.pool import StaticPool

from src.database import Base, get_db
from src.main import app


def _make_client():
    engine = create_engine(
        "sqlite://",
        connect_args={"check_same_thread": False},
        poolclass=StaticPool,
    )
    Base.metadata.create_all(bind=engine)
    TS = sessionmaker(bind=engine, autocommit=False, autoflush=False)

    def override():
        db = TS()
        try:
            yield db
        finally:
            db.close()

    app.dependency_overrides[get_db] = override
    return TestClient(app), TS


def _iso(dt=None):
    return (dt or datetime.now(timezone.utc)).isoformat()


def _register_and_token(
    client: TestClient, email: str, *, device_id: str, client_type: str
) -> str:
    client.post(
        "/api/v1/auth/register",
        json={
            "email": email,
            "password": "Pa$$word1!",
            "device_id": device_id,
            "client_type": client_type,
            "device_name": f"pytest-{client_type}",
            "platform": "test",
        },
    )
    r = client.post(
        "/api/v1/auth/login",
        json={
            "email": email,
            "password": "Pa$$word1!",
            "device_id": device_id,
            "client_type": client_type,
            "device_name": f"pytest-{client_type}",
            "platform": "test",
        },
    )
    return r.json()["access_token"]


def _two_tokens(client, email):
    app_token = _register_and_token(client, email, device_id="d-app", client_type="app")
    web_token = _register_and_token(client, email, device_id="d-web", client_type="web")
    return app_token, web_token


def _push(client, hdr, ledger_id, entity_type, sync_id, payload, *, action="upsert"):
    body = {
        "ledger_id": ledger_id,
        "entity_type": entity_type,
        "entity_sync_id": sync_id,
        "action": action,
        "updated_at": _iso(),
        "payload": payload,
    }
    r = client.post(
        "/api/v1/sync/push",
        headers=hdr,
        json={"device_id": "d-app", "changes": [body]},
    )
    assert r.status_code == 200, r.text
    return r.json()


def test_analytics_excludes_exclude_from_stats_transactions():
    """同账本两笔同周期支出:普通 100、exclude_from_stats=True 的 500;
    再加一笔 exclude_from_stats=True 的收入 300。
    expense_total 应只反映 100(非 600),income_total 应为 0。"""
    client, _ = _make_client()
    try:
        app_token, web_token = _two_tokens(client, "excl-an@t.com")
        hdr_app = {"Authorization": f"Bearer {app_token}"}
        hdr_web = {"Authorization": f"Bearer {web_token}"}

        _push(client, hdr_app, "lg1", "ledger", "lg1",
              {"syncId": "lg1", "ledgerName": "个人账本", "currency": "CNY"})

        # 普通支出 100 —— 应计入
        _push(client, hdr_app, "lg1", "transaction", "tx-normal",
              {"syncId": "tx-normal", "type": "expense", "amount": 100,
               "categoryName": "餐饮",
               "happenedAt": "2026-06-15T00:00:00+00:00"})
        # exclude_from_stats 支出 500 —— 不应计入
        _push(client, hdr_app, "lg1", "transaction", "tx-excluded",
              {"syncId": "tx-excluded", "type": "expense", "amount": 500,
               "categoryName": "餐饮",
               "excludeFromStats": True,
               "happenedAt": "2026-06-16T00:00:00+00:00"})
        # exclude_from_stats 收入 300 —— 不应计入
        _push(client, hdr_app, "lg1", "transaction", "tx-inc-excluded",
              {"syncId": "tx-inc-excluded", "type": "income", "amount": 300,
               "categoryName": "工资",
               "excludeFromStats": True,
               "happenedAt": "2026-06-17T00:00:00+00:00"})

        r = client.get(
            "/api/v1/read/workspace/analytics",
            headers=hdr_web,
            params={"scope": "all", "metric": "expense"},
        )
        assert r.status_code == 200, r.text
        body = r.json()
        summary = body["summary"]

        # 支出只算普通的 100,不含被标记的 500
        assert summary["expense_total"] == 100.0
        # 收入被标记笔排除,应为 0
        assert summary["income_total"] == 0.0
        # balance = income - expense = -100
        assert summary["balance"] == -100.0

        # 分类排行同样只反映普通支出
        ranks = {row["category_name"]: row["total"] for row in body["category_ranks"]}
        assert ranks.get("餐饮") == 100.0
    finally:
        app.dependency_overrides.clear()


def test_calendar_counts_real_rows_and_reconciles_fees_refunds_and_csv():
    import csv
    import io

    client, _ = _make_client()
    try:
        mobile, web = _two_tokens(client, "calendar-p0@test.com")
        app_headers = {"Authorization": f"Bearer {mobile}"}
        headers = {"Authorization": f"Bearer {web}"}
        ledger = "calendar-p0"
        _push(client, app_headers, ledger, "ledger", ledger,
              {"syncId": ledger, "ledgerName": "回归", "currency": "CNY"})

        _push(client, app_headers, ledger, "account", "fund", {
            "syncId": "fund", "name": "支付宝余额宝", "type": "cash", "currency": "CNY",
        })

        def tx(key, day, amount, kind="expense", **attrs):
            result = _push(client, app_headers, ledger, "transaction", key, {
                "syncId": key, "type": kind, "amount": amount, "note": key,
                "happenedAt": f"2026-12-{day}T12:00:00Z", **attrs,
            })

            assert not result.get("rejected"), result

        tx("book", 25, 100, categoryName="图书", accountName="支付宝余额宝", accountId="fund")
        tx("refund", 25, 30, "income", accountId="fund", financialDetails={
            "settlement_kind": "refund", "original_transaction_id": "book",
        })
        tx("payment", 25, 100, "transfer", fromAccountId="cash", toAccountId="card",
           financialDetails={"fee_minor": 200, "fee_mode": "added"})
        tx("transfer", 26, 100, "transfer", fromAccountId="fund", toAccountId="card")
        tx("excluded", 27, 19, excludeFromStats=True)
        tx("storage", 28, 10, currencyCode="USD", nativeAmount=72,
           accountName="支付宝", accountId="cash")
        tx("unconverted", 29, 11, currencyCode="EUR")

        params = {"ledger_id": ledger, "scope": "month", "period": "2026-12", "tz_offset_minutes": 480}
        read = "/api/v1/read/workspace/"
        for calendar in [True, False]:
            result = client.get(read + "analytics", headers=headers, params={**params, "natural_month": calendar})
            assert result.status_code == 200, result.text
            data = result.json()
            days = {item["bucket"][-2:]: item for item in data["series"]}
            assert days["25"]["expense"] == 72
            assert days["25"]["income"] == 0
            assert days["28"]["balance"] == -72
            assert days["29"]["pending_conversion_count"] == 1
            assert data["summary"]["expense_total"] == 144
            assert data["summary"]["recorded_count"] == 7
            assert data["summary"]["recorded_days"] == 5
            assert data["summary"]["distinct_days"] < data["summary"]["recorded_days"]
            assert sum(c["total"] for c in data["category_ranks"]) == 144
            if calendar:
                assert days["25"]["tx_count"] == 3
                for day in ("26", "27"):
                    assert days[day]["tx_count"] == 1
                    assert days[day]["expense"] == days[day]["income"] == 0

        totals = client.get(f"/api/v1/read/ledgers/{ledger}", headers=headers)
        assert totals.status_code == 200, totals.text
        assert totals.json()["expense_total"] == 144
        for query, expected in [("", {"payment", "storage"}), ("storage", {"storage"})]:
            filters = {"ledger_id": ledger, "account_sync_id": "cash", "q": query,
                       "date_from": "2026-12-25T00:00:00+08:00", "date_to": "2026-12-29T00:00:00+08:00"}
            records = client.get(read + "transactions", headers=headers, params=filters).json()["items"]
            assert {r["id"] for r in records} == expected
            response = client.get(read + "transactions.csv", headers=headers,
                                  params={**filters, "include_native": True, "lang": "en"})
            rows = list(csv.DictReader(io.StringIO(response.content.decode("utf-8-sig"))))
            assert {r["Note"] for r in rows} == expected
            usd = next(r for r in rows if r["Note"] == "storage")
            assert (usd["Amount"], usd["Currency"], usd["Native Amount"], usd["Base Currency"]) == (
                "10.00", "USD", "72.00", "CNY",
            )

        for ids in (["excluded", "book"], ["book", "excluded"]):
            response = client.post(f"/api/v1/write/ledgers/{ledger}/transactions/batch/delete",
                                   headers=headers, json={"tx_ids": ids})
            assert response.status_code == 200, response.text
            assert response.json()["deleted_tx_ids"] == []
            assert response.json()["failed"][0]["message"] == "linked_receipts"
            assert client.get(read + "transactions", headers=headers, params={"ledger_id": ledger}).json()["total"] == 7
    finally:
        app.dependency_overrides.clear()


def test_split_payment_partial_refund_and_payer_share_members():
    import pytest
    from src.services.financial_details import financial_details_for, allocated_amounts

    detail = {
        "splits": [
            {"category_id": "home", "category_name": "日用品", "amount_minor": 9800},
            {"category_id": "food", "category_name": "餐饮", "amount_minor": 3000},
        ],
        "refund_category_id": "food", "payer": "甲",
        "shares": [{"name": "甲", "amount_minor": 6400}, {"name": "乙", "amount_minor": 6400}],
    }
    for kind, amount, changes in [
        ("transfer", 128, {}), ("expense", 127, {}), ("expense", 128, {"refund_category_id": "other"}),
        ("expense", 128, {"shares": detail["shares"][:1] * 2}),
    ]:
        with pytest.raises(ValueError):
            financial_details_for(kind, {**detail, **changes}, amount)
    assert allocated_amounts(detail["splits"], 80, 128, "food") == [80, 0]
    assert sum(allocated_amounts(detail["shares"], 100.01, 128)) == pytest.approx(100.01)

    client, _ = _make_client()
    try:
        mobile, web = _two_tokens(client, "allocations@test.com")
        ah = {"Authorization": f"Bearer {mobile}"}
        headers = {"Authorization": f"Bearer {web}"}
        ledger = "allocation"
        _push(client, ah, ledger, "ledger", ledger, {"syncId": ledger, "ledgerName": "分摊", "currency": "CNY"})
        _push(client, ah, ledger, "account", "bank", {"syncId": "bank", "name": "银行卡", "type": "cash", "currency": "CNY"})
        for key, kind, amount, data in [
            ("buy", "expense", 128, detail),
            ("back", "income", 10, {"settlement_kind": "refund", "original_transaction_id": "buy"}),
        ]:
            result = _push(client, ah, ledger, "transaction", key, {
                "syncId": key, "type": kind, "amount": amount, "accountId": "bank",
                "happenedAt": "2026-12-26T06:00:00Z", "financialDetails": data,
            })
            assert not result.get("rejected"), result
        response = client.get("/api/v1/read/workspace/analytics", headers=headers, params={"ledger_id": ledger, "scope": "all"})
        assert response.status_code == 200, response.text
        body = response.json()
        assert body["summary"]["expense_total"] == 118
        assert {r["category_name"]: r["total"] for r in body["category_ranks"]} == {"日用品": 98, "餐饮": 20}
        for category in ("home", "food", "other"):
            for suffix in ("", ".csv"):
                r = client.get("/api/v1/read/workspace/transactions" + suffix, headers=headers,
                               params={"ledger_id": ledger, "category_sync_id": category})
                assert r.status_code == 200, r.text
                count = len(r.text.splitlines()) - 1 if suffix else r.json()["total"]
                assert count == int(category != "other")
        for basis, expected in [("author", [118]), ("payer", [118]), ("share", [59, 59])]:
            response = client.get(f"/api/v1/ledgers/{ledger}/member-stats", headers=headers, params={"scope": "all", "basis": basis})
            assert response.status_code == 200, response.text
            assert response.json()["transaction_count"] == 1
            rows = [r for r in response.json()["items"] if r["expense_total"]]
            assert [r["expense_total"] for r in rows] == expected
            if basis != "author":
                assert {r["display_name"] for r in rows} == ({"甲"} if basis == "payer" else {"甲", "乙"})
    finally:
        app.dependency_overrides.clear()


def test_smart_views_follow_current_dates_and_csv():
    from datetime import timedelta

    client, _ = _make_client()
    try:
        mobile, web = _two_tokens(client, "smart-review@test.com")
        ah = {"Authorization": f"Bearer {mobile}"}
        headers = {"Authorization": f"Bearer {web}"}
        ledger = "smart-review"
        _push(client, ah, ledger, "ledger", ledger,
              {"syncId": ledger, "ledgerName": "复核", "currency": "CNY", "monthStartDay": 8})
        _push(client, ah, ledger, "account", "card",
              {"syncId": "card", "name": "信用卡", "type": "credit_card", "currency": "CNY"})
        now = datetime.now(timezone.utc)
        for key, day, attrs in [
            ("card", now, {"accountId": "card", "categoryName": "餐饮"}),
            ("old-card", now - timedelta(days=40), {"accountId": "card", "categoryName": "交通"}),
            ("no-category", now, {}),
            ("pending", now - timedelta(days=40), {"financialDetails": {"reimbursable": True}}),
            ("repaid", now - timedelta(days=40), {"financialDetails": {"reimbursable": True}}),
            ("closed", now - timedelta(days=40), {"financialDetails": {"reimbursable": True, "reimbursement_closed": True}}),
        ]:
            result = _push(client, ah, ledger, "transaction", key, {
                "syncId": key, "type": "expense", "amount": 8, "note": key, "happenedAt": _iso(day), **attrs,
            })
            assert not result.get("rejected"), result
        for origin, amount in [("pending", 4), ("repaid", 9)]:
            result = _push(client, ah, ledger, "transaction", "paid-" + origin, {
                "syncId": "paid-" + origin, "type": "income", "amount": amount,
                "happenedAt": _iso(now), "accountId": "card",
                "financialDetails": {"settlement_kind": "reimbursement_receipt", "original_transaction_id": origin},
            })
            assert not result.get("rejected"), result
        response = client.get("/api/v1/read/workspace/transactions", headers=headers,
                              params={"ledger_id": ledger, "tx_sync_id": "paid-repaid"})
        assert response.json()["items"][0]["settlement_excess_native"] == 1
        for review, key in [("pending", "pending"), ("unclassified", "no-category"), ("unattached_card", "card")]:
            params = {"ledger_id": ledger, "review": review, "review_offset": 480}
            read = "/api/v1/read/workspace/transactions"
            result = client.get(read, headers=headers, params=params)
            assert result.status_code == 200, result.text
            assert [i["id"] for i in result.json()["items"]] == [key]
            csv = client.get(read + ".csv", headers=headers, params=params)
            assert csv.status_code == 200, csv.text
            assert len(csv.text.splitlines()) == 2 and key in csv.text
    finally:
        app.dependency_overrides.clear()
