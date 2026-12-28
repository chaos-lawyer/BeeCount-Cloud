"""One optional, operator-configured statement folder. Never writes ledger data."""

import asyncio
import logging
import time
from collections.abc import Callable
from datetime import datetime, timezone
from pathlib import Path
from typing import Literal
from uuid import uuid4

from pydantic import BaseModel, ConfigDict, Field, SecretStr
from sqlalchemy import select
from sqlalchemy.orm import Session

from ...concurrency import lock_sqlite_writer
from ...database import SessionLocal
from ...models import StatementMailbox, User
from ...websocket_manager import WSConnectionManager
from .events import notify_owner
from .imap_client import MailboxAuthError, open_mailbox
from .intake import stage_statement
from .mail_auth import trusted_bank
from .parser import ParseError, parse_statement
from .plan import digest

log = logging.getLogger(__name__)
INTERVAL = 600
LEASE = 120
BATCH = 10


class MailboxConfig(BaseModel):
    # No connection parameters are accepted from web requests.
    model_config = ConfigDict(extra="forbid", str_min_length=1, frozen=True)
    owner_id: str = Field(max_length=36)
    host: Literal["imap.qq.com", "imap.gmail.com"] = "imap.qq.com"
    username: str = Field(repr=False)
    password: SecretStr = Field(min_length=1)
    folder: str = Field(repr=False)
    initial_scan: int = Field(default=0, ge=0, le=100)

    @property
    def source_id(self) -> str:
        return digest([self.host, self.username.casefold(), self.folder])

    @property
    def authserv_id(self) -> str:
        return "mx.qq.com" if self.host == "imap.qq.com" else "mx.google.com"


def load_config(path: str) -> MailboxConfig | None:
    if not path:
        return None
    try:
        return MailboxConfig.model_validate_json(Path(path).read_bytes())
    except (OSError, ValueError):
        # Validation errors may contain the file's full contents.
        log.error("Statement IMAP disabled: unreadable or invalid configuration")
        return None


def status(db: Session, config: MailboxConfig) -> dict:
    row = db.get(StatementMailbox, config.source_id)
    if row and row.user_id != config.owner_id:
        return {"enabled": False}
    checked = row.checked_at if row else 0
    return {
        "enabled": True,
        "state": "checking"
        if row and row.lease_until > time.time()
        else row.state
        if row
        else "waiting",
        "last_checked_at": datetime.fromtimestamp(checked, timezone.utc) if checked else None,
        "added": row.added if row else 0,
        "skipped": row.skipped if row else 0,
    }


def _locked(db: Session, config: MailboxConfig) -> StatementMailbox | None:
    # Lock the owner first, including during first startup on multiple workers.
    lock_sqlite_writer(db)
    owner = db.scalar(
        select(User.id)
        .where(User.id == config.owner_id, User.is_enabled.is_(True))
        .with_for_update()
    )
    if not owner:
        return None
    row = db.get(StatementMailbox, config.source_id, populate_existing=True, with_for_update=True)
    if row is None:
        row = StatementMailbox(source_id=config.source_id, user_id=owner)
        db.add(row)
        db.flush()
    return row if row.user_id == owner else None


def _parse(raw: bytes | None, config: MailboxConfig) -> dict | None:
    if not raw or not (bank := trusted_bank(raw, config.authserv_id)):
        return None
    try:
        meta = parse_statement(raw)
    except ParseError:
        return None
    return dict(meta, source="imap") if meta["bank_code"] == bank else None


def poll(
    db: Session,
    config: MailboxConfig,
    *,
    manual: bool = False,
    on_added: Callable[[], None] | None = None,
) -> bool:
    """False means not due or already running. No network I/O inside DB transactions."""
    now = int(time.time())
    row = _locked(db, config)
    if (
        not row
        or row.lease_until > now
        or row.checked_at + (30 if manual else INTERVAL) > now
        or (not manual and row.state == "auth_error")
    ):
        db.rollback()
        return False
    lease = str(uuid4())
    row.lease_id, row.lease_until = lease, now + LEASE
    db.commit()

    def owned() -> StatementMailbox:
        current = _locked(db, config)
        if not current or current.lease_id != lease:
            raise RuntimeError("Statement mailbox lease lost")
        return current

    added = 0
    state = "ok"
    try:
        with open_mailbox(
            config.host, config.username, config.password.get_secret_value(), config.folder
        ) as box:
            row = owned()
            if row.validity != box.validity:
                # First connection starts at the current end by default. Never
                # reuse an old UID after a mailbox is rebuilt.
                scan = config.initial_scan if row.validity is None else 100
                row.validity = box.validity
                row.last_uid = max(0, box.uidnext - 1 - scan)
            after = row.last_uid
            db.commit()
            for uid in box.uids(after)[:BATCH]:
                parsed = _parse(box.fetch(uid), config)
                row = owned()
                inserted = False
                if parsed is None:
                    row.skipped += 1
                else:
                    inserted = not stage_statement(db, config.owner_id, parsed)["duplicate"]
                # The task and the cursor become durable together. A failed
                # network read or rolled-back insert leaves this UID retryable.
                row.last_uid = uid
                row.lease_until = int(time.time()) + LEASE
                db.commit()
                if inserted:
                    added += 1
                    if on_added:
                        try:
                            on_added()
                        except Exception:
                            log.warning("Statement notification unavailable")
    except MailboxAuthError:
        state = "auth_error"
    except Exception:
        state = "error"
        log.warning("Statement mailbox check failed; unprocessed messages will be retried")
    db.rollback()
    row = _locked(db, config)
    if not row or row.lease_id != lease:
        db.rollback()
        return False
    row.state, row.checked_at = state, int(time.time())
    row.lease_id, row.lease_until = None, 0
    if state == "ok":
        row.added = added
    db.commit()
    return True


def _tick(config: MailboxConfig, on_added: Callable[[], None]) -> None:
    with SessionLocal() as db:
        poll(db, config, on_added=on_added)


async def run(config: MailboxConfig, manager: WSConnectionManager) -> None:
    loop = asyncio.get_running_loop()

    def on_added() -> None:
        # The IMAP worker runs in a thread, sockets belong to the main loop.
        asyncio.run_coroutine_threadsafe(notify_owner(manager, config.owner_id), loop)

    while True:
        try:
            await asyncio.to_thread(_tick, config, on_added)
        except Exception:
            log.warning("Statement mailbox scheduler unavailable")
        await asyncio.sleep(INTERVAL)
