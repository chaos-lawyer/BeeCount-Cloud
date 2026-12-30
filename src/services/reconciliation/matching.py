"""Private, read-only candidate generation. Statement dates use China local time."""

from __future__ import annotations

import re
import unicodedata
from collections import Counter, defaultdict
from datetime import date, datetime, time, timedelta, timezone

from fastapi import HTTPException
from sqlalchemy import func, or_, select
from sqlalchemy.orm import Session

from ...models import (
    BankStatement,
    Ledger,
    LedgerMember,
    ReadTxProjection,
    StatementLine,
    SyncChange,
    UserAccountProjection,
    UserCategoryProjection,
)
from ..financial_details import can_be_card_payment, posted_minor

BANK_TZ = timezone(timedelta(hours=8))
DAY = timedelta(days=1)


def bank_time(dt: datetime) -> datetime:
    if dt.tzinfo is None:
        dt = dt.replace(tzinfo=timezone.utc)
    return dt.astimezone(BANK_TZ)


def instant(day: date, local_time: time = time(12)) -> datetime:
    return datetime.combine(day, local_time, BANK_TZ).astimezone(timezone.utc)


def review_date(value: str | None) -> date | None:
    """Invalid drafts remain editable, but cannot be used for preview or commit."""
    if not value:
        return None
    try:
        day = date.fromisoformat(value)
    except (ValueError, OverflowError):
        return None
    return day if 1900 <= day.year <= 9998 else None


def personal_ledgers(db: Session, uid: str, currency: str) -> dict[str, Ledger]:
    owner = (
        select(LedgerMember.ledger_id)
        .where(
            LedgerMember.ledger_id == Ledger.id,
            LedgerMember.user_id == uid,
            LedgerMember.role == "owner",
        )
        .exists()
    )
    other_members = (
        select(LedgerMember.ledger_id)
        .where(LedgerMember.ledger_id == Ledger.id, LedgerMember.user_id != uid)
        .exists()
    )
    latest = (
        select(SyncChange.action)
        .where(SyncChange.ledger_id == Ledger.id, SyncChange.entity_type == "ledger_snapshot")
        .order_by(SyncChange.change_id.desc())
        .limit(1)
        .scalar_subquery()
    )
    query = (
        select(Ledger)
        .where(
            Ledger.user_id == uid,
            Ledger.currency == currency,
            owner,
            ~other_members,
            func.coalesce(latest, "") != "delete",
        )
        .order_by(Ledger.created_at)
    )
    return {ledger.id: ledger for ledger in db.scalars(query)}


def accounts(db: Session, uid: str, currency: str) -> dict[str, dict]:
    return {
        a.sync_id: {
            "id": a.sync_id,
            "name": a.name or a.sync_id,
            "currency": currency,
            "account_type": a.account_type or "",
            "bank_name": a.bank_name,
            "card_last_four": a.card_last_four,
        }
        for a in db.scalars(
            select(UserAccountProjection).where(UserAccountProjection.user_id == uid)
        )
        if (a.currency or currency).upper() == currency and not a.hidden
    }


def binding_key(facts: dict) -> str:
    return facts.get("binding_key") or facts["last4"]


def valid_bindings(summary: dict, bindings: dict, available: dict) -> bool:
    table = summary.get("format") == "table"
    return bool(bindings) and all(
        key in available and (table or available[key]["account_type"] == "credit_card")
        for key in bindings.values()
    )


def categories(db: Session, uid: str, *, include_income: bool) -> dict[str, dict]:
    kinds = ("expense", "income") if include_income else ("expense",)
    return {
        c.sync_id: {"id": c.sync_id, "name": c.name or c.sync_id, "kind": c.kind}
        for c in db.scalars(
            select(UserCategoryProjection).where(
                UserCategoryProjection.user_id == uid, UserCategoryProjection.kind.in_(kinds)
            )
        )
    }


def statement_summary(s: BankStatement, ledgers: dict[str, Ledger], cards: dict) -> dict:
    ledger = ledgers.get(s.ledger_id or "")
    bound = ledger is not None and valid_bindings(s.summary, s.bindings, cards)
    if s.conflict:
        state = "conflict"
    elif not s.summary["verified"]:
        state = "invalid"
    elif not bound:
        state = "unbound"
    elif s.processed == s.summary["total"]:
        state = "complete"
    else:
        state = "pending"
    return {
        **{k: v for k, v in s.summary.items() if k != "_work"},
        "has_checkpoint": bool(s.summary.get("_work", {}).get("snapshot")),
        "id": s.id,
        "status": state,
        "version": s.version,
        "processed": s.processed,
        "ledger_id": ledger.external_id if ledger else None,
        "bindings": s.bindings if bound else {},
        "uploaded_at": bank_time(s.created_at).isoformat(),
    }


