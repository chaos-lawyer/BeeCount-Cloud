"""Page reimbursements as display groups without changing the underlying cash rows."""

import base64
import json
from collections.abc import Sequence
from datetime import datetime, timezone
from itertools import islice
from typing import Any

from sqlalchemy import Select, and_, case, func, or_, select, tuple_
from sqlalchemy.orm import Session

from ...models import Ledger, UserAccountProjection
from ...models import ReadTxProjection as Tx
from ...read_cache import read_result_cache
from ...schemas import SettlementOriginalOut, SettlementTotalsOut
from ...services.financial_details import posted_minor
from ...services.settlements import settlement_excess_column

Key = tuple[str, str]


def encode_tx_cursor(row: Tx) -> str:
    dt = row.happened_at
    iso = (dt if dt.tzinfo else dt.replace(tzinfo=timezone.utc)).isoformat()
    payload = json.dumps([iso, int(row.tx_index or 0), row.ledger_id, row.sync_id], separators=(",", ":"))
    return base64.urlsafe_b64encode(payload.encode("utf-8")).decode("ascii")


def decode_tx_cursor(cursor: str) -> tuple[datetime, int, str, str] | None:
    try:
        raw = base64.urlsafe_b64decode(cursor.encode("ascii")).decode("utf-8")
        parsed = json.loads(raw)
        if not isinstance(parsed, list) or len(parsed) != 4:
            return None
        dt = datetime.fromisoformat(str(parsed[0]).replace("Z", "+00:00"))
        if dt.tzinfo is None:
            dt = dt.replace(tzinfo=timezone.utc)
        return dt, int(parsed[1]), str(parsed[2]), str(parsed[3])
    except Exception:
        return None


def _chunks(values):
    remaining = iter(values)
    while chunk := list(islice(remaining, 400)):
        yield chunk


def _missing_name(name: str | None) -> bool:
    return not name or name.strip() in ("", "-", "—")


def _account_lookup(
    db: Session, owner_by_ledger: dict[str, str], rows: Sequence[Tx], originals: dict[Key, str]
):
    # 旧导入可能只写了 ID。共享账本按账本所有者查找，不能用登录人或交易创建人。
    needed = {(owner_by_ledger[lid], sid) for (lid, _), sid in originals.items()}
    for row in rows:
        # A historical transfer may already have a name but still need the
        # current receiving account type for the read-only repayment label.
        if row.tx_type == "transfer" and row.to_account_sync_id:
            needed.add((owner_by_ledger[row.ledger_id], row.to_account_sync_id))
        for sid, name in (
            (row.account_sync_id, row.account_name),
            (row.from_account_sync_id, row.from_account_name),
            (row.to_account_sync_id, row.to_account_name),
        ):
            if sid and _missing_name(name):
                needed.add((owner_by_ledger[row.ledger_id], sid))

    account = UserAccountProjection
    names: dict[Key, str] = {}
    types: dict[Key, str | None] = {}
    for keys in _chunks(needed):
        query = select(account.user_id, account.sync_id, account.name, account.account_type).where(
            tuple_(account.user_id, account.sync_id).in_(keys)
        )
        for owner, sid, name, kind in db.execute(query):
            types[owner, sid] = kind
            if name and not _missing_name(name):
                names[owner, sid] = name

    def resolve(ledger_id: str, sid: str | None, stored: str | None) -> str | None:
        if not sid or not _missing_name(stored):
            return stored
        return names.get((owner_by_ledger[ledger_id], sid), stored)

    def account_type(ledger_id: str, sid: str | None) -> str | None:
        return types.get((owner_by_ledger[ledger_id], sid)) if sid else None

    return resolve, account_type


def receipt_excess(db: Session, rows: Sequence[Tx]) -> dict[Key, float]:
    """Use the same ledger-scoped excess as analytics, even for grouped or paged receipts."""
    receipts = {(r.ledger_id, r.sync_id) for r in rows if r.settlement_origin_id}
    amounts: dict[Key, float] = {}
    for keys in _chunks(receipts):
        query = select(Tx.ledger_id, Tx.sync_id, settlement_excess_column()).where(
            tuple_(Tx.ledger_id, Tx.sync_id).in_(keys), Tx.settlement_origin_id.is_not(None)
        )
        for ledger_id, sync_id, excess in db.execute(query):
            amounts[ledger_id, sync_id] = excess
    return amounts


