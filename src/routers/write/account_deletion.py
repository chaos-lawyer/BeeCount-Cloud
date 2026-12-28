"""Review and resolve account references across the owner's active ledgers."""

from __future__ import annotations

from collections import defaultdict
from dataclasses import dataclass
from datetime import datetime
from typing import Literal

from fastapi import HTTPException
from pydantic import BaseModel, ConfigDict, Field, model_validator
from sqlalchemy import and_, or_, select
from sqlalchemy.orm import Session

from ...concurrency import lock_ledger_for_materialize
from ...models import Ledger, ReadTxProjection, User, UserAccountProjection
from ...projection import resolve_account_sync_id_by_name
from ...schemas import WriteBaseRequest
from ...services.settlements import SettlementConflict
from ...snapshot_builder import _to_iso_utc
from ..read._shared import _is_ledger_deleted
from ._shared import _diff_entity_list, _projection_row_to_tx_dict

Side = Literal["account", "from", "to", "both"]


class AccountResolution(BaseModel):
    model_config = ConfigDict(extra="forbid")
    ledger_id: str = Field(min_length=1, max_length=128)
    tx_id: str = Field(min_length=1, max_length=255)
    expected_revision: int = Field(ge=0)
    action: Literal["move", "delete"]
    target_account_id: str | None = Field(default=None, min_length=1, max_length=255)
    target_revision: int | None = Field(default=None, ge=0)

    @model_validator(mode="after")
    def check_action(self) -> AccountResolution:
        if (self.action == "move") != (self.target_account_id is not None):
            raise ValueError("Only moves require a target account")
        if (self.action == "move") != (self.target_revision is not None):
            raise ValueError("Only moves require a target revision")
        return self


class DeleteAccountRequest(WriteBaseRequest):
    model_config = ConfigDict(extra="forbid")
    expected_revision: int | None = Field(default=None, ge=0)
    decisions: list[AccountResolution] | None = None


class Destination(BaseModel):
    id: str
    name: str
    revision: int


class LinkedTransaction(BaseModel):
    ledger_id: str
    ledger_name: str
    tx_id: str
    revision: int
    happened_at: str
    tx_type: str
    amount: float
    currency: str
    category: str | None
    note: str | None
    side: Side
    can_move: bool
    other_account_id: str | None
    other_account_name: str | None


class DeletionPreview(BaseModel):
    account_id: str
    name: str
    currency: str
    revision: int
    targets: list[Destination]
    transactions: list[LinkedTransaction]


def _conflict(code: str) -> HTTPException:
    return HTTPException(409, detail={"message": code, "error_code": code})


def _currency(account: UserAccountProjection) -> str:
    return (account.currency or "CNY").upper()


@dataclass
class Link:
    ledger: Ledger
    row: ReadTxProjection
    side: Side
    other_id: str | None = None
    other_name: str | None = None

    def can_move(self, currency: str) -> bool:
        if self.row.currency_code and self.row.currency_code.upper() != currency:
            return False
        if self.side == "account":
            return True
        if self.side == "both" or not (self.other_id or self.other_name):
            return False
        # The debt side of a repayment is fixed by the linked principal.
        details = self.row.financial_details or {}
        return not (
            details.get("debt_origin_id")
            and (
                (details.get("debt_kind") == "repay" and self.side == "to")
                or (details.get("debt_kind") == "collect" and self.side == "from")
            )
        )

    def preview(self, currency: str) -> LinkedTransaction:
        tx = self.row
        return LinkedTransaction(
            ledger_id=self.ledger.external_id,
            ledger_name=self.ledger.name or self.ledger.external_id,
            tx_id=tx.sync_id,
            revision=tx.source_change_id,
            happened_at=_to_iso_utc(tx.happened_at),
            tx_type=tx.tx_type,
            amount=tx.amount,
            currency=tx.currency_code or currency,
            can_move=self.can_move(currency),
            category=tx.category_name,
            note=tx.note,
            side=self.side,
            other_account_id=self.other_id,
            other_account_name=self.other_name,
        )


