"""An extracted archive is not proof that a BeeCount DB can be opened."""
from contextlib import closing
import hashlib
import json
import sqlite3
from pathlib import Path

import pytest
from sqlalchemy import create_engine
from sqlalchemy.orm import Session

from src.routers.admin_backup import _status_to_out
from src.services.backup.db_snapshot import vacuum_into
from src.services.backup.verification import verify_extracted


def _snapshot(root: Path, include=True):
    payload = b"test bytes"
    file = root / "attachments" / "uid" / "id" / "my [attachment]"
    if include:
        file.parent.mkdir(parents=True)
        file.write_bytes(payload)
    (root / "meta.json").write_text(json.dumps({"includeAttachments": include}))
    with closing(sqlite3.connect(root / "db.sqlite3")) as conn:
        conn.executescript("""
            CREATE TABLE users(id TEXT PRIMARY KEY);
            CREATE TABLE ledgers(id TEXT PRIMARY KEY);
            CREATE TABLE sync_changes(change_id INTEGER PRIMARY KEY);
            CREATE TABLE read_tx_projection(sync_id TEXT, ledger TEXT REFERENCES ledgers(id));
            CREATE TABLE attachment_files(storage_path TEXT, size_bytes INT, sha256 TEXT);
            INSERT INTO ledgers VALUES ('book');
            INSERT INTO read_tx_projection VALUES ('entry', 'book');
        """)
        conn.execute("INSERT INTO attachment_files VALUES (?, ?, ?)", (
            "/old/attachments/uid/id/my [attachment]", len(payload), hashlib.sha256(payload).hexdigest(),
        ))
        conn.commit()
    return file


def test_extracted_is_readonly_and_does_not_require_old_absolute_paths(tmp_path):
    _snapshot(tmp_path)
    db = tmp_path / "db.sqlite3"
    db.chmod(0o444)
    before = db.read_bytes()
    result = verify_extracted(tmp_path)
    assert result == {
        "status": "sqlite_checked", "ledger_count": 1, "entry_count": 1,
        "attachments": "verified", "checked_files": 1,
    }
    assert db.read_bytes() == before
    assert not list(tmp_path.glob("db.sqlite3-*"))
    status = {"run_id": 1, "phase": "done", "started_at": "2026-12-28T00:00:00Z"}
    assert _status_to_out(status).verification is None
    assert _status_to_out({**status, "verification": result}).verification.checked_files == 1


@pytest.mark.parametrize("issue", ["missing", "checksum", "link", "wal", "foreign_key"])
def test_detects_unsafe_or_incomplete_extractions(tmp_path, issue):
    file = _snapshot(tmp_path)
    if issue == "missing":
        file.unlink()
    elif issue == "checksum":
        file.write_bytes(b"TEST bytes")
    elif issue == "link":
        file.unlink()
        file.symlink_to(tmp_path / "db.sqlite3")
    elif issue == "wal":
        (tmp_path / "db.sqlite3-wal").write_bytes(b"unapplied")
    elif issue == "foreign_key":
        with closing(sqlite3.connect(tmp_path / "db.sqlite3")) as db:
            db.execute("DELETE FROM ledgers")
            db.commit()
    assert verify_extracted(tmp_path)["status"] == "failed"


def test_unknown_or_corrupt_snapshot_never_verified(tmp_path):
    (tmp_path / "pg.dump").write_bytes(b"PGDMP")
    assert verify_extracted(tmp_path) == {"status": "unverified"}
    (tmp_path / "db.sqlite3").write_bytes(b"corrupt")
    assert verify_extracted(tmp_path)["status"] == "failed"
    (tmp_path / "db.sqlite3").write_bytes(b"")
    assert verify_extracted(tmp_path)["reason"] == "schema"


def test_explicitly_omitted_attachments_are_not_reported_as_verified(tmp_path):
    _snapshot(tmp_path, include=False)
    result = verify_extracted(tmp_path)
    assert result["status"] == "sqlite_checked"
    assert result["attachments"] == "omitted"
    assert result["checked_files"] == 0


def test_backup_keeps_finance_receipts_but_drops_operational_audit_logs(tmp_path):
    engine = create_engine(f"sqlite:///{tmp_path}/source.db")
    retained = ["web_import_csv", "web_import_csv_undo", "reconciliation_close",
                "credit_statement_allocation", "credit_statement_confirmation", "reconciliation_commit"]
    with engine.begin() as conn:
        conn.exec_driver_sql("CREATE TABLE audit_logs (action TEXT)")
        for name in [*retained, "login", "backup_remote"]:
            conn.exec_driver_sql("INSERT INTO audit_logs VALUES (?)", (name,))
    with Session(engine) as session:
        vacuum_into(session, tmp_path / "db.sqlite3")
    with closing(sqlite3.connect(tmp_path / "db.sqlite3")) as snapshot:
        assert {r[0] for r in snapshot.execute("SELECT action FROM audit_logs")} == set(retained)
    with engine.connect() as conn:
        assert conn.exec_driver_sql("SELECT count(*) FROM audit_logs").scalar() == len(retained) + 2
    engine.dispose()
