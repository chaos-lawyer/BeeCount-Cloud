"""POST /write/ledgers/{lid}/transactions/batch/delete + CSV export by tx_ids。

用 batch_create 先建一批 tx,然后:
1. happy path:全删 → projection 行被标 deleted,sync_change 类型 = delete
2. 部分失败:混伪造 ID → response.failed 含 not_found,真实 ID 保留
3. 跨 ledger 防越权:跨 ledger sync_id 报 not_found(因为不在 snapshot)
4. 上限校验:201 条 → 422
5. idempotency:同 key 重发 → replay 第一份响应
6. CSV by tx_ids:多选导出走 sync_id IN
"""
from __future__ import annotations

import json
from unittest.mock import patch

import pytest
from fastapi.testclient import TestClient
from sqlalchemy import create_engine, select
from sqlalchemy.orm import sessionmaker
from sqlalchemy.pool import StaticPool

from src.database import Base, get_db
from src.main import app
from src.models import ReadTxProjection, SyncChange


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


def _register_and_login(client: TestClient, email: str) -> str:
    client.post(
        "/api/v1/auth/register",
        json={
            "email": email,
            "password": "Pa$$word1!",
            "device_id": "d-web",
            "client_type": "web",
            "device_name": "pytest-web",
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
            "device_name": "pytest-web",
            "platform": "test",
        },
    )
    return r.json()["access_token"]


def _create_ledger(client: TestClient, token: str, name: str = "default") -> str:
    r = client.post(
        "/api/v1/write/ledgers",
        json={"ledger_name": name, "currency": "CNY"},
        headers={"Authorization": f"Bearer {token}", "X-Device-ID": "d-web"},
    )
    assert r.status_code == 200, r.text
    return r.json()["entity_id"]


def _seed_txs(client: TestClient, token: str, ledger_id: str, n: int) -> list[str]:
    """通过 batch create 一次造 n 笔交易,返回 sync_ids。"""
    r = client.post(
        f"/api/v1/write/ledgers/{ledger_id}/transactions/batch",
        json={
            "base_change_id": 0,
            "transactions": [
                {
                    "tx_type": "expense",
                    "amount": 10.0 + i,
                    "happened_at": "2026-05-06T12:30:00Z",
                    "note": f"item {i}",
                    "tags": [],
                }
                for i in range(n)
            ],
            "auto_ai_tag": False,
            "locale": "zh",
        },
        headers={"Authorization": f"Bearer {token}", "X-Device-ID": "d-web"},
    )
    assert r.status_code == 200, r.text
    return r.json()["created_sync_ids"]


# ──────────────────────────────────────────────────────────────────────


def test_batch_delete_happy_path():
    client = _make_client()
    try:
        token = _register_and_login(client, "bd1@test.com")
        ledger_id = _create_ledger(client, token)
        tx_ids = _seed_txs(client, token, ledger_id, n=3)

        r = client.post(
            f"/api/v1/write/ledgers/{ledger_id}/transactions/batch/delete",
            json={"tx_ids": tx_ids, "base_change_id": 0},
            headers={"Authorization": f"Bearer {token}", "X-Device-ID": "d-web"},
        )
        assert r.status_code == 200, r.text
        body = r.json()
        assert sorted(body["deleted_tx_ids"]) == sorted(tx_ids)
        assert body["failed"] == []
        assert body["new_change_id"] > 0

        # projection 行应该不在了(delete_transaction 走 _emit_entity_diffs 处理)
        db = next(app.dependency_overrides[get_db]())
        try:
            remaining = db.scalars(
                select(ReadTxProjection).where(ReadTxProjection.sync_id.in_(tx_ids))
            ).all()
            assert remaining == []
            # 验证 sync_change 里有 delete 类型记录
            del_changes = db.scalars(
                select(SyncChange).where(
                    SyncChange.entity_type == "transaction",
                    SyncChange.action == "delete",
                )
            ).all()
            assert len(del_changes) == 3
        finally:
            db.close()
    finally:
        app.dependency_overrides.clear()


