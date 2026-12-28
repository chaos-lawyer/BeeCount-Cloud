"""One deduplication boundary for uploads and mailbox deliveries."""

from sqlalchemy import select
from sqlalchemy.orm import Session

from ...concurrency import lock_sqlite_writer
from ...models import BankStatement, StatementLine, User
from .matching import accounts, binding_key, personal_ledgers, statement_summary, valid_bindings
from .plan import digest


def stage_statement(db: Session, owner_id: str, meta: dict) -> dict:
    """Consume the parsed statement. Caller commits along with any source cursor."""
    facts = meta.pop("lines")
    table = meta.get("format") == "table"
    channel = meta["bank_code"] if table else "bank"
    for row in facts:
        if row.get("external_id"):
            # Different owners and refund directions must not reserve each other's orders.
            row["external_id"] = digest(
                [owner_id, channel, row["amount_minor"] > 0, row["external_id"]]
            )
    ignored = {"source_row"} if table else {"source_row", "note"}
    tails = sorted({binding_key(x) for x in facts if x["included"]})
    meta["total"] = sum(x["included"] for x in facts)
    cycle = digest([meta["bank_code"], meta["currency"], meta["period_start"], meta["period_end"]])
    # Multiset, not a set: two truly identical charges are still two rows.
    fingerprint = digest(
        [
            cycle,
            meta["opening_minor"],
            meta["closing_minor"],
            meta["verified"],
            sorted(digest({k: v for k, v in row.items() if k not in ignored}) for row in facts),
        ]
    )
    lock_sqlite_writer(db)
    # Serialize concurrent uploads for this owner, including first uploads of the same cycle.
    db.scalar(select(User.id).where(User.id == owner_id).with_for_update())
    query = select(BankStatement).where(BankStatement.user_id == owner_id)
    existing = db.scalar(query.where(BankStatement.fingerprint == fingerprint))
    ledgers = personal_ledgers(db, owner_id, meta["currency"])
    available = accounts(db, owner_id, meta["currency"])
    if existing:
        return dict(statement_summary(existing, ledgers, available), duplicate=True)

    # A replacement can add or remove a supplementary card. Disjoint cards
    # may legitimately have separate statements for the same billing period.
    overlapping_card = (
        select(StatementLine.id)
        .where(
            StatementLine.statement_id == BankStatement.id,
            StatementLine.facts["included"].as_boolean().is_(True),
            StatementLine.facts["last4"].as_string().in_(tails),
        )
        .exists()
    )
    # Wallet exports can cover arbitrary, overlapping subsets of a period.
    conflicts = (
        []
        if table
        else list(
            db.scalars(
                query.where(BankStatement.cycle == cycle, overlapping_card).with_for_update()
            )
        )
    )
    if meta["verified"]:
        for old in conflicts:
            if old.summary["verified"]:
                old.conflict = True
                old.version += 1
    s = BankStatement(
        user_id=owner_id,
        fingerprint=fingerprint,
        cycle=cycle,
        summary=meta,
        conflict=meta["verified"] and any(x.summary["verified"] for x in conflicts),
    )
    # Reuse only explicitly confirmed, still valid mappings from the same bank.
    if not table:
        for previous in db.scalars(
            query.where(BankStatement.ledger_id.is_not(None)).order_by(
                BankStatement.created_at.desc()
            )
        ):
            if previous.summary["bank_code"] == meta["bank_code"]:
                if (
                    not previous.conflict
                    and previous.ledger_id in ledgers
                    and set(tails) == previous.bindings.keys()
                    and valid_bindings(meta, previous.bindings, available)
                ):
                    s.ledger_id, s.bindings = previous.ledger_id, previous.bindings
                break
    db.add(s)
    db.flush()
    db.add_all(
        StatementLine(statement_id=s.id, position=pos, channel=channel, facts=row)
        for pos, row in enumerate(facts)
    )
    result = dict(statement_summary(s, ledgers, available), duplicate=False)
    return result
