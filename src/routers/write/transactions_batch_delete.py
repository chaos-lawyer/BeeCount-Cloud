"""POST /api/v1/write/ledgers/{ledger_id}/transactions/batch/delete — 批量删除交易。

在账本写锁内复核整份清单，任一笔已变化、已被删、有关联回款或不可修改时，
不写入任何删除事件。原有客户端可省略版本，但同样不会部分删除。
"""
from __future__ import annotations

import logging
from datetime import datetime, timedelta, timezone
from typing import Literal

from fastapi import APIRouter, Depends, Header, HTTPException, Request
from pydantic import BaseModel, Field
from sqlalchemy.exc import IntegrityError
from sqlalchemy.orm import Session
from starlette.concurrency import run_in_threadpool

from ... import snapshot_builder
from ...config import get_settings
from ...database import get_db
from ...deps import get_current_user
from sqlalchemy import select

from ...models import AuditLog, ReadTxProjection, SyncPushIdempotency, User
from ...snapshot_mutator import _assert_actor_can_modify
from ._shared import (
    _WRITE_RESPONSES,
    _WRITE_SCOPE_DEP,
    _emit_entity_diffs,
    _hash_request,
    _payload_with_actor,
)
from ._transaction_batch import prepare_batch_write

logger = logging.getLogger(__name__)
router = APIRouter()


class BatchTxDeleteRequest(BaseModel):
    tx_ids: list[str] = Field(..., min_length=1, max_length=200)
    base_change_id: int = 0
    expected_revisions: dict[str, int] | None = Field(default=None, max_length=200)


class BatchTxFailure(BaseModel):
    tx_id: str
    reason: Literal["not_found", "permission_denied", "conflict"]
    message: str | None = None


class BatchTxDeleteResponse(BaseModel):
    ledger_id: str
    base_change_id: int
    new_change_id: int
    server_timestamp: datetime
    deleted_tx_ids: list[str] = Field(default_factory=list)
    failed: list[BatchTxFailure] = Field(default_factory=list)


