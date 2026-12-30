"""Exercise mobile inbox credentials and post-commit hints with synthetic mail only."""

import asyncio
from contextlib import suppress
from datetime import timedelta, timezone
from unittest.mock import call

import jwt
import pyotp
import pytest
from starlette.websockets import WebSocketDisconnect
from test_statement_mailbox import CHECK, delivery
from test_statement_mailbox import folder as folder
from test_statement_reconciliation import (
    IGNORE,
    ROOT,
    ROWS,
    _auth,
    _bound,
    _commit,
    _draft,
    _mail,
    _ok,
    _preview,
    _pull,
    _upload,
)
from test_statement_reconciliation import api as api

from src.models import Device, RefreshToken, User, utcnow
from src.routers import auth, devices, two_factor, ws
from src.security import (
    SCOPE_APP_WRITE,
    create_statement_inbox_token,
    decode_statement_inbox_token,
    decode_token,
    hash_token,
)
from src.services.reconciliation import mailbox
from src.websocket_manager import WSConnectionManager

INBOX = ROOT + "/inbox"
AUTH = "/api/v1/auth"
LOGIN = {"email": "app@example.test", "password": "test-password"}
EVENT = call("owner", {"type": "statement_inbox_change"})


def bearer(token):
    return {"Authorization": f"Bearer {token}"}


def check_inbox(client, headers, *ids):
    response = client.get(INBOX, headers=headers)
    assert response.headers["cache-control"] == "no-store"
    assert _ok(response) == {"statement_ids": list(ids)}


@pytest.fixture
def mobile(api, monkeypatch):
    client, sessions, _ = api
    client.app.include_router(auth.router, prefix=AUTH)
    client.app.include_router(two_factor.router, prefix=AUTH + "/2fa")
    client.app.include_router(devices.router, prefix="/api/v1/devices")
    client.app.include_router(ws.router)
    monkeypatch.setattr(ws, "SessionLocal", sessions)
    monkeypatch.setattr(auth.settings, "registration_enabled", True)
    registration = _ok(client.post(AUTH + "/register", json=LOGIN))
    return client, sessions, registration


def test_inbox_lists_only_own_actionable_ids_newest_first(api):
    c, _, events = api
    app = _auth(scopes=[SCOPE_APP_WRITE])
    first = _ok(_upload(c))
    second = _ok(_upload(c, _mail(year=2030)))
    assert first["status"] == second["status"] == "unbound"
    assert _ok(_upload(c, _mail(year=2030)))["duplicate"]
    assert events.await_args_list == [EVENT, EVENT]
    assert _ok(_upload(c, _mail(delta=3, year=2032)))["status"] == "invalid"
    check_inbox(c, app, second["id"], first["id"])
    check_inbox(c, _auth("other", [SCOPE_APP_WRITE]))
    assert c.get(INBOX).status_code == 403  # web session
    assert c.get(INBOX, headers=_auth(scopes=[])).status_code == 403
    assert c.get(ROOT + "/statements/" + first["id"], headers=app).status_code == 403
    # A conflicting replacement removes both versions from the inbox.
    assert _ok(_upload(c, _mail(ROWS[:2])))["status"] == "conflict"
    check_inbox(c, app, second["id"])
    assert not _pull(c)