def test_batch_delete_atomic_failure_with_fake_ids():
    client = _make_client()
    try:
        token = _register_and_login(client, "bd2@test.com")
        ledger_id = _create_ledger(client, token)
        real_ids = _seed_txs(client, token, ledger_id, n=2)
        fake_ids = ["tx_does_not_exist_1", "tx_does_not_exist_2"]

        r = client.post(
            f"/api/v1/write/ledgers/{ledger_id}/transactions/batch/delete",
            json={"tx_ids": real_ids + fake_ids, "base_change_id": 0},
            headers={"Authorization": f"Bearer {token}", "X-Device-ID": "d-web"},
        )
        assert r.status_code == 200, r.text
        body = r.json()
        assert body["deleted_tx_ids"] == []
        remaining = client.get("/api/v1/read/workspace/transactions", params={"ledger_id": ledger_id},
                               headers={"Authorization": f"Bearer {token}"}).json()
        assert {t["id"] for t in remaining["items"]} == set(real_ids)
        assert len(body["failed"]) == 2
        for f in body["failed"]:
            assert f["reason"] == "not_found"
            assert f["tx_id"] in fake_ids
    finally:
        app.dependency_overrides.clear()


def test_batch_delete_cross_ledger_returns_not_found():
    """从 ledger A 提交 ledger B 的 tx_id —— 不在 A 的 snapshot 里 → not_found。"""
    client = _make_client()
    try:
        token = _register_and_login(client, "bd3@test.com")
        ledger_a = _create_ledger(client, token, name="A")
        ledger_b = _create_ledger(client, token, name="B")
        ids_in_b = _seed_txs(client, token, ledger_b, n=2)

        # 用 ledger_a 的路径提交 b 的 ids
        r = client.post(
            f"/api/v1/write/ledgers/{ledger_a}/transactions/batch/delete",
            json={"tx_ids": ids_in_b, "base_change_id": 0},
            headers={"Authorization": f"Bearer {token}", "X-Device-ID": "d-web"},
        )
        assert r.status_code == 200, r.text
        body = r.json()
        assert body["deleted_tx_ids"] == []
        assert len(body["failed"]) == 2
        # ledger_b 里的 tx 应该完好
        db = next(app.dependency_overrides[get_db]())
        try:
            remaining = db.scalars(
                select(ReadTxProjection).where(ReadTxProjection.sync_id.in_(ids_in_b))
            ).all()
            assert len(remaining) == 2
        finally:
            db.close()
    finally:
        app.dependency_overrides.clear()


def test_batch_delete_max_size_limit():
    client = _make_client()
    try:
        token = _register_and_login(client, "bd4@test.com")
        ledger_id = _create_ledger(client, token)
        # 201 条伪造 id —— 在 pydantic 校验阶段就该 422
        too_many = [f"tx_{i}" for i in range(201)]
        r = client.post(
            f"/api/v1/write/ledgers/{ledger_id}/transactions/batch/delete",
            json={"tx_ids": too_many, "base_change_id": 0},
            headers={"Authorization": f"Bearer {token}", "X-Device-ID": "d-web"},
        )
        assert r.status_code == 422, r.text
    finally:
        app.dependency_overrides.clear()


def test_batch_delete_idempotency_replay():
    client = _make_client()
    try:
        token = _register_and_login(client, "bd5@test.com")
        ledger_id = _create_ledger(client, token)
        tx_ids = _seed_txs(client, token, ledger_id, n=2)
        idem_key = "test-idem-1"

        headers = {
            "Authorization": f"Bearer {token}",
            "X-Device-ID": "d-web",
            "Idempotency-Key": idem_key,
        }
        r1 = client.post(
            f"/api/v1/write/ledgers/{ledger_id}/transactions/batch/delete",
            json={"tx_ids": tx_ids, "base_change_id": 0},
            headers=headers,
        )
        assert r1.status_code == 200, r1.text
        first_change_id = r1.json()["new_change_id"]

        # 重发同 key → replay 第一份;不能再次推进 change_id
        r2 = client.post(
            f"/api/v1/write/ledgers/{ledger_id}/transactions/batch/delete",
            json={"tx_ids": tx_ids, "base_change_id": 0},
            headers=headers,
        )
        assert r2.status_code == 200, r2.text
        assert r2.json()["new_change_id"] == first_change_id
        assert sorted(r2.json()["deleted_tx_ids"]) == sorted(tx_ids)
    finally:
        app.dependency_overrides.clear()


