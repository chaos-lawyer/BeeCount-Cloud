"""One row plan for CSV/Excel previews and the locked write path."""
from __future__ import annotations

import hashlib
import json
from dataclasses import asdict, dataclass, field
from datetime import datetime, timezone
from decimal import ROUND_HALF_UP, Decimal, InvalidOperation

from ..financial_details import posted_minor
from .schema import ImportError, ImportFieldMapping, ImportTransaction


def _digest(value: object) -> str:
    return hashlib.sha256(json.dumps(value, ensure_ascii=False, default=str).encode()).hexdigest()


def _text(value: str | None) -> str:
    return (value or "").strip().casefold()


def _account_names(tx: ImportTransaction) -> tuple[str | None, ...]:
    return (tx.from_account_name, tx.to_account_name) if tx.tx_type == "transfer" else (tx.account_name,)


def _identity(tx: ImportTransaction) -> tuple:
    return (
        tx.tx_type, posted_minor(tx.amount), tx.happened_at.astimezone(timezone.utc),
        tx.currency_code, *map(_text, _account_names(tx)),
    )


def _details(tx: ImportTransaction) -> tuple:
    return (_text(tx.note), _text(tx.category_name), _text(tx.parent_category_name))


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
) -> ImportPlan:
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
    exact: dict[tuple, PlannedRow] = {}
    similar: dict[tuple, PlannedRow] = {}
    orders: dict[str, PlannedRow] = {}
    for item in snapshot.get("items", []):
        tid = item["syncId"]
        tx = ImportTransaction(
            tx_type=item["type"], amount=Decimal(str(item["amount"])),
            happened_at=datetime.fromisoformat(item["happenedAt"]),
            currency_code=(item.get("currencyCode") or base).upper(),
            account_name=by_id.get(item.get("accountId"), item.get("accountName")),
            from_account_name=by_id.get(item.get("fromAccountId"), item.get("fromAccountName")),
            to_account_name=by_id.get(item.get("toAccountId"), item.get("toAccountName")),
            category_name=item.get("categoryName"),
            parent_category_name=parents.get(item.get("categoryId")),
            note=item.get("note"),
        )
        existing = PlannedRow(tx, "existing", "ledger", source_ids.get(tid), tid)
        if existing.source_key:
            orders[existing.source_key] = existing
        try:
            key = _identity(tx)
        except ValueError:  # Legacy amounts outside the supported precision.
            continue
        exact[key, _details(tx)] = existing
        similar[key] = existing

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

        key = _identity(tx)
        source = _text(tx.source) or tuple(map(_text, names))
        order = _digest((source, tx.order_id)) if tx.order_id and (tx.source or any(names)) else None
        match = orders.get(order) if order else exact.get((key, _details(tx)))
        action, reason = "create", "new"
        if strategy == "skip_duplicates":
            if match:
                action, reason = "skip", "order" if order else "exact"
            elif (candidate := similar.get(key)) and (not order or not candidate.source_key):
                # Old/manual entries have no order reference. A later bank
                # export with a new reference may still describe the same sale.
                match = candidate
                action = decisions.get(tx.source_row_number, "review")
                reason = "similar"
        else:
            match = None

        row = PlannedRow(tx, action, reason, order)
        if match:
            row.target_id = match.target_id
            row.matched_row = match.tx.source_row_number or None
            row.matched_description = " · ".join(filter(None, [match.tx.category_name, match.tx.note]))
        if action == "create":
            row.target_id = None
            if order:
                orders[order] = row
            exact[key, _details(tx)] = row
            similar[key] = row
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
