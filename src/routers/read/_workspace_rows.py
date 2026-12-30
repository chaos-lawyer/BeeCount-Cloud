"""Common projection for workspace transactions and the Web local replica."""

import json
from collections.abc import Sequence
from typing import Any

from sqlalchemy import select
from sqlalchemy.orm import Session

from ...models import Ledger, ReadTxProjection
from ...schemas import WorkspaceTransactionOut
from ._category_hierarchy import load_owner_hierarchies
from ._settlement_rows import transaction_links
from ._shared import _tags_list, _to_utc, _user_info_map


def workspace_transaction_items(
    db: Session,
    rows: Sequence[ReadTxProjection],
    ledgers: list[Ledger],
    ledger_meta: dict[str, tuple[str, str]],
    change_id_by_ledger: dict[str, int],
    owner_map: dict[str, tuple[str, str | None]],
) -> list[WorkspaceTransactionOut]:
    """Build the same ungrouped rows for the workspace and local replica."""
    ledger_internal_ids = [ledger.id for ledger in ledgers]
    # §7 共享账本:per-tx 创建者/编辑者头像 + name 用。从 projection 收集
    # 所有出现过的 user_id,一次查 User + UserProfile,O(N) → O(distinct users)。
    # 必须放 rows 之后(原 commit 顺序错了导致 UnboundLocalError)。
    # 同时把账本 owner 也收进去 — legacy tx(created_by_user_id IS NULL)
    # fallback 走 owner_info[0],owner uid 必须在 user_info_map 里才能映射
    # 回 email/display_name,否则前端 created_by_email 全 null,信息回退到
    # tx 列。
    actor_user_ids: set[str] = set()
    for r in rows:
        cu = r.created_by_user_id
        if cu:
            actor_user_ids.add(cu)
        eu = r.last_edited_by_user_id
        if eu:
            actor_user_ids.add(eu)
    for owner_uid, _owner_email in owner_map.values():
        if owner_uid:
            actor_user_ids.add(owner_uid)
    user_info_map = _user_info_map(db, actor_user_ids)

    owner_by_ledger = {ledger.id: ledger.user_id for ledger in ledgers}
    missing_category_owners = {
        owner_by_ledger[row.ledger_id]
        for row in rows
        if row.category_sync_id and (not row.category_name or not row.category_kind)
    }
    category_hierarchies = load_owner_hierarchies(db, missing_category_owners)

    origins, settlement_totals, account_name, account_type = transaction_links(db, rows, owner_by_ledger)
    receipt_ids = {row.sync_id for row in rows if row.settlement_origin_id}
    excess_by_id = {}
    if receipt_ids:
        from ...services.settlements import settlement_excess_column

        tx = ReadTxProjection
        excess_by_id = {
            (lid, sid): amount
            for lid, sid, amount in db.execute(
                select(tx.ledger_id, tx.sync_id, settlement_excess_column()).where(
                    tx.ledger_id.in_(ledger_internal_ids),
                    tx.sync_id.in_(receipt_ids),
                    tx.settlement_origin_id.is_not(None),
                )
            )
        }
    out_items: list[WorkspaceTransactionOut] = []
    for row in rows:
        led_ext_id, led_name = ledger_meta.get(row.ledger_id, ("", ""))
        change_id = change_id_by_ledger.get(row.ledger_id, 0)
        owner_info = owner_map.get(led_ext_id) or (None, None)
        hierarchy = category_hierarchies.get(owner_by_ledger[row.ledger_id])
        category = hierarchy.by_sync_id.get(row.category_sync_id) if hierarchy else None

        tag_ids: list[str] = []
        if row.tag_sync_ids_json:
            try:
                maybe = json.loads(row.tag_sync_ids_json)
                if isinstance(maybe, list):
                    tag_ids = [str(t) for t in maybe]
            except json.JSONDecodeError:
                tag_ids = []
        attachments: list[dict[str, Any]] | None = None
        if row.attachments_json:
            try:
                maybe_att = json.loads(row.attachments_json)
                if isinstance(maybe_att, list):
                    attachments = maybe_att
            except json.JSONDecodeError:
                attachments = None

        # §7 共享账本:per-tx 创建者 + 编辑者真实值(对齐 projection 的
        # created_by_user_id / last_edited_by_user_id 列)。owner_info 仅作为
        # 回退,projection 没填时用账本所有者。
        creator_uid = row.created_by_user_id or owner_info[0]
        editor_uid = row.last_edited_by_user_id or creator_uid
        creator_info = user_info_map.get(creator_uid or "", (None, None, None, 0))
        editor_info = user_info_map.get(editor_uid or "", creator_info)
        out_items.append(
            WorkspaceTransactionOut(
                id=row.sync_id,
                revision=row.source_change_id,
                settlement_original=origins.get((row.ledger_id, row.settlement_origin_id)),
                settlement_totals=settlement_totals.get((row.ledger_id, row.sync_id)),
                settlement_excess_native=excess_by_id.get((row.ledger_id, row.sync_id)),
                tx_index=row.tx_index,
                tx_type=row.tx_type,
                amount=row.amount,
                happened_at=_to_utc(row.happened_at),
                note=row.note,
                category_name=row.category_name or (category.name if category else None),
                category_kind=row.category_kind or (category.kind if category else None),
                account_name=account_name(row.ledger_id, row.account_sync_id, row.account_name),
                from_account_name=account_name(row.ledger_id, row.from_account_sync_id, row.from_account_name),
                to_account_name=account_name(row.ledger_id, row.to_account_sync_id, row.to_account_name),
                to_account_type=account_type(row.ledger_id, row.to_account_sync_id),
                category_id=row.category_sync_id,
                account_id=row.account_sync_id,
                from_account_id=row.from_account_sync_id,
                to_account_id=row.to_account_sync_id,
                tags=row.tags_csv or None,
                tags_list=_tags_list(row.tags_csv),
                tag_ids=tag_ids,
                attachments=attachments,
                exclude_from_stats=bool(row.exclude_from_stats),
                exclude_from_budget=bool(row.exclude_from_budget),
                financial_details=row.financial_details,
                currency_code=row.currency_code,
                native_amount=row.native_amount,
                last_change_id=change_id,
                ledger_id=led_ext_id,
                ledger_name=led_name,
                created_by_user_id=creator_uid,
                created_by_email=creator_info[0],
                created_by_display_name=creator_info[1],
                created_by_avatar_url=(
                    f"/api/v1/profile/avatar/{creator_uid}?v={creator_info[3]}"
                    if creator_uid and creator_info[2]
                    else None
                ),
                created_by_avatar_version=creator_info[3] if creator_info[2] else None,
                last_edited_by_user_id=editor_uid,
                last_edited_by_email=editor_info[0],
                last_edited_by_display_name=editor_info[1],
                last_edited_by_avatar_url=(
                    f"/api/v1/profile/avatar/{editor_uid}?v={editor_info[3]}"
                    if editor_uid and editor_info[2]
                    else None
                ),
                last_edited_by_avatar_version=editor_info[3] if editor_info[2] else None,
            )
        )
    return out_items