# ──────────────────────────────────────────────────────────────────────
# CSV export by tx_ids
# ──────────────────────────────────────────────────────────────────────


def test_csv_export_by_tx_ids():
    client = _make_client()
    try:
        token = _register_and_login(client, "csv1@test.com")
        ledger_id = _create_ledger(client, token)
        all_ids = _seed_txs(client, token, ledger_id, n=5)
        # 只导出前 2 条
        selected = all_ids[:2]

        r = client.get(
            "/api/v1/read/workspace/transactions.csv",
            params=[("ledger_id", ledger_id), *[("tx_ids", t) for t in selected]],
            headers={"Authorization": f"Bearer {token}"},
        )
        assert r.status_code == 200, r.text
        body = r.text
        # 1 行表头 + 2 行数据(BOM 在第一行 yield)
        lines = [l for l in body.splitlines() if l.strip()]
        assert len(lines) == 3, body
    finally:
        app.dependency_overrides.clear()


def test_csv_export_by_empty_tx_ids_returns_only_header():
    """tx_ids 全是伪造 → 只有表头,没有数据行。"""
    client = _make_client()
    try:
        token = _register_and_login(client, "csv2@test.com")
        ledger_id = _create_ledger(client, token)
        _seed_txs(client, token, ledger_id, n=3)  # 真的有 tx,但不查它们

        r = client.get(
            "/api/v1/read/workspace/transactions.csv",
            params=[
                ("ledger_id", ledger_id),
                ("tx_ids", "tx_does_not_exist"),
            ],
            headers={"Authorization": f"Bearer {token}"},
        )
        assert r.status_code == 200, r.text
        lines = [l for l in r.text.splitlines() if l.strip()]
        assert len(lines) == 1  # 只有表头
    finally:
        app.dependency_overrides.clear()


def test_csv_export_tx_ids_ignores_other_filters():
    """传 tx_ids 时其它 filter(date_from / q)应被忽略。"""
    client = _make_client()
    try:
        token = _register_and_login(client, "csv3@test.com")
        ledger_id = _create_ledger(client, token)
        ids = _seed_txs(client, token, ledger_id, n=3)

        # 故意传一个跟 tx 不 match 的 q;按设计 tx_ids 优先 → 仍导出全 3 条
        r = client.get(
            "/api/v1/read/workspace/transactions.csv",
            params=[
                ("ledger_id", ledger_id),
                ("q", "DOES_NOT_MATCH_ANYTHING_xyz"),
                *[("tx_ids", t) for t in ids],
            ],
            headers={"Authorization": f"Bearer {token}"},
        )
        assert r.status_code == 200, r.text
        lines = [l for l in r.text.splitlines() if l.strip()]
        assert len(lines) == 4, r.text  # 表头 + 3 条
    finally:
        app.dependency_overrides.clear()


def test_selection_versions_protect_csv_and_atomic_delete():
    client = _make_client()
    try:
        token = _register_and_login(client, "selection-versions@test.com")
        ledger = _create_ledger(client, token)
        ids = _seed_txs(client, token, ledger, n=2)
        headers = {"Authorization": f"Bearer {token}", "X-Device-ID": "d-web"}
        read = "/api/v1/read/workspace/transactions"
        delete = f"/api/v1/write/ledgers/{ledger}/transactions/batch/delete"

        def revisions():
            items = client.get(read, params={"ledger_id": ledger}, headers=headers).json()["items"]
            return {row["id"]: row["revision"] for row in items}

        before = revisions()
        stale = {**before, ids[1]: before[ids[1]] - 1}
        result = client.post(delete, json={"tx_ids": ids, "expected_revisions": stale}, headers=headers)
        assert result.json()["deleted_tx_ids"] == []
        assert result.json()["failed"][0]["message"] == "revision_changed"
        assert revisions() == before
        assert client.post(delete, json={"tx_ids": ids, "expected_revisions": {}}, headers=headers).status_code == 422
        for versions, status in [(stale, 409), (before, 200)]:
            result = client.get(read + ".csv", headers=headers, params={
                "ledger_id": ledger, "tx_ids": ids, "tx_revisions": [versions[key] for key in ids],
            })
            assert result.status_code == status
        result = client.post(delete, json={"tx_ids": ids, "expected_revisions": before}, headers=headers)
        assert set(result.json()["deleted_tx_ids"]) == set(ids)
        assert not revisions()
    finally:
        app.dependency_overrides.clear()


