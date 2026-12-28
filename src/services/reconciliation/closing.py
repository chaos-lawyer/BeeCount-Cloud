"""A private period review, separate from bank-line progress and synced transactions."""

from __future__ import annotations

from datetime import date, time
from typing import TYPE_CHECKING

from fastapi import HTTPException
from sqlalchemy import case, func, select
from sqlalchemy.orm import Session

from ...models import BankStatement, Ledger, ReadTxProjection, SyncChange, UserAccountProjection, utcnow
from ..financial_details import transfer_debit_column
from .matching import DAY, instant
from .plan import digest

if TYPE_CHECKING:
    from .matching import Review


def _balance(db: Session, review: Review, accounts: set[str]) -> tuple[int, list]:
    # Account balance is user-global, including other owned books. Exclude
    # joined books, deleted books and transactions after the bank's cut-off.
    owner = review.statement.user_id
    latest = (select(SyncChange.action)
              .where(SyncChange.ledger_id == Ledger.id, SyncChange.entity_type == "ledger_snapshot")
              .order_by(SyncChange.change_id.desc()).limit(1).correlate(Ledger).scalar_subquery())
    owned = select(Ledger.id).where(Ledger.user_id == owner, func.coalesce(latest, "") != "delete")
    balances = sorted((a.sync_id, round((a.initial_balance or 0) * 100)) for a in db.scalars(
        select(UserAccountProjection).where(
            UserAccountProjection.user_id == owner, UserAccountProjection.sync_id.in_(accounts)
        )
    ))
    end = instant(date.fromisoformat(review.summary["period_end"]) + DAY, time.min)
    tx = ReadTxProjection
    outgoing = (tx.tx_type == "transfer") & tx.from_account_sync_id.in_(accounts)
    incoming = (tx.tx_type == "transfer") & tx.to_account_sync_id.in_(accounts)
    regular = tx.tx_type.in_(["income", "expense"]) & tx.account_sync_id.in_(accounts)
    cents = func.round(tx.amount * 100)
    delta = (
        case((regular & (tx.tx_type == "income"), cents), (regular, -cents), else_=0)
        + case((incoming, cents), else_=0)
        - case((outgoing, func.round(transfer_debit_column(tx.amount, tx.financial_details) * 100)), else_=0)
    )
    # A new revision catches even equal-amount edits. Count detects deletions.
    n, revision, movement = db.execute(select(
        func.count(), func.max(tx.source_change_id), func.sum(delta)
    ).where(tx.ledger_id.in_(owned), tx.happened_at < end, outgoing | incoming | regular)).one()
    total = sum(amount for _, amount in balances) + int(movement or 0)
    return total, [balances, n, revision]


def previous_marks(db: Session, statement: BankStatement) -> dict:
    """Carry explicit, unresolved exceptions across periods of the same source."""
    summary = BankStatement.summary
    earlier = db.scalars(select(summary["_work"]).where(
        BankStatement.user_id == statement.user_id, BankStatement.ledger_id == statement.ledger_id,
        summary["bank_code"].as_string() == statement.summary["bank_code"],
        summary["period_end"].as_string() < statement.summary["period_start"],
        summary["_work"].as_string().is_not(None),
    ).order_by(summary["period_end"].as_string(), BankStatement.created_at))
    marks = {}
    for prior in earlier:
        marks.update((prior or {}).get("marks", {}))
    return {key: mark for key, mark in marks.items()
            if mark["state"] != "resolved" and mark["account"] in statement.bindings.values()}


def workspace(db: Session, review: Review, lines: list[dict]) -> dict:
    statement = review.statement
    data = statement.summary.get("_work", {})
    accounts = set(statement.bindings.values())
    debt = all(review.accounts[key]["account_type"] == "credit_card" for key in accounts)
    balance, revisions = _balance(db, review, accounts)
    if debt:
        balance = -balance
    bank = statement.summary.get("closing_minor")
    if bank is None:
        bank = data.get("manual_minor")

    marks = data.get("marks", {})
    followups = []
    for tx in review.ledger_only:
        key = tx["id"]
        mark = marks.get(key, review.carry.get(key, {}))
        state = mark.get("state") if mark.get("revision") == tx["revision"] else None
        followups.append({
            "id": key, "revision": tx["revision"], "state": state or "pending",
            "carried": key in review.carry,
        })
    pending = sum(row["state"] != "resolved" for row in followups)
    stale_lines = sum(bool(line["stale"]) for line in lines)
    stamp = digest([
        statement.id, statement.bindings, debt, balance, bank, revisions, followups,
        [(line["id"], line["result"], line["stale"]) for line in lines],
    ])
    snapshot = data.get("snapshot")
    stale = bool(snapshot and snapshot["stamp"] != stamp)
    can_close = (
        not snapshot and review.summary["status"] == "complete" and not stale_lines
        and not pending and bank is not None and balance == bank
    )
    return {
        "basis": "debt" if debt else "balance",
        "bank_minor": bank, "ledger_minor": balance,
        "difference_minor": None if bank is None else balance - bank,
        "followups": followups, "pending": pending, "stale_lines": stale_lines,
        "snapshot": snapshot, "stale": stale, "can_close": can_close, "stamp": stamp,
    }


def update(review: Review, current: dict, body) -> dict:
    """No mutation of parser facts, bank-line decisions or actual account balances."""
    statement = review.statement
    work = dict(statement.summary.get("_work", {}))
    if body.stamp != current["stamp"]:
        raise HTTPException(409, "PREVIEW_CHANGED")
    if body.action == "reopen":
        if not work.pop("snapshot", None):
            raise HTTPException(409, "STALE_VERSION")
    elif current["snapshot"]:
        raise HTTPException(409, "CLOSED_PERIOD")
    elif body.action == "close":
        if not current["can_close"]:
            raise HTTPException(422, "NOT_BALANCED")
        work["snapshot"] = {
            "stamp": current["stamp"], "closed_at": utcnow().isoformat(),
            "bank_minor": current["bank_minor"], "ledger_minor": current["ledger_minor"],
            "processed": statement.processed, "pending": current["pending"],
        }
    elif body.action == "balance":
        if statement.summary.get("closing_minor") is not None or "bank_minor" not in body.model_fields_set:
            raise HTTPException(422, "INVALID_ACTION")
        work["manual_minor"] = body.bank_minor
    else:
        tx = next((t for t in review.ledger_only if t["id"] == body.tx_id), None)
        if not tx or not body.state:
            raise HTTPException(422, "INVALID_ACTION")
        account = tx["account_id"] if tx["account_id"] in statement.bindings.values() else tx["from_account_id"]
        work["marks"] = {**work.get("marks", {}), tx["id"]: {
            "account": account, "revision": tx["revision"], "state": body.state,
        }}
    statement.summary = {**statement.summary, "_work": work}
    return work
