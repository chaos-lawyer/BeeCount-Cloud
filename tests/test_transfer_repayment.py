"""A transfer's purpose must survive every server representation, including explicit False."""

import json
import sqlite3
from datetime import datetime, timezone

import pytest
from sqlalchemy import select
from test_account_hidden_sync import _push
from test_web_local_changes import AT, _online, _page
from test_web_local_changes import api as api

from src.models import Ledger, ReadTxProjection
from src.projection import rebuild_from_snapshot
from src.services.backup.db_snapshot import vacuum_into
from src.services.financial_details import financial_details_for

PATH = "/api/v1/write/ledgers/main/transactions"
CARD = {"syncId": "card", "name": "Card", "type": "credit_card", "currency": "CNY"}
TRANSFER = {
    "base_change_id": 0,
    "tx_type": "transfer",
    "amount": 35,
    "happened_at": AT,
    "from_account_id": "bank",
    "to_account_id": "card",
    "from_account_name": "bank",
    "to_account_name": "Stored Card",
}


def _snapshot(api, name="main"):
    client, phone, _, _ = api
    r = client.get("/api/v1/sync/full", headers=phone, params={"ledger_id": name})
    assert r.status_code == 200, r.text
    return json.loads(r.json()["snapshot"]["payload"]["content"])


def _changes(api):
    client, phone, _, _ = api
    r = client.get("/api/v1/sync/pull?since=0", headers=phone)
    assert r.status_code == 200, r.text
    return [c for c in r.json()["changes"] if c["entity_type"] == "transaction"]


def _balances(api):
    client, _, web, _ = api
    r = client.get("/api/v1/read/workspace/accounts", headers=web)
    assert r.status_code == 200, r.text
    return {a["name"]: a["balance"] for a in r.json()}


@pytest.mark.parametrize("marker", [True, False])
def test_web_transfer_read_replicas_incremental_full_and_backup(api, tmp_path, marker):
    client, phone, web, sessions = api
    assert "transfer_repayment_v1" in client.get("/api/v1/version").json()["capabilities"]
    _push(client, phone, None, "account", "card", CARD)
    r = client.post(
        PATH, headers=web, json={**TRANSFER, "financial_details": {"is_repayment": marker}}
    )
    assert r.status_code == 200, r.text
    sid = r.json()["entity_id"]
    r = client.patch(f"{PATH}/{sid}", headers=web, json={"base_change_id": 0, "note": "Edited"})
    assert r.status_code == 200, r.text
    (row,) = client.get("/api/v1/read/ledgers/main/transactions", headers=web).json()
    assert row["tx_type"] == "transfer" and row["to_account_type"] == "credit_card"
    assert row["to_account_name"] == "Stored Card"
    assert row["financial_details"]["is_repayment"] is marker
    assert _online(api)[sid]["financial_details"]["is_repayment"] is marker
    assert _page(api)["items"][0]["to_account_type"] == "credit_card"
    assert _page(api)["items"][0]["financial_details"]["is_repayment"] is marker
    assert _balances(api) == {"bank": -35, "Card": 35}
    changes = _changes(api)
    assert len(changes) == 2
    for change in changes:
        assert change["payload"]["financialDetails"]["is_repayment"] is marker
        assert "to_account_type" not in change["payload"]
    snapshot = _snapshot(api)
    assert snapshot["items"][0]["financialDetails"]["is_repayment"] is marker
    with sessions() as db:
        path = tmp_path / "test-backup.sqlite"
        vacuum_into(db, path)
        with sqlite3.connect(path) as copy:
            (details,) = copy.execute("SELECT financial_details FROM read_tx_projection").fetchone()
            assert json.loads(details)["is_repayment"] is marker
        ledger = db.scalar(select(Ledger).where(Ledger.external_id == "main"))
        rebuild_from_snapshot(
            db, ledger_id=ledger.id, user_id=ledger.user_id, snapshot=snapshot, source_change_id=99
        )
        db.flush()
        saved = db.get(ReadTxProjection, (ledger.id, sid), populate_existing=True)
        assert saved.financial_details["is_repayment"] is marker