def test_edit_batch_tags_preserves_individual_tags_and_refuses_stale_snapshots():
    client = _make_client()
    try:
        token = _register_and_login(client, "batch-edit@test.com")
        ledger = _create_ledger(client, token)
        ids = _seed_txs(client, token, ledger, n=2)
        headers = {"Authorization": f"Bearer {token}", "X-Device-ID": "d-web"}
        write = f"/api/v1/write/ledgers/{ledger}"

        def create(path, **attrs):
            result = client.post(write + "/" + path, json={"base_change_id": 0, **attrs}, headers=headers)
            assert result.status_code == 200, result.text
            return result.json()["entity_id"]

        def read():
            response = client.get("/api/v1/read/workspace/transactions", params={"ledger_id": ledger}, headers=headers)
            return {row["id"]: row for row in response.json()["items"]}

        def edit(mode, tags=(), selected=ids, code=200, **kwargs):
            rows = read()
            payload = {"mode": mode, "expected_revisions": {i: rows[i]["revision"] for i in selected},
                       "tag_ids": list(tags), **kwargs}
            result = client.post(write + "/transactions/batch/edit", json=payload, headers=headers)
            assert result.status_code == code, result.text
            return read()

        a, b, travel = [create("tags", name=name) for name in ("甲", "乙", "出差")]
        cat = create("categories", name="办公", kind="expense")
        edit("append", [a], ids[:1])
        before = edit("append", [b], ids[1:])
        stale = {i: row["revision"] for i, row in before.items()}
        stale[ids[1]] -= 1
        assert edit("replace", [travel], expected_revisions=stale, code=409) == before
        assert edit("append", ["not-a-tag"], code=400) == before
        after = edit("append", [travel])
        assert [set(after[i]["tags_list"]) for i in ids] == [{"甲", "出差"}, {"乙", "出差"}]
        after = edit("remove", [travel])
        assert [after[i]["tags_list"] for i in ids] == [["甲"], ["乙"]]
        after = edit("replace", [travel])
        assert all(row["tags_list"] == ["出差"] for row in after.values())
        after = edit("category", category_id=cat)
        assert all(row["category_id"] == cat and row["tags_list"] == ["出差"] for row in after.values())
    finally:
        app.dependency_overrides.clear()


