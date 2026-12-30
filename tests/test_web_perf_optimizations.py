"""Regression tests for web loading and search performance optimizations (P0/P1/P2)."""

from __future__ import annotations

import tempfile
import uuid
from pathlib import Path

from fastapi.testclient import TestClient
from sqlalchemy import create_engine, text
from sqlalchemy.orm import sessionmaker

from src.database import Base, get_db
from src.main import app
from src.search_index import reset_fts_cache


def _make_client():
    tmp = tempfile.NamedTemporaryFile(suffix=".db", delete=False)
    tmp.close()
    db_path = Path(tmp.name)
    eng = create_engine(f"sqlite:///{db_path}", connect_args={"check_same_thread": False})
    Base.metadata.create_all(bind=eng)
    TestSession = sessionmaker(bind=eng, autocommit=False, autoflush=False)

    def _override():
        db = TestSession()
        try:
            yield db
        finally:
            db.close()

    app.dependency_overrides[get_db] = _override
    client = TestClient(app)

    def _cleanup():
        app.dependency_overrides.pop(get_db, None)
        eng.dispose()
        db_path.unlink(missing_ok=True)
        reset_fts_cache()

    return client, eng, _cleanup


def _register_and_login(client: TestClient, email: str, password: str = "Pass123456!"):
    reg = client.post("/api/v1/auth/register", json={"email": email, "password": password})
    assert reg.status_code in (200, 201), reg.text
    web = client.post(
        "/api/v1/auth/login",
        json={"email": email, "password": password, "device_name": "web", "client_type": "web"},
    )
    assert web.status_code == 200, web.text
    app_tok = client.post(
        "/api/v1/auth/login",
        json={"email": email, "password": password, "device_name": "app", "client_type": "app"},
    )
    assert app_tok.status_code == 200, app_tok.text
    app_data = app_tok.json()
    return web.json()["access_token"], app_data["access_token"], app_data["device_id"]


def _push(client: TestClient, token: str, device_id: str, ledger_id: str, entity_type: str, sync_id: str, payload: dict):
    change: dict = {
        "entity_type": entity_type,
        "entity_sync_id": sync_id,
        "action": "upsert",
        "payload": payload,
        "updated_at": "2026-07-10T00:00:00+00:00",
    }
    if ledger_id != "__user_global__":
        change["ledger_id"] = ledger_id
    res = client.post(
        "/api/v1/sync/push",
        headers={"Authorization": f"Bearer {token}"},
        json={
            "ledger_external_id": ledger_id,
            "device_id": device_id,
            "changes": [change],
        },
    )
    assert res.status_code == 200, res.text
    return res.json()


def _push_user_global(client: TestClient, token: str, device_id: str, entity_type: str, sync_id: str, payload: dict):
    return _push(client, token, device_id, "__user_global__", entity_type, sync_id, payload)


def test_overview_bff_etag_and_profile_is_admin():
    client, _eng, cleanup = _make_client()
    try:
        uid = uuid.uuid4().hex[:8]
        web_tok, app_tok, dev_id = _register_and_login(client, f"perf-ov-{uid}@example.com")
        hdr = {"Authorization": f"Bearer {web_tok}"}

        # 1. /profile/me includes is_admin boolean
        prof = client.get("/api/v1/profile/me", headers=hdr)
        assert prof.status_code == 200
        assert isinstance(prof.json().get("is_admin"), bool)

        # 2. Seed ledger + account + tag + transactions
        lid = f"lg-{uid}"
        _push(client, app_tok, dev_id, lid, "ledger", lid, {"syncId": lid, "ledgerName": "Perf Ledger", "currency": "CNY"})
        _push_user_global(
            client, app_tok, dev_id, "account", f"acc-{uid}",
            {"syncId": f"acc-{uid}", "name": "Wallet", "type": "cash", "currency": "CNY", "initialBalance": 1000},
        )
        _push_user_global(
            client, app_tok, dev_id, "tag", f"tag-{uid}",
            {"syncId": f"tag-{uid}", "name": "Travel"},
        )
        _push(
            client, app_tok, dev_id, lid, "transaction", f"tx-1-{uid}",
            {
                "syncId": f"tx-1-{uid}",
                "type": "expense",
                "amount": 120.5,
                "accountId": f"acc-{uid}",
                "accountName": "Wallet",
                "categoryName": "Food",
                "note": "Shinkansen bento box",
                "tagIds": [f"tag-{uid}"],
                "tags": ["Travel"],
                "happenedAt": "2026-06-10T10:00:00+00:00",
            },
        )

        # 3. Overview BFF returns aggregated payload + ETag
        r1 = client.get("/api/v1/read/workspace/overview", headers=hdr, params={"ledger_id": lid})
        assert r1.status_code == 200, r1.text
        etag1 = r1.headers.get("etag")
        assert etag1
        body1 = r1.json()
        assert body1["ledger_counts"]["tx_count"] == 1
        assert body1["ledger_counts"]["distinct_days"] == 1
        assert len(body1["accounts"]) == 1
        assert body1["accounts"][0]["balance"] == 879.5
        assert len(body1["tags"]) == 1
        assert body1["tags"][0]["tx_count"] == 1
        assert body1["tags"][0]["expense_total"] == 120.5

        # 4. Conditional request returns 304 Not Modified
        r2 = client.get(
            "/api/v1/read/workspace/overview",
            headers={**hdr, "If-None-Match": etag1},
            params={"ledger_id": lid},
        )
        assert r2.status_code == 304

        # 5. Writing a new tx automatically invalidates ETag & cache
        _push(
            client, app_tok, dev_id, lid, "transaction", f"tx-2-{uid}",
            {
                "syncId": f"tx-2-{uid}",
                "type": "income",
                "amount": 500,
                "accountId": f"acc-{uid}",
                "accountName": "Wallet",
                "categoryName": "Bonus",
                "note": "Quarterly bonus",
                "happenedAt": "2026-07-05T08:00:00+00:00",
            },
        )
        r3 = client.get(
            "/api/v1/read/workspace/overview",
            headers={**hdr, "If-None-Match": etag1},
            params={"ledger_id": lid},
        )
        assert r3.status_code == 200
        assert r3.headers.get("etag") != etag1
        assert r3.json()["ledger_counts"]["tx_count"] == 2
        assert r3.json()["ledger_counts"]["distinct_days"] == 2

        # 6. Net worth history SQL monthly aggregation matches exact balances
        nw = client.get("/api/v1/read/workspace/net-worth-history", headers=hdr, params={"ledger_id": lid})
        assert nw.status_code == 200, nw.text
        by_month = {item["bucket"]: item["net_worth"] for item in nw.json()["series"]}
        assert by_month["2026-06"] == 879.5
        assert by_month["2026-07"] == 1379.5
    finally:
        cleanup()


