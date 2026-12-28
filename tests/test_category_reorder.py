"""Tests for batch category manual reordering (/write/ledgers/{ledger_id}/categories/reorder)."""
from __future__ import annotations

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
    Session = sessionmaker(bind=engine, autocommit=False, autoflush=False)

    def override_get_db():
        db = Session()
        try:
            yield db
        finally:
            db.close()

    app.dependency_overrides[get_db] = override_get_db
    return TestClient(app)


def _auth_headers(client: TestClient, email: str = "cat-order@example.com") -> dict[str, str]:
    r = client.post("/api/v1/auth/register", json={"email": email, "password": "Password123!"})
    assert r.status_code == 200, r.text
    login = client.post(
        "/api/v1/auth/login",
        json={"email": email, "password": "Password123!", "device_id": "web-1", "client_type": "web"},
    )
    assert login.status_code == 200, login.text
    return {"Authorization": f"Bearer {login.json()['access_token']}", "X-Device-ID": "web-1"}


def test_reorder_categories_updates_sort_order_and_syncs() -> None:
    client = _make_client()
    try:
        hdr = _auth_headers(client)
        assert (
            client.post(
                "/api/v1/write/ledgers",
                json={"ledger_id": "lg-cat", "ledger_name": "默认账本", "currency": "CNY"},
                headers=hdr,
            ).status_code
            == 200
        )

        # Create 3 top-level expense categories with initial sort_order 0, 1, 2
        ids: list[str] = []
        change_id = 0
        for idx, name in enumerate(["餐饮", "交通", "购物"]):
            res = client.post(
                "/api/v1/write/ledgers/lg-cat/categories",
                headers=hdr,
                json={
                    "base_change_id": change_id,
                    "name": name,
                    "kind": "expense",
                    "level": 1,
                    "sort_order": idx,
                },
            )
            assert res.status_code == 200, res.text
            ids.append(res.json()["entity_id"])
            change_id = res.json()["new_change_id"]

        # Reorder to: 购物(0), 餐饮(1), 交通(2)
        reorder = client.post(
            "/api/v1/write/ledgers/lg-cat/categories/reorder",
            headers=hdr,
            json={
                "base_change_id": change_id,
                "items": [
                    {"id": ids[2], "sort_order": 0},
                    {"id": ids[0], "sort_order": 1},
                    {"id": ids[1], "sort_order": 2},
                ],
            },
        )
        assert reorder.status_code == 200, reorder.text

        ws = client.get("/api/v1/read/workspace/categories", headers=hdr)
        assert ws.status_code == 200, ws.text
        expense_cats = [c for c in ws.json() if c["kind"] == "expense" and c["id"] in ids]
        assert [c["name"] for c in expense_cats] == ["购物", "餐饮", "交通"]
        assert [c["sort_order"] for c in expense_cats] == [0, 1, 2]
    finally:
        app.dependency_overrides.clear()
