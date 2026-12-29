"""Overlapping catch-up requests must not conflict or move sync progress backwards."""

from concurrent.futures import ThreadPoolExecutor
from datetime import datetime, timezone
from threading import Event

import pytest
from sqlalchemy import create_engine, event, select
from sqlalchemy.orm import Session

from src.database import Base
from src.models import Device, Ledger, LedgerMember, SyncChange, SyncCursor, User
from src.routers.sync.pull import _pull_for_device


@pytest.mark.parametrize("has_cursor", [False, True], ids=["first-login", "existing-device"])
def test_older_pull_finishing_last_preserves_newer_progress(tmp_path, has_cursor):
    engine = create_engine(f"sqlite:///{tmp_path / 'pull.db'}")
    Base.metadata.create_all(engine)
    with Session(engine) as db:
        db.add(User(id="owner", email="owner@example.com", password_hash="unused"))
        db.flush()
        db.add(Device(id="web", user_id="owner", platform="web"))
        for key in ("home", "work"):
            db.add(Ledger(id=key, user_id="owner", external_id=key))
            db.flush()
            db.add(LedgerMember(ledger_id=key, user_id="owner", role="owner"))
        for i, key in enumerate(("home", None, "work", "home", "work", "home", None), start=1):
            db.add(SyncChange(
                user_id="owner", ledger_id=key, scope="ledger" if key else "user",
                entity_type="budget" if key else "tag", entity_sync_id=str(i),
                action="upsert", payload_json={}, updated_at=datetime.now(timezone.utc),
            ))
        db.commit()

    paused, resume = Event(), Event()

    def pause_before_write(conn, clause, multiparams, params, execution_options):
        if clause.is_dml and not paused.is_set():
            paused.set()
            assert resume.wait(5)

    def pull(limit, *, delay=False):
        with Session(engine, autoflush=False) as db:
            if delay:
                event.listen(db.connection(), "before_execute", pause_before_write)
            return _pull_for_device(0, limit, "web", db.get(User, "owner"), db, restoring=True)

    try:
        if has_cursor:
            pull(3)
        # Both requests have read the same starting state. Make the shorter page
        # write last, including when this device has no cursor rows yet.
        with ThreadPoolExecutor(1) as worker:
            older = worker.submit(pull, 4, delay=True)
            try:
                assert paused.wait(5)
                newer = pull(7)
            finally:
                resume.set()
            shorter = older.result()
        assert (shorter.server_cursor, shorter.has_more) == (4, True)
        assert (newer.server_cursor, newer.has_more) == (7, False)
        with Session(engine) as db:
            cursors = db.scalars(select(SyncCursor)).all()
            assert len(cursors) == 3
            assert {c.ledger_external_id: c.last_cursor for c in cursors} == {
                "home": 6, "work": 5, "__user_global__": 7,
            }
    finally:
        engine.dispose()
