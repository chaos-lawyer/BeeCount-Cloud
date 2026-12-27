"""Plan a QianJi migration from local export data without writing ledger state."""

from __future__ import annotations

import json
from collections import Counter, defaultdict
from dataclasses import dataclass, replace
from datetime import datetime, timedelta, timezone
from decimal import Decimal, InvalidOperation
from typing import Any, Literal

from typing_extensions import TypedDict

from ..financial_amounts import Settlement, expense_paid, settle_amount, transfer_amounts

_CHINA_TIME = timezone(timedelta(hours=8))
_STANDARD_TYPES = {"Spend", "Income", "Transfer"}
_ADJUSTMENT_ORIGINS = {
    "Refund": {"Spend", "Reimburse"},
    "Reimburse record": {"Reimburse"},
}
_CASH_EXPENSE = {"Spend", "Reimburse"}
_CASH_RECEIPT = {"Income", "Interest Income", *_ADJUSTMENT_ORIGINS}
_TRANSFER_TYPES = {"Transfer", "Repayment", "Lent Out", "Debt", "Collection"}
_SUPPORTED_TYPES = _CASH_EXPENSE | _CASH_RECEIPT | _TRANSFER_TYPES
Disposition = Literal["ready", "clearing", "history"]


@dataclass(frozen=True)
class SourceRecord:
    key: str
    kind: str
    happened_at: datetime
    amount: int
    fee: int
    discount: int
    account: int | None
    sender: int | None
    recipient: int | None
    original_key: str | None
    raw: dict[str, Any]


@dataclass(frozen=True)
class PlannedRecord:
    source: SourceRecord
    disposition: Disposition
    debit_account: int | None
    credit_account: int | None
    debit: int
    credit: int
    settlement: Settlement | None = None


class QianJiSummary(TypedDict):
    source_records: int
    by_source_type: dict[str, int]
    by_disposition: dict[str, int]
    linked_adjustments: int
    unlinked_adjustments: int
    excess_adjustment_groups: int


def _cents(value: object, field: str) -> int:
    if isinstance(value, bool) or not isinstance(value, (str, int, Decimal)):
        raise ValueError(f"{field} must be a monetary amount")
    try:
        amount = Decimal(value)
        if not amount.is_finite() or not 0 <= amount <= Decimal("92233720368547758.07"):
            raise ValueError(f"{field} is out of range")
        cents = amount * 100
    except InvalidOperation as error:
        raise ValueError(f"{field} must be a decimal amount") from error
    if cents != cents.to_integral_value():
        raise ValueError(f"{field} must be exact to cents")
    return int(cents)


def _account_id(row: dict[str, Any], field: str) -> int | None:
    account = row.get(field)
    if account is None:
        return None
    if type(account) is not int or account <= 0:
        raise ValueError(f"{field} must be a positive account ID")
    return account


def _parse_record(row: object) -> SourceRecord:
    if not isinstance(row, dict):
        raise ValueError("expected an object")
    key, kind, date = row.get("key"), row.get("type"), row.get("date")
    if not isinstance(key, str) or not key.strip():
        raise ValueError("missing source ID")
    if not isinstance(kind, str) or kind not in _SUPPORTED_TYPES:
        raise ValueError("unrecognized source transaction type")
    if row.get("currency") != "CNY":
        raise ValueError("this migration rule requires CNY")
    if not isinstance(date, str) or " " not in date:
        raise ValueError("expected a local transaction date and time")
    happened_at = datetime.fromisoformat(date)
    if happened_at.tzinfo is None:
        happened_at = happened_at.replace(tzinfo=_CHINA_TIME)
    link = row.get("sourceid")
    if link is not None and not isinstance(link, str):
        raise ValueError("invalid source link")
    return SourceRecord(
        key,
        kind,
        happened_at,
        _cents(row.get("money"), "money"),
        _cents(row.get("fee", 0), "fee"),
        _cents(row.get("coupon", 0), "coupon"),
        _account_id(row, "asset"),
        _account_id(row, "from"),
        _account_id(row, "target"),
        link or None,
        row,
    )


def _read_records(rows: object) -> list[SourceRecord]:
    if not isinstance(rows, list):
        raise ValueError("expected a list of QianJi records")
    result = []
    keys: set[str] = set()
    for index, row in enumerate(rows, 1):
        try:
            record = _parse_record(row)
            if record.key in keys:
                raise ValueError("duplicate source ID within the ledger")
        except ValueError as error:
            raise ValueError(f"row {index}: {error}") from error
        keys.add(record.key)
        result.append(record)
    return result