def tx_info(tx: ReadTxProjection, settled: set[str], reason: str = "manual") -> dict | None:
    try:
        amount = posted_minor(tx.amount, positive=True)
    except ValueError:
        return None  # Non-integral cents cannot be compared safely.
    transfer = tx.tx_type == "transfer"
    details = tx.financial_details or {}
    return {
        "id": tx.sync_id,
        "revision": tx.source_change_id,
        "type": tx.tx_type,
        "date": bank_time(tx.happened_at).date().isoformat(),
        "time": bank_time(tx.happened_at).strftime("%H:%M"),
        "amount_minor": amount,
        "note": tx.note,
        "account_id": tx.to_account_sync_id if transfer else tx.account_sync_id,
        "account_name": tx.to_account_name if transfer else tx.account_name,
        "from_account_id": tx.from_account_sync_id,
        "from_account_name": tx.from_account_name,
        "category_id": tx.category_sync_id,
        "category_name": tx.category_name,
        "reason": reason,
        "editable": (
            tx.tx_type in ("expense", "income")
            and tx.sync_id not in settled
            and not any(details.get(k) for k in ("reimbursable", "debt_kind", "settlement_kind"))
        ),
    }


def to_infos(db: Session, ledger: Ledger, rows: list[ReadTxProjection]) -> dict[str, dict]:
    if not rows:
        return {}
    settled = {
        x
        for x in db.scalars(
            select(ReadTxProjection.settlement_origin_id).where(
                ReadTxProjection.ledger_id == ledger.id,
                ReadTxProjection.settlement_origin_id.in_([r.sync_id for r in rows]),
            )
        )
        if x
    }
    return {r.sync_id: info for r in rows if (info := tx_info(r, settled)) is not None}


def query_for(ledger: Ledger):
    return select(ReadTxProjection).where(
        ReadTxProjection.ledger_id == ledger.id,
        func.coalesce(ReadTxProjection.currency_code, ledger.currency) == ledger.currency,
    )


def eligible_for_statement(tx: ReadTxProjection) -> bool:
    # The only transfer line supported by bank statements is a credit card payment.
    return tx.tx_type != "transfer" or can_be_card_payment(tx.financial_details)


def search(db: Session, ledger: Ledger, q: str, original: bool) -> list[dict]:
    tx = ReadTxProjection
    query = query_for(ledger)
    if original:
        # A refund may refer to an expense already reconciled in an earlier statement.
        query = query.where(tx.tx_type == "expense")
    else:
        claimed = select(StatementLine.id).where(
            StatementLine.ledger_id == ledger.id, StatementLine.tx_id == tx.sync_id
        )
        query = query.where(~claimed.exists())
    if q.strip():
        text = q.strip()
        filters = [
            col.icontains(text, autoescape=True)
            for col in (
                tx.note,
                tx.category_name,
                tx.account_name,
                tx.to_account_name,
                tx.from_account_name,
            )
        ]
        if re.fullmatch(r"[0-9]{1,12}(\.[0-9]{1,2})?", text):
            filters.append(tx.amount == float(text))
        query = query.where(or_(*filters))
    possible = list(db.scalars(query.order_by(tx.happened_at.desc(), tx.sync_id).limit(60)))
    return list(to_infos(db, ledger, [tx for tx in possible if eligible_for_statement(tx)]).values())


def _merchant(text: str | None) -> str:
    normalized = unicodedata.normalize("NFKC", text or "").casefold()
    return re.sub(r"[\W_]|微信支付|支付宝|银联|财付通|消费|退款|退货|还款|支付", "", normalized)


def tx_type(facts: dict) -> str:
    if facts["kind"] == "repayment":
        return "transfer"
    return "expense" if facts["amount_minor"] > 0 else "income"


def _rank(f: dict, card: str, t: dict) -> tuple[int, str] | None:
    """Rank only candidates from this line's selected local day."""
    same_account = t["account_id"] == card
    same_amount = t["amount_minor"] == abs(f["amount_minor"])
    if not (same_account or same_amount):
        return None
    if t["date"] != (f["date"] or f["posted"]):
        # A manually changed booking date still needs explicit review.
        return (2, "date") if same_account and same_amount else None
    # Payment exports combine merchant and item, but a ledger note often
    # only names one of them. A note match never authorizes a write.
    parts = [f["description"]]
    if f.get("binding_key"):
        parts.extend(f["description"].split(" / "))
        parts.append(f["note"])
    right = _merchant(t["note"])
    merchant = any(
        min(len(left), len(right)) >= 2 and (left in right or right in left)
        for left in map(_merchant, parts)
    )
    if same_account and same_amount:
        return (0, "exact") if merchant else (1, "similar")
    if not merchant:
        return None
    return (3, "amount") if same_account else (4, "account")