def test_app_credentials_are_bound_to_one_refresh_session(mobile):
    c, sessions, registration = mobile
    reg = registration["statement_inbox_token"]
    claims = decode_statement_inbox_token(reg)
    with sessions() as db:
        row = db.get(RefreshToken, claims["refresh_id"])
        assert row.token_hash == hash_token(registration["refresh_token"])
        assert int(row.expires_at.replace(tzinfo=timezone.utc).timestamp()) == claims["exp"]
    sid = _ok(_upload(c, headers=_auth(claims["sub"], device_id=registration["device_id"])))["id"]
    check_inbox(c, bearer(reg), sid)
    check_inbox(c, bearer(registration["access_token"]), sid)
    session = _ok(c.post(AUTH + "/login", json=LOGIN))
    current = session["statement_inbox_token"]
    assert current != reg
    check_inbox(c, bearer(current), sid)
    body = {"refresh_token": session["refresh_token"]}
    rotated = _ok(c.post(AUTH + "/refresh", json=body))
    assert c.get(INBOX, headers=bearer(current)).status_code == 401
    new = rotated["statement_inbox_token"]
    check_inbox(c, bearer(new), sid)
    _ok(
        c.post(
            AUTH + "/logout",
            json={"refresh_token": rotated["refresh_token"]},
            headers=bearer(rotated["access_token"]),
        )
    )
    assert c.get(INBOX, headers=bearer(new)).status_code == 401
    check_inbox(c, bearer(reg), sid)
    web = _ok(c.post(AUTH + "/login", json={**LOGIN, "client_type": "web"}))
    _ok(
        c.post(
            "/api/v1/devices/" + registration["device_id"] + "/revoke",
            headers=bearer(web["access_token"]),
        )
    )
    assert c.get(INBOX, headers=bearer(reg)).status_code == 401


def test_web_and_unverified_2fa_do_not_receive_a_background_credential(mobile):
    c, _, registration = mobile
    web = {**LOGIN, "client_type": "web"}
    login = _ok(c.post(AUTH + "/login", json=web))
    assert not login.get("statement_inbox_token")
    refresh = _ok(c.post(AUTH + "/refresh", json={"refresh_token": login["refresh_token"]}))
    assert not refresh.get("statement_inbox_token")
    headers = bearer(registration["access_token"])
    secret = _ok(c.post(AUTH + "/2fa/setup", headers=headers))["secret"]
    code = pyotp.TOTP(secret)
    _ok(c.post(AUTH + "/2fa/confirm", headers=headers, json={"code": code.now()}))
    for credentials in (LOGIN, web):
        challenge = _ok(c.post(AUTH + "/login", json=credentials))
        assert challenge["requires_2fa"] and not challenge.get("statement_inbox_token")
        body = {"challenge_token": challenge["challenge_token"], "code": code.now()}
        result = _ok(c.post(AUTH + "/2fa/verify", json=body))
        if credentials == web:
            assert not result.get("statement_inbox_token")
        else:
            check_inbox(c, bearer(result["statement_inbox_token"]))


def test_inbox_credential_cannot_be_used_as_access_refresh_challenge_or_socket(mobile):
    c, _, reg = mobile
    token = reg["statement_inbox_token"]
    with pytest.raises(jwt.InvalidAudienceError):
        decode_token(token)
    for path in (
        ROOT + "/statements",
        ROOT + "/mailbox",
        "/api/v1/sync/pull",
        AUTH + "/2fa/status",
    ):
        assert c.get(path, headers=bearer(token)).status_code == 401
    assert c.get(INBOX, headers=bearer(reg["refresh_token"])).status_code == 401
    assert c.post(AUTH + "/refresh", json={"refresh_token": token}).status_code == 401
    challenge = {"challenge_token": token, "code": "123456"}
    assert c.post(AUTH + "/2fa/verify", json=challenge).status_code == 401
    with pytest.raises(WebSocketDisconnect) as exc:
        with c.websocket_connect("/ws?token=" + token):
            pytest.fail("Unexpected inbox socket")
    assert exc.value.code == 1008


def test_live_app_socket_gets_one_hint_and_shared_ledger_member_gets_none(mobile):
    c, _, _ = mobile
    c.app.state.ws_manager = WSConnectionManager()

    def socket(user):
        token = _auth(user, [SCOPE_APP_WRITE])["Authorization"].split()[1]
        return c.websocket_connect("/ws?token=" + token)

    with socket("owner") as owner, socket("other") as other:
        assert not _ok(_upload(c))["duplicate"]
        assert _ok(_upload(c))["duplicate"]
        # The pongs delimit all earlier frames without a timeout or a blocking negative read.
        for connection in (owner, other):
            connection.send_json({"type": "ping"})
        assert owner.receive_json() == {"type": "statement_inbox_change"}
        assert owner.receive_json() == other.receive_json() == {"type": "pong"}