def _mobile(api, detail):
    client, phone, _, _ = api
    return _push(
        client,
        phone,
        "main",
        "transaction",
        "same",
        {
            "syncId": "same",
            "type": "transfer",
            "happenedAt": AT,
            "amount": 20,
            "fromAccountId": "bank",
            "toAccountId": "card",
            "financialDetails": detail,
        },
    )


def test_mobile_transfer_partial_merge_distinct_books_and_clear(api):
    client, phone, web, _ = api
    _push(client, phone, None, "account", "card", CARD)
    assert _mobile(api, {"is_repayment": False, "fee_minor": 125})["accepted"] == 1
    assert _balances(api) == {"bank": -21.25, "Card": 20}
    _push(
        client,
        phone,
        "work",
        "transaction",
        "same",
        {
            "syncId": "same",
            "type": "transfer",
            "happenedAt": AT,
            "amount": 15,
            "fromAccountId": "bank",
            "toAccountId": "card",
            "financialDetails": {"is_repayment": True},
        },
    )
    r = client.post(
        "/api/v1/sync/push",
        headers=phone,
        json={
            "device_id": "d1",
            "changes": [
                {
                    "ledger_id": "main",
                    "entity_type": "transaction",
                    "entity_sync_id": "same",
                    "action": "upsert",
                    "updated_at": datetime.now(timezone.utc).isoformat(),
                    "changed_fields": ["note"],
                    "payload": {
                        "note": "Note only",
                        "financialDetails": {"is_repayment": True},
                    },
                }
            ],
        },
    )
    assert r.status_code == 200 and r.json()["accepted"] == 1, r.text
    assert _changes(api)[-1]["payload"]["financialDetails"]["is_repayment"] is False
    assert _snapshot(api)["items"][0]["financialDetails"]["is_repayment"] is False
    assert _snapshot(api, "work")["items"][0]["financialDetails"]["is_repayment"] is True
    assert _online(api)["same"]["note"] == "Note only"
    assert _online(api)["same"]["financial_details"]["fee_minor"] == 125
    for marker in (True, False, None):
        r = client.patch(
            f"{PATH}/same",
            headers=web,
            json={
                "base_change_id": 0,
                "financial_details": {"is_repayment": marker},
            },
        )
        assert r.status_code == 200, r.text
        assert (_changes(api)[-1]["payload"]["financialDetails"] or {}).get(
            "is_repayment"
        ) is marker
        assert (_online(api)["same"]["financial_details"] or {}).get("is_repayment") is marker
    assert _online(api)["same"]["financial_details"] is None
    assert _online(api)["same"]["to_account_type"] == "credit_card"


@pytest.mark.parametrize("invalid", [1, 0, "false", "true"])
def test_repayment_rejects_coercion_in_mobile_and_web(api, invalid):
    client, _, web, _ = api
    details = {"is_repayment": invalid}
    assert (
        client.post(PATH, headers=web, json={**TRANSFER, "financial_details": details}).status_code
        == 422
    )
    assert _mobile(api, details)["rejected"] == 1
    assert _online(api) == {}


@pytest.mark.parametrize("marker", [False, True])
def test_only_non_debt_transfers_have_a_repayment_flag(api, marker):
    client, _, web, _ = api
    details = {"is_repayment": marker}
    for kind in ("expense", "income"):
        with pytest.raises(ValueError, match="requires a transfer"):
            financial_details_for(kind, details, 20)
        response = client.post(
            PATH,
            headers=web,
            json={
                "base_change_id": 0,
                "amount": 20,
                "tx_type": kind,
                "happened_at": AT,
                "financial_details": details,
            },
        )
        assert response.status_code in (400, 422), response.text
    for kind in ("borrow", "lend", "repay", "collect"):
        with pytest.raises(ValueError, match="debt transactions"):
            financial_details_for("transfer", {**details, "debt_kind": kind}, 20)
    assert _mobile(api, {**details, "debt_kind": "repay"})["rejected"] == 1
    assert _online(api) == {}
