"""Atomic category/tag edits over a bounded, versioned selection."""
from typing import Literal

from fastapi import APIRouter, Depends, Header, HTTPException, Request
from pydantic import BaseModel, ConfigDict, Field
from sqlalchemy import select
from sqlalchemy.orm import Session
from starlette.concurrency import run_in_threadpool

from ...database import get_db
from ...deps import get_current_user
from ...models import ReadTxProjection, User, UserCategoryProjection, UserTagProjection
from ...schemas import WriteCommitMeta
from ...snapshot_mutator import _split_tags, update_transaction
from ._shared import (
    _WRITE_RESPONSES, _WRITE_SCOPE_DEP,
    _commit_write, _payload_with_actor, _projection_row_to_tx_dict,
)
from ._transaction_batch import prepare_batch_write

router = APIRouter()


class BatchEdit(BaseModel):
    model_config = ConfigDict(extra="forbid")
    expected_revisions: dict[str, int] = Field(min_length=1, max_length=200)
    base_change_id: int = 0
    mode: Literal["append", "remove", "replace", "category"]
    tag_ids: list[str] = Field(default_factory=list, max_length=100)
    category_id: str | None = None


@router.post("/ledgers/{ledger_id}/transactions/batch/edit",
             response_model=WriteCommitMeta, responses=_WRITE_RESPONSES)
async def edit_batch(
    ledger_id: str,
    req: BatchEdit,
    request: Request,
    idempotency_key: str | None = Header(default=None, alias="Idempotency-Key"),
    device_id: str = Header(default="web-console", alias="X-Device-ID"),
    _scopes: set[str] = Depends(_WRITE_SCOPE_DEP),
    current_user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
) -> WriteCommitMeta:
    payload = req.model_dump(mode="json")
    ledger, replay = await run_in_threadpool(
        prepare_batch_write, db, current_user, ledger_id, request, payload, device_id, idempotency_key,
    )
    if replay:
        return replay
    if req.mode == "category":
        if not req.category_id or req.tag_ids:
            raise HTTPException(422, "Expected one category")
    elif req.category_id or (req.mode != "replace" and not req.tag_ids):
        raise HTTPException(422, "Expected tags")

    def prepare(_now):
        # Inside the same ledger lock as the diff. No partial writes on failure.
        rows = db.scalars(select(ReadTxProjection).where(
            ReadTxProjection.ledger_id == ledger.id,
            ReadTxProjection.sync_id.in_(req.expected_revisions),
        ).execution_options(populate_existing=True)).all()
        if len(rows) != len(req.expected_revisions) or any(
            row.source_change_id != req.expected_revisions[row.sync_id] for row in rows
        ):
            raise HTTPException(409, "REVISION_CONFLICT: selection changed")
        return {"items": [_projection_row_to_tx_dict(row) for row in rows]}, []

    def mutate(snapshot):
        category = None
        if req.mode == "category":
            category = db.get(UserCategoryProjection, (ledger.user_id, req.category_id))
            if not category or category.kind not in ("income", "expense"):
                raise ValueError("Unknown category")
        tags = {tag.sync_id: tag.name for tag in db.scalars(select(UserTagProjection).where(
            UserTagProjection.user_id == ledger.user_id,
            UserTagProjection.sync_id.in_(req.tag_ids),
        ))} if req.tag_ids else {}
        if set(tags) != set(req.tag_ids) or not all(tags.values()):
            raise ValueError("Unknown tag")
        for index, row in enumerate(snapshot["items"]):
            if category:
                details = row.get("financialDetails") or {}
                if category.kind != row["type"] or details.get("splits") or details.get("settlement_kind"):
                    raise ValueError("Incompatible transaction category")
                patch = dict(category_id=category.sync_id, category_kind=category.kind, category_name=category.name)
            else:
                # Legacy rows can have tag names without IDs. Preserve both
                # representations even when they have different lengths.
                ids = row.get("tagIds", [])
                names = _split_tags(row.get("tags"))
                if req.mode == "replace":
                    ids, names = [], []
                if req.mode == "remove":
                    ids = [key for key in ids if key not in tags]
                    names = [name for name in names if name not in tags.values()]
                else:
                    ids = list(dict.fromkeys([*ids, *req.tag_ids]))
                    names = list(dict.fromkeys([*names, *(tags[key] for key in req.tag_ids)]))
                patch = dict(tags=names, tag_ids=ids)
            result = update_transaction(
                {"items": [row]}, row["syncId"], _payload_with_actor(patch, current_user, ledger=ledger),
            )
            snapshot["items"][index] = result["items"][0]
        return snapshot, None

    return await _commit_write(
        request=request, db=db, current_user=current_user, ledger=ledger,
        base_change_id=req.base_change_id, request_payload=payload,
        idempotency_key=idempotency_key, device_id=device_id, audit_action="web_tx_batch_edit",
        mutate=mutate, prepare_snapshot=prepare,
    )