class Review:
    """Materialize one period plus explicitly referenced transactions in bounded queries."""

    def __init__(self, db: Session, statement: BankStatement, lines: list[StatementLine]):
        self.db = db
        self.statement = statement
        self.lines = lines
        uid, currency = statement.user_id, statement.summary["currency"]
        self.ledgers = personal_ledgers(db, uid, currency)
        self.ledger = self.ledgers.get(statement.ledger_id or "")
        self.accounts = accounts(db, uid, currency)
        table = statement.summary.get("format") == "table"
        self.channel = statement.summary["bank_code"] if table else "bank"
        self.categories = categories(db, uid, include_income=table)
        self.local_claims: set[str] = set()
        pending = {
            line.id: line.facts["external_id"]
            for line in lines
            if not line.result and line.facts.get("external_id")
        }
        claimed = (
            set(
                db.scalars(
                    select(StatementLine.order_claim).where(
                        StatementLine.order_claim.in_(list(pending.values()))
                    )
                )
            )
            if pending
            else set()
        )
        self.duplicate_orders = {key for key, order in pending.items() if order in claimed}
        self.summary = statement_summary(statement, self.ledgers, self.accounts)
        self.txs: dict[str, ReadTxProjection] = {}
        self.infos: dict[str, dict] = {}
        self.matches: dict[str, list[dict]] = defaultdict(list)
        self.competitors: Counter[str] = Counter()
        self.late_matches: set[str] = set()
        self.used: set[str] = set()
        self.match_days: dict[str, date] = {}
        self.ledger_only: list[dict] = []
        self.cursor = 0
        if self.ledger and self.summary["bindings"]:
            self._load(db, self.ledger)

    def _load(self, db: Session, ledger: Ledger) -> None:
        self.cursor = (
            db.scalar(
                select(func.max(SyncChange.change_id)).where(SyncChange.ledger_id == ledger.id)
            )
            or 0
        )
        start, end = (
            date.fromisoformat(self.summary[key]) for key in ("period_start", "period_end")
        )
        from .closing import previous_marks

        self.carry = previous_marks(db, self.statement)
        extra: set[str] = set(self.carry)
        for line in self.lines:
            if line.tx_id:
                extra.add(line.tx_id)
            draft = line.result or line.draft or {}
            extra.update(draft[key] for key in ("tx_id", "original_id") if draft.get(key))
            day = date.fromisoformat(line.facts["date"] or line.facts["posted"])
            if draft.get("action") == "create" or (
                draft.get("action") == "update" and "date" in (draft.get("fields") or [])
            ):
                day = review_date(draft.get("date")) or day
            self.match_days[line.id] = day
        tx = ReadTxProjection
        period = (tx.happened_at >= instant(start, time.min)) & (
            tx.happened_at < instant(end + DAY, time.min)
        )
        rows = list(
            db.scalars(
                query_for(ledger)
                .where(period | tx.sync_id.in_(extra))
                .order_by(tx.happened_at.desc(), tx.sync_id)
            )
        )
        self.txs = {t.sync_id: t for t in rows}
        # Purchases can predate the posting period. Explicit date corrections
        # can also fall outside it. Load only those individual local days.
        outside = [day for day in set(self.match_days.values()) if not start <= day <= end]
        for offset in range(0, len(outside), 128):
            windows = [
                (tx.happened_at >= instant(day, time.min))
                & (tx.happened_at < instant(day + DAY, time.min))
                for day in outside[offset : offset + 128]
            ]
            for item in db.scalars(query_for(ledger).where(or_(*windows))):
                self.txs[item.sync_id] = item
        self.infos = to_infos(db, ledger, list(self.txs.values()))
        # The same payment can be documented by the bank and a payment
        # platform. Each channel can confirm it only once.
        for tx_id, channel in db.execute(
            select(StatementLine.tx_id, StatementLine.channel).where(
                StatementLine.ledger_id == ledger.id, StatementLine.tx_id.in_(list(self.infos))
            )
        ):
            if tx_id is None:
                continue
            self.used.add(tx_id)
            if channel == self.channel:
                self.local_claims.add(tx_id)
        self._match(start, end)

    def _match(self, start: date, end: date) -> None:
        buckets: dict[tuple[str, str], list[dict]] = defaultdict(list)
        for t in self.infos.values():
            if eligible_for_statement(self.txs[t["id"]]):
                buckets[t["type"], t["date"]].append(t)
        considered: set[str] = set()
        cards = set(self.statement.bindings.values())
        for line in self.lines:
            f = line.facts
            if not f["included"] or (line.result and not line.tx_id):
                continue
            card = self.statement.bindings[binding_key(f)]
            day = self.match_days[line.id].isoformat()
            candidates = []
            for t in buckets[tx_type(f), day]:
                if t["id"] in self.used:
                    local = t["id"] in self.local_claims
                    if (
                        not line.result
                        and (not local or self.channel != "bank")
                        and t["account_id"] == card
                        and t["amount_minor"] == abs(f["amount_minor"])
                    ):
                        reason = "claimed" if local else "reconciled"
                        candidates.append((0, t["id"], dict(t, reason=reason, editable=False)))
                    continue
                if line.result:
                    # Only unclaimed entries arriving after confirmation
                    # require another look. Never edit or merge them here.
                    if (
                        t["revision"] > line.result.get("reviewed_cursor", self.cursor)
                        and t["account_id"] == card
                        and t["amount_minor"] == abs(f["amount_minor"])
                    ):
                        self.late_matches.add(line.id)
                    continue
                rank = _rank(f, card, t)
                if rank is not None:
                    candidates.append((rank[0], t["id"], dict(t, reason=rank[1])))
            if len(candidates) > 1:
                # Keep account/merchant rank first. Only real source times can break
                # equal-amount ties. Ledger display times omit seconds, so use the rows.
                distances = {}
                if clock := f.get("time"):
                    stamp = instant(self.match_days[line.id], time.fromisoformat(clock))
                    distances = {
                        tx_id: abs(bank_time(self.txs[tx_id].happened_at) - stamp)
                        for _, tx_id, info in candidates
                        if info["amount_minor"] == abs(f["amount_minor"])
                    }
                candidates.sort(key=lambda c: (c[0], distances.get(c[1], timedelta()), c[1]))
            if candidates:
                self.competitors.update(c[1] for c in candidates)
                considered.update(c[1] for c in candidates)
                self.matches[line.id] = [c[2] for c in candidates]
        self.ledger_only = [
            t
            for t in self.infos.values()
            if (start.isoformat() <= t["date"] <= end.isoformat() or t["id"] in self.carry)
            and (t["account_id"] in cards or t.get("from_account_id") in cards)
            and t["id"] not in considered
            and t["id"] not in self.used
        ]

    def line_info(self, line: StatementLine) -> dict:
        options = self.matches[line.id]
        f = line.facts
        if not f["included"]:
            match = "reference"
        elif not self.summary["bindings"]:
            match = "unbound"
        elif f["kind"] not in ("expense", "income", "interest"):
            match = "special"
        elif not options:
            match = "missing"
        elif len(options) > 1 or self.competitors[options[0]["id"]] > 1:
            match = "multiple"
        elif options[0]["reason"] == "exact":
            match = "exact"
        else:
            match = "different"
        current = self.infos.get(line.tx_id or "")
        return {
            **{k: v for k, v in f.items() if k != "external_id"},
            **({"duplicate_order": True} if line.id in self.duplicate_orders else {}),
            "id": line.id,
            "binding_key": binding_key(f),
            "match": match,
            "candidates": options[:10],
            "draft": line.draft,
            "result": line.result,
            "current_tx": current,
            "stale": bool(
                line.tx_id
                and (
                    line.id in self.late_matches
                    or not current
                    or current["revision"] != (line.result or {}).get("revision")
                )
            ),
        }

    def details(self) -> dict:
        from .closing import workspace

        lines = [self.line_info(line) for line in self.lines]
        return {
            **self.summary,
            "lines": lines,
            "closing": workspace(self.db, self, lines) if self.ledger and self.summary["bindings"] else None,
            "accounts": list(self.accounts.values()),
            "categories": list(self.categories.values()),
            "ledgers": [
                {"id": lg.external_id, "name": lg.name or lg.external_id}
                for lg in self.ledgers.values()
            ],
            "ledger_only": self.ledger_only,
            "last_change_id": self.cursor,
        }

    def require_bound(self) -> Ledger:
        if self.statement.conflict:
            raise HTTPException(409, "STATEMENT_CONFLICT")
        if not self.statement.summary["verified"]:
            raise HTTPException(422, "UNVERIFIED")
        if not self.ledger or not self.summary["bindings"]:
            raise HTTPException(422, "INVALID_BINDINGS")
        return self.ledger
