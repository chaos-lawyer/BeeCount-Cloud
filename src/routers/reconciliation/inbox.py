"""Mobile inbox only. Never grant the Web review dependencies to a background token."""

import jwt
from fastapi import APIRouter, Depends, HTTPException, Response
from sqlalchemy import select
from sqlalchemy.orm import Session

from ...database import get_db
from ...deps import get_current_token_payload, oauth2_scheme, require_active_device
from ...models import BankStatement, Device, RefreshToken, User, utcnow
from ...security import SCOPE_APP_WRITE, decode_statement_inbox_token

router = APIRouter()


def _owner(token: str = Depends(oauth2_scheme), db: Session = Depends(get_db)) -> str:
    try:
        claims = decode_statement_inbox_token(token)
    except jwt.InvalidTokenError:
        # Also accept existing foreground app sessions without expanding web_read.
        claims = get_current_token_payload(token)
        scopes = claims.get("scopes")
        if (
            claims.get("client_type", "app") != "app"
            or not isinstance(scopes, list)
            or SCOPE_APP_WRITE not in scopes
        ):
            raise HTTPException(403, "Insufficient scope") from None
        return require_active_device(db, claims).id
    else:
        query = (
            select(User.id)
            .join(RefreshToken, RefreshToken.user_id == User.id)
            .join(Device, Device.id == RefreshToken.device_id)
            .where(
                User.id == claims["sub"],
                RefreshToken.id == claims["refresh_id"],
                RefreshToken.revoked_at.is_(None),
                RefreshToken.expires_at > utcnow(),
                Device.user_id == User.id,
                Device.revoked_at.is_(None),
            )
        )
    owner = db.scalar(query.where(User.is_enabled.is_(True)))
    if not owner:
        raise HTTPException(401, "Invalid session")
    return owner


@router.get("/inbox")
def inbox(
    response: Response, owner: str = Depends(_owner), db: Session = Depends(get_db)
) -> dict[str, list[str]]:
    response.headers["Cache-Control"] = "no-store"
    ids = db.scalars(
        select(BankStatement.id)
        .where(
            BankStatement.user_id == owner,
            BankStatement.conflict.is_(False),
            BankStatement.summary["verified"].as_boolean().is_(True),
            BankStatement.processed < BankStatement.summary["total"].as_integer(),
        )
        .order_by(BankStatement.created_at.desc(), BankStatement.id.desc())
    )
    return {"statement_ids": list(ids)}