@router.post(
    "/ledgers/{ledger_id}/transactions/batch/delete",
    response_model=BatchTxDeleteResponse,
    responses=_WRITE_RESPONSES,
)
async def delete_tx_batch(
    ledger_id: str,
    req: BatchTxDeleteRequest,
    request: Request,
    idempotency_key: str | None = Header(default=None, alias="Idempotency-Key"),
    device_id: str = Header(default="web-console", alias="X-Device-ID"),
    _scopes: set[str] = Depends(_WRITE_SCOPE_DEP),
    current_user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
) -> BatchTxDeleteResponse:
    payload_for_ide = req.model_dump(mode="json", exclude_none=True)
    ledger, replay = await run_in_threadpool(
        prepare_batch_write, db, current_user, ledger_id, request, payload_for_ide, device_id, idempotency_key,
    )
    request_hash = _hash_request(request.method, request.url.path, payload_for_ide)

    def original_response() -> BatchTxDeleteResponse | None:
        # Keep the original successes and failures, including a zero-delete
        # conflict. WriteCommitMeta alone cannot represent either list.
        row = db.scalar(select(SyncPushIdempotency).where(
            SyncPushIdempotency.user_id == current_user.id,
            SyncPushIdempotency.device_id == device_id,
            SyncPushIdempotency.idempotency_key == idempotency_key,
        ).execution_options(populate_existing=True))
        if row is None:
            return None
        if row.request_hash != request_hash:
            raise HTTPException(409, "Idempotency key reused with different payload")
        return BatchTxDeleteResponse.model_validate(row.response_json)

    if replay:
        original = original_response()
        if original is None:
            raise HTTPException(409, "Missing batch result")
        return original

    if get_settings().strict_base_change_id:
        latest = snapshot_builder.latest_change_id(db, ledger.id)
        if req.base_change_id != latest:
            raise HTTPException(409, {"message": "Write conflict", "latest_change_id": latest})

    unique_ids = list(dict.fromkeys(req.tx_ids))
    if any(not key.strip() for key in unique_ids) or (
        req.expected_revisions is not None and set(req.expected_revisions) != set(unique_ids)
    ):
        raise HTTPException(status_code=422, detail="Invalid transaction selection")

    # Bound work by selection size, not ledger history. Deletion diffs only
    # need sync IDs. Load creator and revision in the same locked read.
    rows = {
        row.sync_id: row for row in db.execute(
            select(ReadTxProjection.sync_id, ReadTxProjection.created_by_user_id,
                   ReadTxProjection.source_change_id).where(
                ReadTxProjection.ledger_id == ledger.id,
                ReadTxProjection.sync_id.in_(unique_ids),
            )
        )
    }
    linked = set(db.scalars(
        select(ReadTxProjection.settlement_origin_id).where(
            ReadTxProjection.ledger_id == ledger.id,
            ReadTxProjection.settlement_origin_id.in_(unique_ids),
        ).distinct()
    ))
    debt_origin = ReadTxProjection.financial_details["debt_origin_id"].as_string()
    linked.update(db.scalars(
        select(debt_origin).where(
            ReadTxProjection.ledger_id == ledger.id, debt_origin.in_(unique_ids),
        ).distinct()
    ))
    failed: list[BatchTxFailure] = []
    delete_payload = _payload_with_actor({}, current_user, ledger=ledger)
    for tx_id in unique_ids:
        row = rows.get(tx_id)
        if row is None:
            failed.append(BatchTxFailure(tx_id=tx_id, reason="not_found"))
        elif tx_id in linked:
            failed.append(BatchTxFailure(tx_id=tx_id, reason="conflict", message="linked_receipts"))
        elif req.expected_revisions is not None and row.source_change_id != req.expected_revisions[tx_id]:
            failed.append(BatchTxFailure(tx_id=tx_id, reason="conflict", message="revision_changed"))
        else:
            try:
                _assert_actor_can_modify({"createdByUserId": row.created_by_user_id}, delete_payload)
            except PermissionError:
                failed.append(BatchTxFailure(tx_id=tx_id, reason="permission_denied"))

    deleted_ids = [] if failed else unique_ids
    prev_snapshot = {"items": [{"syncId": key} for key in deleted_ids]}
    snapshot: dict = {"items": []}

    # diff + emit changes(只针对实际变更的 items)
    now = datetime.now(timezone.utc)
    if deleted_ids:
        emitted_change_ids = _emit_entity_diffs(
            db,
            ledger=ledger,
            current_user=current_user,
            device_id=device_id,
            prev=prev_snapshot,
            next_snapshot=snapshot,
            now=now,
        )
        new_change_id = max(emitted_change_ids) if emitted_change_ids else (
            snapshot_builder.latest_change_id(db, ledger.id)
        )
    else:
        new_change_id = snapshot_builder.latest_change_id(db, ledger.id)

    db.add(
        AuditLog(
            user_id=current_user.id,
            ledger_id=ledger.id,
            action="web_tx_batch_delete",
            metadata_json={
                "ledgerId": ledger.external_id,
                "baseChangeId": req.base_change_id,
                "newChangeId": new_change_id,
                "deletedCount": len(deleted_ids),
                "deletedIds": deleted_ids,
                "failedCount": len(failed),
                "failedIds": [f.tx_id for f in failed],
            },
        )
    )

    response = BatchTxDeleteResponse(
        ledger_id=ledger.external_id,
        base_change_id=req.base_change_id,
        new_change_id=new_change_id,
        server_timestamp=now,
        deleted_tx_ids=deleted_ids,
        failed=failed,
    )

    if idempotency_key:
        db.add(
            SyncPushIdempotency(
                user_id=current_user.id,
                device_id=device_id,
                idempotency_key=idempotency_key,
                request_hash=request_hash,
                response_json=response.model_dump(mode="json"),
                created_at=now,
                expires_at=now + (timedelta(days=36500) if device_id == "mcp-internal" and (idempotency_key or "").startswith("mcp:") else timedelta(hours=24)),
            )
        )

    try:
        db.commit()
    except IntegrityError:
        db.rollback()
        if idempotency_key:
            original = original_response()
            if original is not None:
                return original
        raise

    logger.info(
        "tx.batch_delete ledger=%s deleted=%d failed=%d change_id=%d device=%s user=%s",
        ledger.external_id, len(deleted_ids), len(failed), new_change_id, device_id, current_user.id,
    )

    if deleted_ids:
        # 共享账本:fan-out 给所有 LedgerMember,Editor 端 mobile 实时收到。
        from ...websocket_manager import broadcast_to_ledger
        await broadcast_to_ledger(
            db=db,
            ws_manager=request.app.state.ws_manager,
            ledger_id=ledger.id,
            payload={
                "type": "sync_change",
                "ledgerId": ledger.external_id,
                "serverCursor": new_change_id,
                "serverTimestamp": now.isoformat(),
            },
        )
    return response