def transaction_links(db: Session, rows: Sequence[Tx], owner_by_ledger: dict[str, str]):
    """Resolve account names and settlements, including originals outside this page."""
    origins: dict[Key, SettlementOriginalOut] = {}
    missing_original_accounts: dict[Key, str] = {}
    totals: dict[Key, SettlementTotalsOut] = {}
    parents = {(r.ledger_id, r.settlement_origin_id) for r in rows if r.settlement_origin_id}
    for keys in _chunks(parents):
        columns = (
            Tx.ledger_id,
            Tx.sync_id,
            Tx.amount,
            Tx.happened_at,
            Tx.category_name,
            Tx.account_sync_id,
            Tx.account_name,
            Tx.note,
            Tx.currency_code,
        )
        for tx in db.execute(
            select(*columns).where(
                tuple_(Tx.ledger_id, Tx.sync_id).in_(keys), Tx.tx_type == "expense"
            )
        ):
            dt = tx.happened_at
            if tx.account_sync_id and _missing_name(tx.account_name):
                missing_original_accounts[tx.ledger_id, tx.sync_id] = tx.account_sync_id
            origins[tx.ledger_id, tx.sync_id] = SettlementOriginalOut(
                id=tx.sync_id,
                amount=tx.amount,
                happened_at=dt if dt.tzinfo else dt.replace(tzinfo=timezone.utc),
                category_name=tx.category_name,
                account_name=tx.account_name,
                note=tx.note,
                currency_code=tx.currency_code,
            )

    expenses = {(r.ledger_id, r.sync_id) for r in rows if r.tx_type == "expense"}
    for keys in _chunks(expenses):
        receipts = select(
            Tx.ledger_id,
            Tx.settlement_origin_id,
            Tx.amount,
            Tx.financial_details["settlement_kind"].as_string(),
        ).where(
            tuple_(Tx.ledger_id, Tx.settlement_origin_id).in_(keys),
            Tx.settlement_origin_id.is_not(None),
        )
        for book, original, amount, kind in db.execute(receipts):
            summary = totals.setdefault((book, original), SettlementTotalsOut())
            if kind == "refund":
                summary.refund_minor += posted_minor(amount)
            elif kind == "reimbursement_receipt":
                summary.reimbursement_minor += posted_minor(amount)
    account_name, account_type = _account_lookup(db, owner_by_ledger, rows, missing_original_accounts)
    for key, sid in missing_original_accounts.items():
        origin = origins[key]
        origin.account_name = account_name(key[0], sid, origin.account_name)
    return origins, totals, account_name, account_type


def _members(db: Session, query: Select):
    # Work on matching receipts only. New settlements have a stable batch ID.
    # For older imports require the same payee account, second and currency,
    # and never infer a group if the same expense occurs more than once.
    batch = Tx.financial_details["reimbursement_batch_id"].as_string()
    second = (
        func.date_trunc("second", Tx.happened_at)
        if db.get_bind().dialect.name == "postgresql"
        else func.substr(Tx.happened_at, 1, 19)
    )
    candidates = (
        query.join(Ledger, Ledger.id == Tx.ledger_id)
        .where(
            Tx.settlement_origin_id.is_not(None),
            Tx.financial_details["settlement_kind"].as_string() == "reimbursement_receipt",
            or_(batch.is_not(None), Tx.account_sync_id.is_not(None)),
        )
        .with_only_columns(
            Tx.ledger_id,
            Tx.sync_id,
            Tx.happened_at,
            Tx.tx_index,
            Tx.settlement_origin_id,
            func.upper(func.coalesce(Tx.currency_code, Ledger.currency)).label("currency"),
            batch.label("batch"),
            case((batch.is_(None), Tx.account_sync_id)).label("legacy_account"),
            case((batch.is_(None), second)).label("legacy_time"),
        )
        .cte("receipts")
    )
    c = candidates.c
    partition = (c.ledger_id, c.currency, c.batch, c.legacy_account, c.legacy_time)
    ranked = select(
        c.ledger_id,
        c.sync_id,
        c.batch,
        func.first_value(c.sync_id)
        .over(
            partition_by=partition,
            order_by=(c.happened_at.desc(), c.tx_index.desc(), c.sync_id.desc()),
        )
        .label("leader"),
        func.count().over(partition_by=(*partition, c.settlement_origin_id)).label("copies"),
    ).cte("ranked")
    r = ranked.c
    grouped = select(
        r.ledger_id,
        r.sync_id,
        r.leader,
        r.batch,
        func.max(r.copies).over(partition_by=(r.ledger_id, r.leader)).label("max_copies"),
    ).cte("grouped")
    g = grouped.c
    return (
        select(g.ledger_id, g.sync_id, g.leader)
        .where(
            g.sync_id != g.leader,
            or_(g.batch.is_not(None), g.max_copies == 1),
        )
        .cte("members")
    )


