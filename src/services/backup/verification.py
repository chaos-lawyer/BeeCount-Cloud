"""Read only the extracted snapshot. Do not attach it to the live application DB."""
from __future__ import annotations

import hashlib
import json
import sqlite3
from contextlib import closing
from pathlib import Path
from typing import Any


class _Invalid(Exception):
    pass


def _check_attachments(root: Path, db: sqlite3.Connection) -> tuple[str, int]:
    meta = root / "meta.json"
    if meta.is_symlink():
        raise _Invalid("archive")
    if not meta.exists():
        return "unknown", 0
    if not meta.is_file() or meta.stat().st_size > 1024 * 1024:
        raise _Invalid("archive")
    options = json.loads(meta.read_text(encoding="utf-8"))
    if not isinstance(options, dict):
        raise _Invalid("archive")
    if options.get("includeAttachments") is False:
        return "omitted", 0
    if options.get("includeAttachments") is not True:
        return "unknown", 0

    folder = root / "attachments"
    if folder.is_symlink():
        raise _Invalid("attachments")
    files: dict[str, Path] = {}
    # Never open paths supplied in the SQL data. Match a unique extracted
    # filename and its path suffix so moving DATA_DIR is safe.
    for path in folder.rglob("*"):
        if path.is_symlink():
            raise _Invalid("attachments")
        if path.is_file():
            if path.name in files:
                raise _Invalid("attachments")
            files[path.name] = path

    count = 0
    for raw, size, sha in db.execute("SELECT storage_path, size_bytes, sha256 FROM attachment_files"):
        file = files.get(Path(raw).name) if isinstance(raw, str) else None
        if not file:
            raise _Invalid("attachments")
        suffix = file.relative_to(folder).parts
        if Path(raw).parts[-len(suffix):] != suffix:
            raise _Invalid("attachments")
        if file.stat().st_size != size:
            raise _Invalid("attachments")
        digest = hashlib.sha256()
        with file.open("rb") as stream:
            for chunk in iter(lambda: stream.read(1024 * 1024), b""):
                digest.update(chunk)
        if digest.hexdigest() != sha:
            raise _Invalid("attachments")
        count += 1
    return "verified", count


def verify_extracted(root: Path) -> dict[str, Any]:
    """Check a VACUUM INTO single-file backup without creating journals or sidecars."""
    path = root / "db.sqlite3"
    try:
        if root.is_symlink() or path.is_symlink():
            raise _Invalid("archive")
        if not path.exists():
            return {"status": "unverified"}
        if not path.is_file() or any(
            (root / f"db.sqlite3-{suffix}").exists() for suffix in ("wal", "shm", "journal")
        ):
            raise _Invalid("archive")
        uri = path.absolute().as_uri() + "?mode=ro&immutable=1"
        with closing(sqlite3.connect(uri, uri=True)) as db:
            db.execute("PRAGMA trusted_schema=OFF")
            db.execute("PRAGMA query_only=ON")
            if db.execute("PRAGMA integrity_check(1)").fetchone() != ("ok",):
                raise _Invalid("integrity")
            required = {"users", "ledgers", "sync_changes", "read_tx_projection", "attachment_files"}
            tables = {r[0] for r in db.execute("SELECT name FROM sqlite_master WHERE type='table'")}
            if not required <= tables:
                raise _Invalid("schema")
            if db.execute("PRAGMA foreign_key_check").fetchone():
                raise _Invalid("references")
            ledgers = db.execute("SELECT COUNT(id) FROM ledgers").fetchone()[0]
            entries = db.execute("SELECT COUNT(sync_id) FROM read_tx_projection").fetchone()[0]
            attachments, checked = _check_attachments(root, db)
            return {
                "status": "sqlite_checked", "ledger_count": ledgers, "entry_count": entries,
                "attachments": attachments, "checked_files": checked,
            }
    except _Invalid as exc:
        return {"status": "failed", "reason": str(exc)}
    except (sqlite3.Error, OSError, ValueError, OverflowError, RecursionError):
        return {"status": "failed", "reason": "unreadable"}
