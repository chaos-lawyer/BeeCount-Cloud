"""Apply the remaining QianJi set through the normal Cloud entity writer."""

import json
from collections import Counter, defaultdict
from datetime import datetime, timezone

from sqlalchemy import select
from sqlalchemy.orm import Session

from ... import snapshot_builder
from ...models import AuditLog, Ledger, QianJiMigrationRecord, User
from ...routers.write._shared import _emit_entity_diffs, _payload_with_actor
from ...snapshot_mutator import create_account, create_category, create_transaction
from .qianji import SourceRecord, plan_qianji_ledger


_DEBT_KINDS = {"Debt": "borrow", "Lent Out": "lend", "Repayment": "repay", "Collection": "collect"}


class QianJiTargetConflict(ValueError):
    """The target cannot be resolved unambiguously."""


def apply_qianji_ledger(
    db: Session, ledger: Ledger, user: User, records: list[SourceRecord],
) -> dict:
    """Stage a whole ledger. The caller holds its write lock and owns the commit."""
    if ledger.user_id != user.id or ledger.currency != "CNY":
        raise QianJiTargetConflict("expected a personally owned CNY ledger")

    existing = {
        row.source_key: row for row in db.scalars(select(QianJiMigrationRecord).where(
            QianJiMigrationRecord.ledger_id == ledger.id,
        ))
    }
    plan = plan_qianji_ledger(records)
    previous = snapshot_builder.build(db, ledger)
    snapshot = {**previous, "items": []}
    new_items = []
    actor = _payload_with_actor({}, user)
    accounts = defaultdict(list)
    for account in snapshot["accounts"]:
        accounts[account["name"].strip().casefold()].append(account)
    categories = {
        (row["name"], row["kind"]): row["syncId"]
        for row in snapshot["categories"]
        if not row.get("parentSyncId") and not row.get("parentName")
    }

    def resolve_account(source_id: int | None) -> dict:
        nonlocal snapshot
        name = f"钱迹账户-{source_id}" if source_id is not None else "钱迹迁移清算"
        key = name.casefold()
        matches = accounts[key]
        if matches:
            account, *duplicates = matches
            if duplicates or (account.get("currency") or "CNY").upper() != "CNY":
                raise QianJiTargetConflict(f"account cannot be matched: {name}")
            if source_id is None and not account.get("excludeFromTotal"):
                raise QianJiTargetConflict(f"clearing account name already in use: {name}")
            return account
        snapshot, _ = create_account(snapshot, {
            **actor, "name": name, "currency": "CNY", "account_type": "other",
            "hidden": source_id is None, "exclude_from_total": source_id is None,
        })
        account = snapshot["accounts"][-1]
        accounts[key].append(account)
        return account

    new = Counter()
    for entry in sorted(plan, key=lambda item: item.settlement is not None):
        source = entry.source
        # Decimal is preserved as text so a source amount stays exact in the archive.
        raw = json.loads(json.dumps(source.raw, default=str))
        previous_entry = existing.get(source.key)
        if previous_entry is not None:
            if previous_entry.raw != raw:
                raise QianJiTargetConflict("an already imported source ID has different data")
            continue
        tx_id = None
        if entry.disposition != "history":
            payload = {
                **actor,
                "happened_at": source.happened_at.isoformat(),
                "currency_code": "CNY",
                "note": source.raw.get("remark"),
            }
            financial = {}
            if source.kind in {"Transfer", "Repayment", "Lent Out", "Debt", "Collection"}:
                sender = resolve_account(entry.debit_account)
                recipient = resolve_account(entry.credit_account)
                payload.update(
                    tx_type="transfer", amount=entry.credit / 100,
                    from_account_id=sender["syncId"], from_account_name=sender["name"],
                    to_account_id=recipient["syncId"], to_account_name=recipient["name"],
                )
                financial.update(
                    fee_minor=source.fee, discount_minor=source.discount,
                    fee_mode="deducted" if source.fee else "added",
                    debt_kind=_DEBT_KINDS.get(source.kind),
                )
            else:
                expense = source.kind in {"Spend", "Reimburse"}
                kind = "expense" if expense else "income"
                account = resolve_account(entry.debit_account if expense else entry.credit_account)
                payload.update(
                    tx_type=kind, amount=(entry.debit if expense else entry.credit) / 100,
                    account_id=account["syncId"], account_name=account["name"],
                )
                if expense:
                    financial.update(
                        reimbursable=source.kind == "Reimburse",
                        discount_minor=source.discount,
                    )
                if entry.settlement is not None:
                    origin = existing.get(source.original_key)
                    if origin is None or origin.tx_id is None:
                        raise QianJiTargetConflict("cannot post a linked receipt without its expense")
                    financial.update(
                        settlement_kind="refund" if source.kind == "Refund" else "reimbursement_receipt",
                        original_transaction_id=origin.tx_id,
                    )
                else:
                    category = source.raw.get("category")
                    if isinstance(category, str) and category.strip():
                        category = category.strip()
                        if (category, kind) not in categories:
                            snapshot, category_id = create_category(snapshot, {
                                **actor, "name": category, "kind": kind, "level": 1,
                            })
                            categories[(category, kind)] = category_id
                        payload["category_id"] = categories[(category, kind)]
                if not expense and source.kind in {"Refund", "Reimburse record"} and not financial:
                    payload.update(exclude_from_stats=True, exclude_from_budget=True)
            if financial:
                payload["financial_details"] = financial
            transaction, tx_id = create_transaction({"currency": ledger.currency}, payload)
            new_items.append(transaction["items"][0])

        archive = QianJiMigrationRecord(
            ledger_id=ledger.id, source_key=source.key, source_kind=source.kind,
            disposition=entry.disposition, tx_id=tx_id, raw=raw,
        )
        db.add(archive)
        existing[source.key] = archive
        new[entry.disposition] += 1

    cursor = snapshot_builder.latest_change_id(db, ledger.id)
    if new:
        changes = _emit_entity_diffs(
            db, ledger=ledger, current_user=user, device_id="qianji-import",
            prev=previous, next_snapshot={**snapshot, "items": [*previous["items"], *new_items]},
            now=datetime.now(timezone.utc),
        )
        cursor = max(changes, default=cursor)
        db.add(AuditLog(
            user_id=user.id, ledger_id=ledger.id, action="qianji_migration",
            metadata_json=dict(new),
        ))
    return {
        "ledger_id": ledger.external_id,
        "created": new["ready"] + new["clearing"],
        "clearing": new["clearing"],
        "history": new["history"],
        "already_processed": len(plan) - new.total(),
        "new_change_id": cursor,
    }