@pytest.mark.parametrize("case", ["user_disabled", "user_deleted", "expired", "deleted", "device"])
def test_inbox_rechecks_live_session_and_owner(mobile, case):
    c, sessions, reg = mobile
    token = reg["statement_inbox_token"]
    info = decode_statement_inbox_token(token)
    with sessions.begin() as db:
        user = db.get(User, info["sub"])
        row = db.get(RefreshToken, info["refresh_id"])
        if case == "user_disabled":
            user.is_enabled = False
        elif case == "user_deleted":
            db.delete(user)
        elif case == "expired":
            row.expires_at = utcnow() - timedelta(seconds=10)
        elif case == "deleted":
            db.delete(row)
        else:
            db.get(Device, row.device_id).revoked_at = utcnow()
    assert c.get(INBOX, headers=bearer(token)).status_code == 401


def test_inbox_rejects_expired_or_mismatched_claims(mobile):
    c, _, reg = mobile
    info = decode_statement_inbox_token(reg["statement_inbox_token"])
    expired = create_statement_inbox_token(
        info["sub"], info["refresh_id"], utcnow() - timedelta(days=1)
    )
    mismatch = create_statement_inbox_token(
        "other", info["refresh_id"], utcnow() + timedelta(days=1)
    )
    for token in (expired, mismatch, "invalid"):
        assert c.get(INBOX, headers=bearer(token)).status_code == 401


def test_completion_replay_and_reopen_only_notify_the_owner(api):
    c, _, events = api
    app = _auth(scopes=[SCOPE_APP_WRITE])
    path, statement = _bound(c, _mail(ROWS[:2]))
    first, second = [row["id"] for row in statement["lines"]]
    version = statement["version"]
    for index, line in enumerate((first, second)):
        check_inbox(c, app, statement["id"])
        selection = _draft(c, path, version, {line: IGNORE})
        _, body = _preview(c, path, selection)
        done = _ok(_commit(c, path, body, key=line))
        assert _ok(_commit(c, path, body, key=line)) == done
        assert events.await_args_list == [EVENT] * (1 + index)
        version = done["version"]
    check_inbox(c, app)
    _ok(c.post(path + "/reopen", json={"version": version, "line_ids": [first]}))
    assert events.await_args_list == [EVENT, EVENT, EVENT]
    check_inbox(c, app, statement["id"])
    assert not _pull(c)


def test_notification_failure_does_not_undo_upload_or_commit(api):
    c, _, events = api
    events.side_effect = OSError("offline")
    path, statement = _bound(c, _mail(ROWS[:1]))
    selection = _draft(c, path, statement["version"], {statement["lines"][0]["id"]: IGNORE})
    _, body = _preview(c, path, selection)
    assert _ok(_commit(c, path, body))["processed"] == 1
    assert _ok(c.get(path))["status"] == "complete"
    assert events.await_args_list == [EVENT, EVENT]


def test_imap_manual_and_scheduled_checks_only_notify_new_deliveries(api, folder, monkeypatch):
    c, sessions, events = api
    cfg = c.app.state.statement_mailbox
    monkeypatch.setattr(mailbox, "SessionLocal", sessions)
    assert folder.tick()
    folder.messages.update({2: delivery(), 3: delivery()})
    folder.uidnext = 4
    folder.due()
    assert _ok(c.post(CHECK))["added"] == 1
    assert events.await_args_list == [EVENT]
    folder.messages.update({4: delivery(), 5: delivery(_mail(year=2032))})
    folder.uidnext = 6
    folder.due()

    async def scheduled_tick():
        loop = asyncio.get_running_loop()
        done = asyncio.Event()
        tick = mailbox._tick

        def once(*args):
            tick(*args)
            loop.call_soon_threadsafe(done.set)

        monkeypatch.setattr(mailbox, "_tick", once)
        task = asyncio.create_task(mailbox.run(cfg, c.app.state.ws_manager))
        try:
            await asyncio.wait_for(done.wait(), timeout=5)
        finally:
            task.cancel()
            with suppress(asyncio.CancelledError):
                await task

    asyncio.run(scheduled_tick())
    assert events.await_args_list == [EVENT, EVENT]
    assert not _pull(c)
