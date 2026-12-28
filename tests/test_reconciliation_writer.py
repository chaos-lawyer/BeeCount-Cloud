"""Atomic, ledger-scoped transaction writes from statement review."""

import json

import pytest
from fastapi import HTTPException
from sqlalchemy import create_engine, select
from sqlalchemy.orm import Session

from src.concurrency import lock_ledger_for_materialize
from src.database import Base
from src.models import (
    Ledger,
    ReadTxProjection,
    SyncChange,
    User,
    UserAccountProjection,
    UserCategoryProjection,
)
from src.routers.write.reconciliation import apply_transaction
from src.services.settlements import SettlementConflict

EXPENSE = {
    "tx_type": "expense", "amount": 12.50, "currency_code": "CNY",
    "happened_at": "2026-12-07T07:00:00+08:00", "account_id": "card",
    "category_id": "food", "note": "Lunch",
}


@pytest.fixture
def writer():
    engine = create_engine("sqlite://")
    Base.metadata.create_all(engine)
    with Session(engine) as db:
        user = User(id="u1", email="user@example.test", password_hash="unused")
        ledger = Ledger(id="l1", external_id="ledger", user_id="u1", currency="CNY")
        db.add_all([
            user, ledger,
            UserAccountProjection(user_id="u1", sync_id="card", name="Card", currency="CNY"),
            UserAccountProjection(user_id="u1", sync_id="bank", name="Bank", currency="CNY"),
            UserAccountProjection(user_id="u1", sync_id="usd", name="USD", currency="USD"),
            UserAccountProjection(user_id="u2", sync_id="other", name="Other", currency="CNY"),
            UserCategoryProjection(user_id="u1", sync_id="food", name="Food", kind="expense"),
            UserCategoryProjection(user_id="u1", sync_id="salary", name="Salary", kind="income"),
        ])
        db.commit()

        def write(fields, tx_id=None, revision=None, actor=user):
            lock_ledger_for_materialize(db, ledger.id)
            return apply_transaction(db, ledger, actor, "review", tx_id, revision, fields)

        yield db, write
    engine.dispose()


def test_review_stages_sync_and_projection_with_caller_rollback(writer):
    db, write = writer
    tx_id, revision = write(EXPENSE)
    row = db.get(ReadTxProjection, ("l1", tx_id))
    assert (row.account_name, row.category_name, row.amount) == ("Card", "Food", 12.5)
    assert row.source_change_id == revision
    event = db.get(SyncChange, revision)
    assert (event.entity_sync_id, event.updated_by_user_id, event.updated_by_device_id) == (tx_id, "u1", "review")
    assert event.payload_json["happenedAt"] == "2026-12-06T23:00:00+00:00"
    db.rollback()
    assert db.get(ReadTxProjection, ("l1", tx_id)) is None
    assert db.get(SyncChange, revision) is None


def test_review_corrects_selected_fields_and_checks_current_revision(writer):
    db, write = writer
    tx_id, revision = write(EXPENSE)
    source = db.get(ReadTxProjection, ("l1", tx_id))
    source.exclude_from_stats = True
    source.tags_csv = "travel"
    source.tag_sync_ids_json = '["tag1"]'
    source.attachments_json = '[{"cloudFileId":"image1"}]'
    source.financial_details = {"discount_minor": 200}
    source.native_amount = source.amount
    db.commit()

    _, updated = write({"amount": 9.4, "account_id": "bank"}, tx_id, revision)
    db.refresh(source)
    assert (source.amount, source.native_amount, source.account_name) == (9.4, 9.4, "Bank")
    assert source.note == "Lunch" and source.category_name == "Food"
    assert source.financial_details["discount_minor"] == 200
    assert source.tags_csv == "travel" and source.exclude_from_stats
    assert json.loads(source.attachments_json) == [{"cloudFileId": "image1"}]
    assert db.get(SyncChange, updated).payload_json["tagIds"] == ["tag1"]

    with pytest.raises(HTTPException) as stale:
        write({"note": "wrong"}, tx_id, revision)
    assert stale.value.status_code == 409
    with pytest.raises(HTTPException) as missing:
        write({"amount": 1}, tx_id)
    assert missing.value.status_code == 422
    _, final = write({"note": None}, tx_id, updated)
    assert db.get(SyncChange, final).payload_json["note"] is None
    db.rollback()
    assert source.amount == 12.5 and source.source_change_id == revision


def test_review_rejects_bad_references_and_protected_fields(writer):
    db, write = writer
    invalid: tuple[dict, ...] = (
        {"amount": 0}, {"amount": 0.007}, {"amount": float("nan")},
        {"currency_code": "USD"}, {"account_id": "usd"}, {"account_id": "other"},
        {"category_id": "salary"}, {"category_id": "missing"},
        {"attachments": []}, {"__actor_user_id": "u2"},
        {"tx_type": "transfer", "account_id": None, "from_account_id": "card", "to_account_id": "card"},
    )
    for patch in invalid:
        with pytest.raises(HTTPException) as error:
            write({**EXPENSE, **patch})
        assert error.value.status_code == 422
    with pytest.raises(HTTPException) as forbidden:
        write(EXPENSE, actor=User(id="u2", is_enabled=True, is_admin=True))
    assert forbidden.value.status_code == 403
    assert db.scalar(select(SyncChange)) is None


def test_review_can_only_annotate_transfers_and_linked_refunds(writer):
    db, write = writer
    expense = write(EXPENSE)
    transfer = write({
        "tx_type": "transfer", "amount": 30, "happened_at": EXPENSE["happened_at"],
        "from_account_id": "bank", "to_account_id": "card",
    })
    refund = write({
        "tx_type": "income", "amount": 3, "happened_at": EXPENSE["happened_at"],
        "account_id": "card",
        "financial_details": {"settlement_kind": "refund", "original_transaction_id": expense[0]},
    })
    for item in (expense, transfer, refund):
        with pytest.raises(HTTPException) as error:
            write({"amount": 5}, *item)
        assert error.value.status_code == 409
        write({"note": "verified"}, *item)
    db.commit()
    receipt = db.get(ReadTxProjection, ("l1", refund[0]))
    assert receipt.note == "verified" and receipt.settlement_origin_id == expense[0]
    assert receipt.exclude_from_stats and receipt.exclude_from_budget
    repayment = db.get(ReadTxProjection, ("l1", transfer[0]))
    assert repayment.note == "verified" and repayment.amount == 30
    assert (repayment.from_account_sync_id, repayment.to_account_sync_id) == ("bank", "card")


def test_invalid_refund_rolls_back_whole_decision(writer):
    db, write = writer
    write(EXPENSE)
    with pytest.raises(SettlementConflict):
        write({
            "tx_type": "income", "amount": 3, "happened_at": EXPENSE["happened_at"],
            "account_id": "card",
            "financial_details": {"settlement_kind": "refund", "original_transaction_id": "missing"},
        })
    db.rollback()
    assert db.scalar(select(SyncChange)) is None
    assert db.scalar(select(ReadTxProjection)) is None