def test_strict_batch_cursor_and_replays_preserve_original_result(monkeypatch):
    from src.config import get_settings

    client = _make_client()
    try:
        token = _register_and_login(client, "strict-selection@test.com")
        ledger = _create_ledger(client, token)
        ids = _seed_txs(client, token, ledger, n=2)
        headers = {"Authorization": f"Bearer {token}", "X-Device-ID": "d-web"}
        root = f"/api/v1/write/ledgers/{ledger}"
        tag = client.post(root + "/tags", json={"name": "已核对", "base_change_id": 0}, headers=headers)
        assert tag.status_code == 200, tag.text
        batch = root + "/transactions/batch/"
        monkeypatch.setattr(get_settings(), "strict_base_change_id", True)

        def read():
            rows = client.get("/api/v1/read/workspace/transactions", headers=headers,
                              params={"ledger_id": ledger}).json()["items"]
            return {"expected_revisions": {row["id"]: row["revision"] for row in rows},
                    "base_change_id": rows[0]["last_change_id"]}

        cursor = read()
        edit = {**cursor, "mode": "append", "tag_ids": [tag.json()["entity_id"]]}
        stale = client.post(batch + "edit", json={**edit, "base_change_id": 0}, headers=headers)
        assert stale.status_code == 409
        assert read() == cursor
        result = client.post(batch + "edit", json=edit, headers=headers)
        assert result.status_code == 200, result.text
        selected = read()
        assert selected["base_change_id"] == result.json()["new_change_id"]
        assert selected["base_change_id"] > cursor["base_change_id"]
        delete = {**selected, "tx_ids": ids}
        stale = client.post(batch + "delete", json={**delete, "base_change_id": cursor["base_change_id"]}, headers=headers)
        assert stale.status_code == 409
        assert read() == selected
        headers["Idempotency-Key"] = "strict-delete"
        done = client.post(batch + "delete", json=delete, headers=headers)
        assert done.status_code == 200 and set(done.json()["deleted_tx_ids"]) == set(ids)
        replay = client.post(batch + "delete", json=delete, headers=headers)
        assert replay.json() == done.json()
        conflict = client.post(batch + "delete", json={**delete, "tx_ids": ids[:1]}, headers=headers)
        assert conflict.status_code == 409
    finally:
        app.dependency_overrides.clear()


@pytest.mark.parametrize("operation", ["edit", "delete"])
def test_batch_rechecks_write_role_after_waiting_for_the_ledger(operation, monkeypatch):
    from sqlalchemy import update
    from src.models import LedgerMember
    from src.routers.write import _transaction_batch

    client = _make_client()
    try:
        token = _register_and_login(client, f"revoked-{operation}@test.com")
        ledger = _create_ledger(client, token)
        ids = _seed_txs(client, token, ledger, n=1)
        headers = {"Authorization": f"Bearer {token}"}
        read = "/api/v1/read/workspace/transactions"
        before = client.get(read, headers=headers).json()["items"]
        lock = _transaction_batch.lock_ledger_for_materialize

        def revoke_while_waiting(db, internal_id):
            lock(db, internal_id)
            db.execute(update(LedgerMember).where(LedgerMember.ledger_id == internal_id).values(role="viewer"))

        monkeypatch.setattr(_transaction_batch, "lock_ledger_for_materialize", revoke_while_waiting)
        payload = {"tx_ids": ids} if operation == "delete" else {"mode": "replace", "tag_ids": []}
        payload["expected_revisions"] = {ids[0]: before[0]["revision"]}
        result = client.post(f"/api/v1/write/ledgers/{ledger}/transactions/batch/{operation}",
                             json=payload, headers=headers)
        assert result.status_code == 404, result.text
        assert client.get(read, headers=headers).json()["items"] == before
    finally:
        app.dependency_overrides.clear()


@pytest.mark.parametrize("missing", [False, True])
def test_delete_idempotency_unique_collision_returns_both_lists(missing, monkeypatch):
    from src.routers.write import transactions_batch_delete as route

    client = _make_client()
    try:
        token = _register_and_login(client, "duplicate-response@test.com")
        ledger = _create_ledger(client, token)
        ids = _seed_txs(client, token, ledger, n=2)
        if missing:
            ids.append("absent")
        headers = {"Authorization": f"Bearer {token}", "Idempotency-Key": "same"}
        url = f"/api/v1/write/ledgers/{ledger}/transactions/batch/delete"
        first = client.post(url, json={"tx_ids": ids}, headers=headers)
        assert first.status_code == 200
        assert first.json()["failed"] if missing else first.json()["deleted_tx_ids"]
        # Force the commit-time collision path even though the writer lock
        # normally makes the unique record visible to the preflight read.
        prepare = route.prepare_batch_write

        def miss_replay(*args):
            candidate, replay = prepare(*args)
            assert replay is not None
            return candidate, None

        monkeypatch.setattr(route, "prepare_batch_write", miss_replay)
        again = client.post(url, json={"tx_ids": ids}, headers=headers)
        assert again.status_code == 200, again.text
        assert again.json() == first.json()
    finally:
        app.dependency_overrides.clear()
