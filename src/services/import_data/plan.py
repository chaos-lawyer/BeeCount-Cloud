"""One row plan for CSV/Excel previews and the locked write path."""
from __future__ import annotations

import hashlib
import json
from bisect import bisect_left
from collections import defaultdict
from dataclasses import asdict, dataclass, field
from datetime import datetime, time, timedelta, timezone
from decimal import ROUND_HALF_UP, Decimal, InvalidOperation

from ...time_utils import as_utc
from ..financial_details import posted_minor
from .schema import ImportError, ImportFieldMapping, ImportTransaction


def _digest(value: object) -> str:
    return hashlib.sha256(json.dumps(value, ensure_ascii=False, default=str).encode()).hexdigest()


def _text(value: str | None) -> str:
    return (value or "").strip().casefold()


def _account_names(tx: ImportTransaction) -> tuple[str | None, ...]:
    return (tx.from_account_name, tx.to_account_name) if tx.tx_type == "transfer" else (tx.account_name,)


def _identity(tx: ImportTransaction, zone: timezone) -> tuple:
    return (
        tx.tx_type, posted_minor(tx.amount), as_utc(tx.happened_at).astimezone(zone).date(),
        tx.currency_code, *map(_text, _account_names(tx)),
    )


def _details(tx: ImportTransaction) -> tuple:
    return (_text(tx.note), _text(tx.category_name), _text(tx.parent_category_name), tx.is_repayment)


@dataclass
class PlannedRow:
    tx: ImportTransaction
    action: str
    reason: str
    source_key: str | None = None
    target_id: str | None = None
    matched_row: int | None = None
    matched_description: str | None = None

    def result(self) -> dict:
        return {
            "source_row_number": self.tx.source_row_number,
            "action": self.action,
            "reason": self.reason,
            "transaction_id": self.target_id,
            "matched_row": self.matched_row,
        }


def _nearest(stamps: list[datetime], target: datetime) -> int | None:
    """Index of the uniquely closest clock time in an ordered day bucket."""
    pos = bisect_left(stamps, target)
    if pos == 0 or pos == len(stamps):
        return 0 if pos == 0 else pos - 1
    before, after = target - stamps[pos - 1], stamps[pos] - target
    if before == after:
        return None
    return pos - 1 if before < after else pos


def _pair_day(
    pending: dict[datetime, ImportTransaction], existing: list[PlannedRow],
) -> dict[datetime, PlannedRow]:
    """Pair one day of identical details, using clocks only to resolve multiplicity."""
    booked: dict[datetime, list[PlannedRow]] = defaultdict(list)
    for row in existing:
        booked[as_utc(row.tx.happened_at)].append(row)
    matched = {}
    # Reserve identical times first, so a nearby new purchase can't take a
    # previous import's place on retry. Repeated file rows share one stamp.
    for stamp in pending.keys() & booked.keys():
        if pending[stamp].has_time and booked[stamp][-1].tx.has_time:
            matched[stamp] = booked[stamp].pop()
    left = sorted(pending.keys() - matched.keys())
    right = sorted(stamp for stamp, rows in booked.items() for _ in rows)
    if len(left) == len(right) == 1:
        matched[left[0]] = booked[right[0]].pop()
        return matched

    # Match from the shorter side, regardless of upload or snapshot order.
    # Missing clocks and equidistant alternatives go to manual review.
    left = [stamp for stamp in left if pending[stamp].has_time]
    right = [stamp for stamp in right if booked[stamp][-1].tx.has_time]
    from_file = len(left) <= len(right)
    smaller, larger = (left, right) if from_file else (right, left)
    for stamp in smaller:
        idx = _nearest(larger, stamp)
        if idx is None:
            continue
        other = larger.pop(idx)
        source, target = (stamp, other) if from_file else (other, stamp)
        matched[source] = booked[target].pop()
    return matched