def _references(
    db: Session, owner: str, account_id: str
) -> tuple[UserAccountProjection, list[Link], dict[str, Destination]]:
    account = db.get(UserAccountProjection, (owner, account_id), populate_existing=True)
    if account is None:
        raise HTTPException(404, "Account not found")
    # ID is authoritative. Only legacy rows without an ID are matched by name.
    tx = ReadTxProjection

    def matches(key, name):
        if not account.name:
            return key == account_id
        return or_(key == account_id, and_(or_(key.is_(None), key == ""), name == account.name))

    main = matches(tx.account_sync_id, tx.account_name)
    outgoing = matches(tx.from_account_sync_id, tx.from_account_name)
    incoming = matches(tx.to_account_sync_id, tx.to_account_name)
    query = (
        select(tx, Ledger, outgoing, incoming)
        .join(Ledger, tx.ledger_id == Ledger.id)
        .where(
            Ledger.user_id == owner,
            or_(
                and_(tx.tx_type != "transfer", main),
                and_(tx.tx_type == "transfer", or_(outgoing, incoming)),
            ),
        )
        .order_by(tx.happened_at.desc(), tx.tx_index.desc(), tx.ledger_id, tx.sync_id)
        .execution_options(populate_existing=True)
    )
    links: list[Link] = []
    active: dict[str, bool] = {}
    uses_name = False
    for row, ledger, sent, received in db.execute(query):
        if ledger.id not in active:
            active[ledger.id] = not _is_ledger_deleted(db, ledger_id=ledger.id)
        if not active[ledger.id]:
            continue
        if row.tx_type != "transfer":
            uses_name |= not row.account_sync_id
            links.append(Link(ledger, row, "account"))
            continue
        uses_name |= bool(
            (sent and not row.from_account_sync_id) or (received and not row.to_account_sync_id)
        )
        if sent and received:
            links.append(Link(ledger, row, "both"))
        elif sent:
            links.append(Link(ledger, row, "from", row.to_account_sync_id, row.to_account_name))
        else:
            links.append(Link(ledger, row, "to", row.from_account_sync_id, row.from_account_name))

    # A name-only link must resolve to this exact account. Recheck during
    # submission as a second account may have appeared since the preview.
    if (
        uses_name
        and resolve_account_sync_id_by_name(db, user_id=owner, name=account.name) != account_id
    ):
        raise _conflict("ACCOUNT_DELETION_AMBIGUOUS")

    targets = {}
    if links:
        for key, name, currency, rev in db.execute(
            select(
                UserAccountProjection.sync_id,
                UserAccountProjection.name,
                UserAccountProjection.currency,
                UserAccountProjection.source_change_id,
            )
            .where(
                UserAccountProjection.user_id == owner,
                UserAccountProjection.sync_id != account_id,
                UserAccountProjection.hidden.is_(False),
            )
            .order_by(UserAccountProjection.name, UserAccountProjection.sync_id)
        ):
            if name and (currency or "CNY").upper() == _currency(account):
                targets[key] = Destination(id=key, name=name, revision=rev)
    return account, links, targets


def preview_deletion(db: Session, owner: str, account_id: str) -> DeletionPreview:
    account, links, targets = _references(db, owner, account_id)
    return DeletionPreview(
        account_id=account_id,
        name=account.name or account_id,
        currency=_currency(account),
        revision=account.source_change_id,
        targets=list(targets.values()),
        transactions=[link.preview(_currency(account)) for link in links],
    )


def stage_account_deletion(
    db: Session,
    user: User,
    ledger: Ledger,
    account_id: str,
    req: DeleteAccountRequest,
    device_id: str,
    now: datetime,
) -> tuple[dict, list[tuple[str, str, int]]]:
    """Caller holds the sync writer lock. Validate the whole plan before applying any part."""
    if ledger.user_id != user.id or _is_ledger_deleted(db, ledger_id=ledger.id):
        raise HTTPException(404, "Ledger not found")
    account, links, targets = _references(db, user.id, account_id)
    if req.expected_revision is not None and req.expected_revision != account.source_change_id:
        raise _conflict("ACCOUNT_DELETION_CHANGED")
    if links and req.decisions is None:
        raise HTTPException(400, "write validation failed: account has linked transactions")
    decisions = req.decisions or []
    plan = {(item.ledger_id, item.tx_id): item for item in decisions}
    if (
        len(plan) != len(decisions)
        or len(plan) != len(links)
        or (links and req.expected_revision is None)
    ):
        raise _conflict("ACCOUNT_DELETION_CHANGED")

    grouped: dict[str, list[tuple[Link, Destination | None]]] = defaultdict(list)
    for link in links:
        choice = plan.get((link.ledger.external_id, link.row.sync_id))
        if choice is None or choice.expected_revision != link.row.source_change_id:
            raise _conflict("ACCOUNT_DELETION_CHANGED")
        target = None
        if choice.action == "move":
            target = targets.get(choice.target_account_id)
            if target is None or target.revision != choice.target_revision:
                raise _conflict("ACCOUNT_DELETION_CHANGED")
            if not link.can_move(_currency(account)) or (
                target.id == link.other_id if link.other_id else target.name == link.other_name
            ):
                raise _conflict("ACCOUNT_DELETION_SELF_TRANSFER")
        grouped[link.ledger.id].append((link, target))

    broadcasts = []
    for key in sorted(grouped):
        book = grouped[key][0][0].ledger
        if key != ledger.id:
            lock_ledger_for_materialize(db, key)
        deleted, before, after = [], [], []
        for link, target in grouped[key]:
            item = _projection_row_to_tx_dict(link.row)
            if target is None:
                deleted.append(item)
            else:
                prefix = {"account": "account", "from": "fromAccount", "to": "toAccount"}[link.side]
                before.append(item)
                after.append(
                    {
                        **item,
                        prefix + "Id": target.id,
                        prefix + "Name": target.name,
                        "updatedByUserId": user.id,
                    }
                )
        # Remove dependent receipts/payments first. Existing projection checks reject
        # deleting a parent if any retained receipt or debt payment still needs it.
        deleted.sort(
            key=lambda item: (
                not bool(
                    (item.get("financialDetails") or {}).get("original_transaction_id")
                    or (item.get("financialDetails") or {}).get("debt_origin_id")
                )
            )
        )
        emitted = []
        try:
            _diff_entity_list(db, book, user, device_id, now, deleted, [], "transaction", emitted)
            _diff_entity_list(db, book, user, device_id, now, before, after, "transaction", emitted)
        except SettlementConflict as exc:
            raise _conflict("ACCOUNT_DELETION_DEPENDENCY") from exc
        if key != ledger.id and emitted:
            broadcasts.append((key, book.external_id, emitted[-1]))
    # The complete cross-ledger set is resolved. Only the user-scoped account
    # deletion remains for the shared diff, audit, commit and broadcast path.
    return {"accounts": [{"syncId": account_id, "name": account.name}]}, broadcasts