def read_review_export(payload: bytes) -> dict[str, list[SourceRecord]]:
    """Read the ledger-keyed review file created after the first CSV pass."""
    document = json.loads(payload, parse_float=Decimal)
    if not isinstance(document, dict) or not document:
        raise ValueError("expected a ledger-keyed review export")
    result = {}
    for ledger, section in document.items():
        if not isinstance(section, dict) or not isinstance(section.get("暂缓交易"), list):
            raise ValueError("missing review entries for a ledger")
        entries = section["暂缓交易"]
        if any(not isinstance(entry, dict) or "钱迹原始记录" not in entry for entry in entries):
            raise ValueError("missing original record in a review entry")
        records = _read_records([entry["钱迹原始记录"] for entry in entries])
        if section.get("此轮暂缓笔数") != len(records):
            raise ValueError("review export count does not match its record list")
        result[ledger] = records
    return result


def read_remaining_export(payload: bytes) -> list[SourceRecord]:
    """Recover the same remaining set from a complete per-ledger QianJi export."""
    records = _read_records(json.loads(payload, parse_float=Decimal))
    linked = {record.original_key for record in records if record.original_key}
    return [
        record
        for record in records
        if record.kind not in _STANDARD_TYPES
        or record.key in linked
        or record.fee
        or record.discount
        or not record.amount
        or (
            record.kind == "Transfer"
            and (not record.sender or not record.recipient or record.sender == record.recipient)
        )
    ]


def _plan_record(record: SourceRecord) -> PlannedRecord:
    if record.kind in _CASH_EXPENSE:
        debit = expense_paid(record.amount, record.discount)
        return PlannedRecord(
            record,
            "ready" if debit and record.account else "history",
            record.account,
            None,
            debit,
            0,
        )
    if record.kind in _CASH_RECEIPT:
        return PlannedRecord(
            record,
            "ready" if record.amount and record.account else "history",
            None,
            record.account,
            0,
            record.amount,
        )

    sender, recipient = record.sender, record.recipient
    if record.kind == "Lent Out":
        recipient = record.account
    elif record.kind == "Debt":
        sender = record.account
    # QianJi transfer exports include fee in the recorded total.
    transfer = transfer_amounts(record.amount - record.fee, record.fee, record.discount)
    disposition: Disposition
    if not (transfer.debit or transfer.credit) or sender == recipient:
        disposition = "history"
    elif sender is None or recipient is None:
        disposition = "clearing"
    else:
        disposition = "ready"
    return PlannedRecord(record, disposition, sender, recipient, transfer.debit, transfer.credit)


def plan_qianji_ledger(records: list[SourceRecord]) -> list[PlannedRecord]:
    """Compute candidate amounts and deterministic allocations within one ledger."""
    planned = {record.key: _plan_record(record) for record in records}
    adjustments: dict[str, list[PlannedRecord]] = defaultdict(list)
    for entry in planned.values():
        source = entry.source
        anchor = planned.get(source.original_key) if source.original_key else None
        if anchor and anchor.source.kind in _ADJUSTMENT_ORIGINS.get(source.kind, ()):
            adjustments[anchor.source.key].append(entry)

    for original_key, receipts in adjustments.items():
        available = planned[original_key].debit
        for receipt in sorted(
            receipts,
            key=lambda row: (
                row.source.happened_at,
                row.source.key,
            ),
        ):
            settlement = settle_amount(available, receipt.credit)
            available = settlement.remaining
            planned[receipt.source.key] = replace(receipt, settlement=settlement)
    return list(planned.values())


def summarize_qianji_plan(plan: list[PlannedRecord]) -> QianJiSummary:
    """Return only aggregate diagnostics suitable for CLI or preview display."""
    counts = Counter(record.disposition for record in plan)
    return {
        "source_records": len(plan),
        "by_source_type": dict(sorted(Counter(entry.source.kind for entry in plan).items())),
        "by_disposition": {status: counts[status] for status in ("ready", "clearing", "history")},
        "linked_adjustments": sum(record.settlement is not None for record in plan),
        "unlinked_adjustments": sum(
            record.source.kind in _ADJUSTMENT_ORIGINS and record.settlement is None
            for record in plan
        ),
        "excess_adjustment_groups": len(
            {
                record.source.original_key
                for record in plan
                if record.settlement and record.settlement.excess
            }
        ),
    }