@dataclass
class ImportPlan:
    base: str
    rows: list[PlannedRow] = field(default_factory=list)
    errors: list[ImportError] = field(default_factory=list)
    missing_rates: set[str] = field(default_factory=set)
    account_currencies: dict[str, str] = field(default_factory=dict)

    @property
    def to_create(self) -> list[ImportTransaction]:
        return [r.tx for r in self.rows if r.action == "create"]

    def signature(
        self, ledger_id: str | None, mapping: ImportFieldMapping,
        strategy: str, auto_tags: list[str],
    ) -> str:
        # Bind the confirmed preview to its destination and field mapping too.
        # Two ledgers can produce identical row counts and dedup decisions.
        return _digest([
            ledger_id, asdict(mapping), strategy, auto_tags, self.base, self.account_currencies,
            [(r.result(), r.source_key, r.tx.currency_code, r.tx.native_amount,
              _account_names(r.tx), r.matched_description) for r in self.rows],
        ])


def build_plan(
    txs: list[ImportTransaction], snapshot: dict, *,
    source_ids: dict[str, str], strategy: str,
    decisions: dict[int, str], rates: dict[str, Decimal],
    tz_offset_minutes: int | None = None,
) -> ImportPlan:
    zone = timezone(timedelta(minutes=tz_offset_minutes or 0))
    base = (snapshot.get("currency") or "CNY").upper()
    plan = ImportPlan(base)
    accounts = {
        _text(a["name"]): (a["name"], (a.get("currency") or base).upper())
        for a in snapshot.get("accounts", [])
    }
    by_id = {a["syncId"]: a["name"] for a in snapshot.get("accounts", [])}
    parents = {c["syncId"]: c.get("parentName") for c in snapshot.get("categories", [])}

    def resolve(name: str | None, currency: str) -> str | None:
        if not name:
            return None
        candidate = name
        while _text(candidate) in accounts:
            actual, unit = accounts[_text(candidate)]
            if unit == currency:
                return actual
            candidate += f" ({currency})"
        accounts[_text(candidate)] = (candidate, currency)
        plan.account_currencies[candidate] = currency
        return candidate

    # Exact matches without an order number must agree on the account(s),
    # currency, date, amount and description. Weaker matches require review.
    exact: dict[tuple, list[PlannedRow]] = defaultdict(list)
    similar: dict[tuple, list[PlannedRow]] = defaultdict(list)
    orders: dict[str, PlannedRow] = {}
    for item in snapshot.get("items", []):
        tid = item["syncId"]
        tx = ImportTransaction(
            tx_type=item["type"], amount=Decimal(str(item["amount"])),
            is_repayment=(item.get("financialDetails") or {}).get("is_repayment"),
            happened_at=datetime.fromisoformat(item["happenedAt"]),
            currency_code=(item.get("currencyCode") or base).upper(),
            account_name=by_id.get(item.get("accountId"), item.get("accountName")),
            from_account_name=by_id.get(item.get("fromAccountId"), item.get("fromAccountName")),
            to_account_name=by_id.get(item.get("toAccountId"), item.get("toAccountName")),
            category_name=item.get("categoryName"),
            parent_category_name=parents.get(item.get("categoryId")),
            note=item.get("note"),
        )
        # Older records have no time-precision flag. Local midnight can
        # represent a date-only entry and is not a reliable tie-breaker.
        tx.has_time = as_utc(tx.happened_at).astimezone(zone).time() != time.min
        existing = PlannedRow(tx, "existing", "ledger", source_ids.get(tid), tid)
        if existing.source_key:
            orders[existing.source_key] = existing
        try:
            key = _identity(tx, zone)
        except ValueError:  # Legacy amounts outside the supported precision.
            continue
        exact[key, _details(tx)].append(existing)
        similar[key].append(existing)

    # Reserve known orders first, even if they come last in the file.
    incoming = []
    pending = defaultdict(dict)
    claimed: set[str] = set()
    for tx in txs:
        names = _account_names(tx)
        currency = tx.currency_code or accounts.get(_text(names[0]), ("", base))[1]
        tx.currency_code = currency
        if tx.tx_type == "transfer":
            tx.account_name = None
            tx.from_account_name, tx.to_account_name = (resolve(n, currency) for n in names)
        else:
            tx.from_account_name = tx.to_account_name = None
            tx.account_name = resolve(tx.account_name, currency)

        key = _identity(tx, zone)
        source = _text(tx.source) or tuple(map(_text, names))
        order = _digest((source, tx.order_id)) if tx.order_id and (tx.source or any(names)) else None
        incoming.append((tx, key, order))
        if order and order in orders:
            claimed.add(orders[order].target_id)
        elif not order and strategy == "skip_duplicates":
            pending[key, _details(tx)][as_utc(tx.happened_at)] = tx

    # Reserve complete day + detail matches before suggesting weaker ones.
    file_exact: dict[tuple, PlannedRow] = {}
    file_similar: dict[tuple, PlannedRow] = {}
    for group, uploads in pending.items():
        candidates = [row for row in exact.get(group, ()) if row.target_id not in claimed]
        if candidates:
            for stamp, matched in _pair_day(uploads, candidates).items():
                file_exact[group, stamp] = matched
                claimed.add(matched.target_id)

    for tx, key, order in incoming:
        currency = tx.currency_code
        stamp = as_utc(tx.happened_at)
        file_key = ((key, _details(tx)), stamp)
        action, reason = "create", "new"
        match = None
        if strategy == "skip_duplicates":
            match = orders.get(order) if order else file_exact.get(file_key)
            if match:
                action, reason = "skip", "order" if order else "exact"
            else:
                # A new order can describe a manual entry, never another order.
                options = (r for r in similar.get(key, ()) if r.target_id not in claimed
                           and (not order or not r.source_key))
                candidate = min(options, key=lambda r: (
                    _details(r.tx) != _details(tx),
                    abs(as_utc(r.tx.happened_at) - stamp)
                    if tx.has_time and r.tx.has_time else timedelta.max,
                    r.target_id,
                ), default=None) or file_similar.get((key, stamp))
                if candidate and (not order or not candidate.source_key):
                    match = candidate
                    action = decisions.get(tx.source_row_number, "review")
                    reason = "similar"
                    if action == "skip" and match.target_id:
                        claimed.add(match.target_id)

        row = PlannedRow(tx, action, reason, order)
        if match:
            row.target_id = match.target_id
            row.matched_row = match.tx.source_row_number or None
            clock = as_utc(match.tx.happened_at).astimezone(zone).strftime("%H:%M:%S") if match.tx.has_time else None
            row.matched_description = " · ".join(filter(None, [clock, match.tx.category_name, match.tx.note]))
        if action == "create":
            row.target_id = None
            if order:
                orders[order] = row
            file_exact.setdefault(file_key, row)
            file_similar[key, stamp] = row
            if currency == base:
                if tx.native_amount is not None and tx.native_amount != tx.amount:
                    plan.errors.append(ImportError(
                        "BASE_AMOUNT_MISMATCH", tx.source_row_number,
                        "Base amount must match the amount in the ledger currency.", field_name="native_amount",
                    ))
                tx.native_amount = tx.amount
            elif tx.native_amount is None:
                rate = rates.get(currency)
                if rate is None:
                    plan.missing_rates.add(currency)
                else:
                    try:
                        tx.native_amount = (tx.amount * rate).quantize(Decimal(".01"), rounding=ROUND_HALF_UP)
                        posted_minor(tx.native_amount, positive=True)
                    except (ValueError, InvalidOperation):
                        plan.errors.append(ImportError(
                            "INVALID_RATE", tx.source_row_number,
                            "Converted amount is out of range.", field_name="native_amount",
                        ))
        plan.rows.append(row)
    return plan
