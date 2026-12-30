"""Private credit-card statement suggestions, based only on validated bank summaries."""

from calendar import monthrange
from datetime import date, timedelta

from sqlalchemy import select
from sqlalchemy.orm import Session

from ...models import BankStatement, User, UserAccountProjection
from .matching import personal_ledgers, review_date

StatementKey = tuple[str, str, str]


def billing_date(month: date, day: int) -> date:
    return month.replace(day=min(day, monthrange(month.year, month.month)[1]))


def _period(card: UserAccountProjection, summary: dict) -> StatementKey | None:
    """Bank intervals are inclusive. Require both ends to match the configured cycle."""
    end = review_date(summary.get("period_end"))
    if not end or not card.billing_day or not 1 <= card.billing_day <= 31:
        return None
    rule = card.billing_day_rule or "next_cycle"
    if rule not in ("current_cycle", "next_cycle"):
        return None
    shift = timedelta(days=1 if rule == "next_cycle" else 0)
    statement = end + shift
    if statement.year > 9998 or billing_date(statement, card.billing_day) != statement:
        return None
    previous = billing_date(statement.replace(day=1) - timedelta(days=1), card.billing_day)
    if previous + timedelta(days=1) - shift != review_date(summary.get("period_start")):
        return None
    return card.sync_id, statement.isoformat(), rule


def statement_candidates(
    db: Session, user_id: str, since: str, *, card: UserAccountProjection | None = None,
    adopt: bool = False,
) -> dict[StatementKey, dict]:
    """An electronic bill is never itself an override. Multiple possible sources are ambiguous."""
    if adopt:
        # Same lock order as stage_statement. Serialize new uploads and binding edits
        # with the final check of the ID and amount that the user chose to accept.
        db.scalar(select(User.id).where(User.id == user_id).with_for_update())
    cards = [card] if card else db.scalars(select(UserAccountProjection).filter_by(
        user_id=user_id, account_type="credit_card",
    ))
    available = {
        c.sync_id: c for c in cards
        if c.billing_day and not c.hidden and (c.currency or "CNY").upper() == "CNY"
    }
    if not available:
        return {}
    start = date.fromisoformat(since)
    earliest = start - timedelta(days=1) if start > date.min else start
    period_end = BankStatement.summary["period_end"].as_string()
    query = select(BankStatement).where(
        BankStatement.user_id == user_id,
        BankStatement.ledger_id.is_not(None),
        period_end >= earliest.isoformat(),
        BankStatement.summary["bank_code"].as_string().in_(("ceb", "cmb", "bocom")),
    )
    if card:
        query = query.where(period_end <= since)
    if adopt:
        query = query.with_for_update()
    ledgers = personal_ledgers(db, user_id, "CNY")
    candidates: dict[StatementKey, dict | None] = {}
    for bill in db.scalars(query):
        summary = bill.summary
        if (bill.ledger_id not in ledgers or bill.conflict or summary.get("verified") is not True
                or summary.get("currency") != "CNY" or summary.get("format") == "table"):
            continue
        # A statement covering several BeeCount accounts cannot be apportioned.
        bound = set(bill.bindings.values())
        if len(bound) != 1 or not (target := available.get(next(iter(bound)))):
            continue
        if target.card_last_four and target.card_last_four not in bill.bindings:
            continue
        key = _period(target, summary)
        if key is None or key[1] < since:
            continue
        closing = summary.get("closing_minor")
        if (type(closing) is not int or closing != summary.get("computed_minor")
                or abs(closing) > 9_007_199_254_740_991):
            continue
        # A credit balance is not a negative payment. An explicit due amount,
        # when present, must agree with the reconciled balance.
        amount = max(0, closing)
        if key in candidates or summary.get("due_minor", amount) != amount:
            candidates[key] = None
        else:
            candidates[key] = {
                "statement_id": bill.id, "bank": summary["bank"], "amount_minor": amount,
            }
    return {key: value for key, value in candidates.items() if value is not None}