def transaction_page(
    db: Session,
    query: Select,
    *,
    grouped: bool,
    offset: int,
    limit: int,
    cursor: str | None = None,
    total_cache_key: Any = None,
):
    order = (Tx.happened_at.desc(), Tx.tx_index.desc(), Tx.ledger_id, Tx.sync_id.desc())
    # 快路径:先走 ix_read_tx_settlement_origin 索引判定是否存在报销到账行。
    # 绝大多数查询不包含报销到账,跳过 4 层 CTE + EXCEPT 可保持主查询直接走时间索引分页。
    has_reimbursement_receipts = False
    if grouped:
        has_reimbursement_receipts = (
            db.scalar(
                query.where(
                    Tx.settlement_origin_id.is_not(None),
                    Tx.financial_details["settlement_kind"].as_string() == "reimbursement_receipt",
                )
                .with_only_columns(Tx.sync_id)
                .limit(1)
            )
            is not None
        )
    members = _members(db, query) if has_reimbursement_receipts else None
    if members is not None:
        # Subtract membership as a set before pagination. A left anti-join
        # can make SQLite rescan every grouped receipt for each transaction.
        m = members.c
        visible_keys = (
            query.with_only_columns(Tx.ledger_id, Tx.sync_id)
            .except_(select(m.ledger_id, m.sync_id))
            .cte("visible_transactions")
        )
        visible_columns = visible_keys.c
        total_query = select(func.count()).select_from(visible_keys)
        query = select(Tx).join(
            visible_keys,
            and_(Tx.ledger_id == visible_columns.ledger_id, Tx.sync_id == visible_columns.sync_id),
        )
    else:
        total_query = query.with_only_columns(func.count(), maintain_column_froms=True)

    if total_cache_key is not None:
        total = read_result_cache.get_or_compute(
            total_cache_key, lambda: int(db.scalar(total_query) or 0)
        )
    else:
        total = int(db.scalar(total_query) or 0)

    parsed_cursor = decode_tx_cursor(cursor) if cursor else None
    if parsed_cursor is not None:
        c_time, c_idx, c_lid, c_sid = parsed_cursor
        paged_query = query.where(
            or_(
                Tx.happened_at < c_time,
                and_(
                    Tx.happened_at == c_time,
                    or_(
                        Tx.tx_index < c_idx,
                        and_(
                            Tx.tx_index == c_idx,
                            or_(
                                Tx.ledger_id > c_lid,
                                and_(Tx.ledger_id == c_lid, Tx.sync_id < c_sid),
                            ),
                        ),
                    ),
                ),
            )
        ).order_by(*order).limit(limit)
    else:
        paged_query = query.order_by(*order).offset(offset).limit(limit)

    rows = list(db.scalars(paged_query))
    visible = len(rows)
    next_cursor = (
        encode_tx_cursor(rows[visible - 1])
        if visible == limit and visible > 0
        else None
    )
    groups: dict[Key, list[int]] = {}
    if members is not None:
        m = members.c
        leaders = {
            (t.ledger_id, t.sync_id)
            for t in rows
            if (t.financial_details or {}).get("settlement_kind") == "reimbursement_receipt"
        }
        for keys in _chunks(leaders):
            children = (
                select(Tx, m.leader)
                .join(members, and_(Tx.ledger_id == m.ledger_id, Tx.sync_id == m.sync_id))
                .where(tuple_(m.ledger_id, m.leader).in_(keys))
                .order_by(*order)
            )
            for tx, leader in db.execute(children):
                groups.setdefault((tx.ledger_id, leader), []).append(len(rows))
                rows.append(tx)
    return rows, total, visible, groups, next_cursor
