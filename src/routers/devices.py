from collections import defaultdict
from datetime import datetime, timedelta, timezone
from typing import Literal

from fastapi import APIRouter, Depends, HTTPException, Query, Request
from pydantic import BaseModel
from sqlalchemy import select, update
from sqlalchemy.orm import Session
from starlette.concurrency import run_in_threadpool

from ..concurrency import lock_sqlite_writer
from ..config import get_settings
from ..database import get_db
from ..deps import get_current_user, require_any_scopes, require_scopes
from ..models import Device, DeviceSyncFailure, RefreshToken, User
from ..schemas import DeviceOut
from ..security import SCOPE_APP_WRITE, SCOPE_OPS_WRITE, SCOPE_WEB_READ
from ..services.sync_health import SyncFailureDetail

router = APIRouter()
settings = get_settings()
_DEVICE_SCOPE_DEP = (
    require_any_scopes(SCOPE_OPS_WRITE, SCOPE_APP_WRITE)
    if settings.allow_app_rw_scopes
    else require_scopes(SCOPE_OPS_WRITE)
)


@router.get("", response_model=list[DeviceOut])
def list_devices(
    view: Literal["deduped", "sessions"] = Query(default="deduped"),
    active_within_days: int = Query(default=30, ge=0),
    _scopes: set[str] = Depends(_DEVICE_SCOPE_DEP),
    current_user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
) -> list[DeviceOut]:
    stmt = select(Device).where(
        Device.user_id == current_user.id,
        Device.revoked_at.is_(None),
    )
    if active_within_days > 0:
        cutoff = datetime.now(timezone.utc) - timedelta(days=active_within_days)
        stmt = stmt.where(Device.last_seen_at >= cutoff)
    rows = db.scalars(stmt.order_by(Device.last_seen_at.desc())).all()

    if view == "sessions":
        return [
            DeviceOut(
                id=d.id,
                name=d.name,
                platform=d.platform,
                app_version=d.app_version,
                os_version=d.os_version,
                device_model=d.device_model,
                last_ip=d.last_ip,
                last_seen_at=d.last_seen_at,
                created_at=d.created_at,
                session_count=1,
            )
            for d in rows
        ]

    def _norm(value: str | None) -> str:
        normalized = (value or "").strip().lower()
        return normalized or "__empty__"

    grouped: dict[tuple[str, ...], list[Device]] = defaultdict(list)
    for row in rows:
        key = (
            _norm(row.user_id),
            _norm(row.name),
            _norm(row.platform),
            _norm(row.device_model),
            _norm(row.os_version),
            _norm(row.app_version),
        )
        grouped[key].append(row)

    deduped: list[DeviceOut] = []
    for bucket in grouped.values():
        bucket.sort(key=lambda item: item.last_seen_at, reverse=True)
        primary = bucket[0]
        deduped.append(
            DeviceOut(
                id=primary.id,
                name=primary.name,
                platform=primary.platform,
                app_version=primary.app_version,
                os_version=primary.os_version,
                device_model=primary.device_model,
                last_ip=primary.last_ip,
                last_seen_at=primary.last_seen_at,
                created_at=primary.created_at,
                session_count=len(bucket),
            )
        )
    deduped.sort(key=lambda item: item.last_seen_at, reverse=True)
    return deduped


class DeviceSyncHealth(BaseModel):
    device_id: str
    device_name: str
    failures: list[SyncFailureDetail]


@router.get("/{device_id}/sync-health", response_model=DeviceSyncHealth)
def device_sync_health(
    device_id: str,
    _scopes: set[str] = Depends(require_scopes(SCOPE_WEB_READ)),
    current_user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
) -> DeviceSyncHealth:
    device = db.scalar(select(Device).where(
        Device.id == device_id, Device.user_id == current_user.id, Device.revoked_at.is_(None),
    ))
    if device is None:
        raise HTTPException(status_code=404, detail="Device not found")
    streaks = db.scalars(select(DeviceSyncFailure).where(
        DeviceSyncFailure.device_id == device.id,
    ).order_by(DeviceSyncFailure.direction))
    return DeviceSyncHealth(device_id=device.id, device_name=device.name,
                            failures=[SyncFailureDetail.from_row(row) for row in streaks])


def _revoke_device(db: Session, user_id: str, device_id: str) -> None:
    # Never delete the Device row: sync receipts and diagnostic history reference it.
    lock_sqlite_writer(db)
    device = db.scalar(
        select(Device).where(Device.id == device_id, Device.user_id == user_id).with_for_update()
    )
    if device is None:
        raise HTTPException(404, "Device not found")
    now = datetime.now(timezone.utc)
    if device.revoked_at is None:
        device.revoked_at = now
    db.execute(
        update(RefreshToken)
        .where(
            RefreshToken.user_id == user_id,
            RefreshToken.device_id == device_id,
            RefreshToken.revoked_at.is_(None),
        )
        .values(revoked_at=now)
    )
    db.commit()


@router.post("/{device_id}/revoke")
async def revoke_device(
    device_id: str,
    request: Request,
    _scopes: set[str] = Depends(_DEVICE_SCOPE_DEP),
    current_user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
) -> dict:
    if device_id == request.state.bc_jwt_payload["device_id"]:
        raise HTTPException(409, "current_device")
    user_id = current_user.id
    await run_in_threadpool(_revoke_device, db, user_id, device_id)
    await request.app.state.ws_manager.disconnect_device(user_id, device_id)
    return {"ok": True, "device_id": device_id}
