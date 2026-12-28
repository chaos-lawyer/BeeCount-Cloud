"""Exercise the automatic intake boundary with only synthetic messages."""

from contextlib import contextmanager
from types import SimpleNamespace

import pytest
from sqlalchemy import func, select
from test_statement_reconciliation import ROOT, _auth, _mail, _ok, _pull, _upload
from test_statement_reconciliation import api as api

from src.models import BankStatement, StatementMailbox, User
from src.security import SCOPE_WEB_READ
from src.services.reconciliation import mailbox

URL = ROOT + "/mailbox"
CHECK = URL + "/check"
DOMAIN = "cardcenter.cebbank.com"


def delivery(raw=None, domain=DOMAIN):
    return (
        f"From: sender@{domain}\r\n"
        f"Authentication-Results: mx.qq.com; dkim=pass header.d={domain}\r\n"
    ).encode() + (raw or _mail())


@pytest.fixture
def folder(api, monkeypatch):
    client, sessions, _ = api
    cfg = mailbox.MailboxConfig.model_validate(
        dict(owner_id="owner", username="inbox@example.test", password="synthetic", folder="Test")
    )
    box = SimpleNamespace(validity=1, uidnext=2, messages={1: delivery()}, calls=0, error=None)
    box.uids = lambda after: sorted(n for n in box.messages if after < n < box.uidnext)
    box.fetch = box.messages.get

    @contextmanager
    def connect(*args):
        box.calls += 1
        if box.error:
            raise box.error
        yield box

    def force_due():
        with sessions.begin() as db:
            db.get(StatementMailbox, cfg.source_id).checked_at = 0

    def tick():
        with sessions() as db:
            return mailbox.poll(db, cfg)

    box.tick, box.due = tick, force_due
    client.app.state.statement_mailbox = cfg
    monkeypatch.setattr(mailbox, "open_mailbox", connect)
    return box


def test_opt_in_and_invalid_file_do_not_disclose_secrets(api, tmp_path, caplog):
    c, _, _ = api
    assert _ok(c.get(URL)) == _ok(c.post(CHECK)) == {"enabled": False}
    path = tmp_path / "secret.json"
    path.write_text('{"password":"secret-sentinel","host":"localhost"}')
    assert not mailbox.load_config("") and not mailbox.load_config(str(path))
    assert "secret-sentinel" not in caplog.text
    assert _ok(_upload(c))["status"] == "unbound"


def test_poll_ignores_existing_mail_then_reuses_manual_upload_identity(api, folder):
    c, sessions, _ = api
    assert _ok(c.get(URL))["state"] == "waiting"
    assert _ok(c.get(URL, headers=_auth("other"))) == {"enabled": False}
    assert _ok(c.post(CHECK, headers=_auth("other"))) == {"enabled": False}
    assert c.post(CHECK, headers=_auth(scopes=[SCOPE_WEB_READ])).status_code == 403
    assert folder.calls == 0
    assert folder.tick() and not folder.tick()
    assert _ok(c.get(ROOT + "/statements")) == []
    assert c.post(CHECK).status_code == 429
    folder.messages.update({2: delivery(), 3: delivery()})
    folder.uidnext = 4
    folder.due()
    result = _ok(c.post(CHECK))
    assert result["added"] == 1 and result["state"] == "ok"
    assert "example.test" not in str(result) and "synthetic" not in str(result)
    assert _ok(_upload(c))["duplicate"]
    (stmt,) = _ok(c.get(ROOT + "/statements"))
    assert stmt["source"] == "imap" and not stmt["processed"]
    assert not _ok(c.get(ROOT + "/statements", headers=_auth("other")))
    assert _pull(c) == []
    with sessions() as db:
        assert db.scalar(select(StatementMailbox.last_uid)) == 3


def test_skip_untrusted_and_wrong_template_then_recover_after_uid_reset(api, folder):
    c, _, _ = api
    assert not _ok(_upload(c))["duplicate"]
    folder.tick()
    folder.messages.update(
        {
            2: _mail(),
            3: delivery(domain="bocomcc.com"),
            4: delivery(b"bad"),
            5: None,
            6: delivery(),
            7: delivery(_mail(year=2032)),
        }
    )
    folder.uidnext = 8
    folder.due()
    result = _ok(c.post(CHECK))
    assert (result["added"], result["skipped"]) == (1, 4)
    folder.validity, folder.uidnext = 2, 3
    folder.messages[2] = delivery(_mail(year=2033))
    folder.due()
    assert _ok(c.post(CHECK))["added"] == 1
    assert len(_ok(c.get(ROOT + "/statements"))) == 3


def test_insert_rollback_and_redelivery(api, folder, monkeypatch, caplog):
    c, sessions, _ = api
    folder.tick()
    folder.messages[2] = delivery()
    folder.uidnext = 3
    original = mailbox.stage_statement

    def fail(*args):
        original(*args)
        raise OSError("private-sentinel")

    monkeypatch.setattr(mailbox, "stage_statement", fail)
    folder.due()
    assert _ok(c.post(CHECK))["state"] == "error"
    assert "private-sentinel" not in caplog.text
    with sessions() as db:
        assert db.scalar(select(StatementMailbox.last_uid)) == 1
        assert db.scalar(select(func.count()).select_from(BankStatement)) == 0
    monkeypatch.setattr(mailbox, "stage_statement", original)
    folder.due()
    assert _ok(c.post(CHECK))["added"] == 1


def test_retry_network_pause_auth_and_disabled_owner(api, folder, caplog):
    c, sessions, _ = api
    folder.error = OSError("private-sentinel")
    assert folder.tick() and _ok(c.get(URL))["state"] == "error"
    folder.error = mailbox.MailboxAuthError()
    folder.due()
    assert folder.tick() and _ok(c.get(URL))["state"] == "auth_error"
    folder.error = None
    folder.due()
    assert not folder.tick()
    assert _ok(c.post(CHECK))["state"] == "ok"
    with sessions.begin() as db:
        db.get(User, "owner").is_enabled = False
    folder.due()
    assert not folder.tick() and folder.calls == 3
    assert "private-sentinel" not in caplog.text


def test_lease_reclaimed_during_fetch_blocks_the_stale_worker(api, folder):
    c, sessions, _ = api
    folder.tick()
    folder.due()
    folder.messages[2] = delivery()
    folder.uidnext = 3

    def fetch(uid):
        # Network I/O holds neither a writer lock nor a pooled connection.
        assert _ok(c.get(URL))["state"] == "checking"
        assert not folder.tick()
        with sessions.begin() as db:
            db.scalar(select(StatementMailbox)).lease_id = "replacement"
        return delivery()

    folder.fetch = fetch
    assert not folder.tick()
    with sessions() as db:
        row = db.scalar(select(StatementMailbox))
        assert row.last_uid == 1 and row.lease_id == "replacement"
        assert not db.scalar(select(BankStatement))


def test_bounded_initial_scan_and_next_batch(api, folder):
    c, sessions, _ = api
    cfg = c.app.state.statement_mailbox.model_copy(update={"initial_scan": 12})
    c.app.state.statement_mailbox = cfg
    folder.uidnext = 201
    folder.messages.update({uid: delivery() for uid in range(188, 201)})
    assert _ok(c.post(CHECK))["added"] == 1
    with sessions() as db:
        assert db.scalar(select(StatementMailbox.last_uid)) == 198
    folder.due()
    assert not _ok(c.post(CHECK))["added"]
    with sessions() as db:
        assert db.scalar(select(StatementMailbox.last_uid)) == 200