def test_cursor_pagination_tag_index_and_fts_search():
    client, eng, cleanup = _make_client()
    try:
        uid = uuid.uuid4().hex[:8]
        web_tok, app_tok, dev_id = _register_and_login(client, f"perf-tx-{uid}@example.com")
        hdr = {"Authorization": f"Bearer {web_tok}"}

        lid = f"lg-cur-{uid}"
        _push(client, app_tok, dev_id, lid, "ledger", lid, {"syncId": lid, "ledgerName": "Cursor Ledger", "currency": "CNY"})
        _push_user_global(client, app_tok, dev_id, "tag", f"t1-{uid}", {"syncId": f"t1-{uid}", "name": "Coffee"})

        # Enable SQLite FTS5 trigram table on the test DB to exercise the FTS5 code path
        with eng.begin() as conn:
            conn.execute(
                text(
                    "CREATE VIRTUAL TABLE IF NOT EXISTS read_tx_fts USING fts5("
                    "ledger_id UNINDEXED, sync_id UNINDEXED, search_text, tokenize='trigram')"
                )
            )
        reset_fts_cache()

        for i in range(5):
            _push(
                client, app_tok, dev_id, lid, "transaction", f"tx-{i}-{uid}",
                {
                    "syncId": f"tx-{i}-{uid}",
                    "type": "expense",
                    "amount": 10 + i,
                    "categoryName": "Cafe",
                    "note": f"Matcha latte order #{i}" if i % 2 == 0 else f"Dinner item #{i}",
                    "tagIds": [f"t1-{uid}"] if i % 2 == 0 else [],
                    "tags": ["Coffee"] if i % 2 == 0 else [],
                    "happenedAt": f"2026-06-0{i + 1}T12:00:00+00:00",
                },
            )

        # Cursor pagination walks all 5 rows without duplicates
        seen_ids: list[str] = []
        cursor: str | None = None
        for _ in range(4):
            params: dict[str, object] = {"ledger_id": lid, "limit": 2}
            if cursor:
                params["cursor"] = cursor
            res = client.get("/api/v1/read/workspace/transactions", headers=hdr, params=params)
            assert res.status_code == 200, res.text
            data = res.json()
            assert data["total"] == 5
            seen_ids.extend(item["id"] for item in data["items"])
            cursor = data.get("next_cursor")
            if not cursor:
                break
        assert len(seen_ids) == 5
        assert len(set(seen_ids)) == 5

        # Tag filter hits read_tx_tag relation table
        tag_res = client.get(
            "/api/v1/read/workspace/transactions",
            headers=hdr,
            params={"ledger_id": lid, "tag_sync_id": f"t1-{uid}"},
        )
        assert tag_res.status_code == 200
        assert tag_res.json()["total"] == 3

        # Search >= 3 chars (FTS5 trigram path on SQLite) and < 3 chars (ILIKE fallback)
        fts_res = client.get(
            "/api/v1/read/workspace/transactions",
            headers=hdr,
            params={"ledger_id": lid, "q": "Matcha"},
        )
        assert fts_res.status_code == 200
        assert fts_res.json()["total"] == 3

        short_res = client.get(
            "/api/v1/read/workspace/transactions",
            headers=hdr,
            params={"ledger_id": lid, "q": "#4"},
        )
        assert short_res.status_code == 200
        assert short_res.json()["total"] == 1
    finally:
        cleanup()
