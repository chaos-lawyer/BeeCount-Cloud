"""Revoking a login retires its credentials and sockets, never the user's data."""

import asyncio
from concurrent.futures import ThreadPoolExecutor
from datetime import datetime, timedelta, timezone

import pyotp
import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient
from sqlalchemy import create_engine, select
from sqlalchemy.orm import sessionmaker
from starlette.websockets import WebSocketDisconnect

from src.database import Base, get_db
from src.error_handling import register_exception_handlers
from src.models import Device, RefreshToken, SyncChange, SyncOperationReceipt, User
from src.routers import admin, auth, devices, profile, sync, two_factor, ws
from src.security import (
    SCOPE_WEB_READ,
    _create_token,
    create_access_token,
    decode_token,
    hash_token,
)
from src.websocket_manager import WSConnectionManager

OWNER = {"email": "owner@example.org", "password": "test-password"}
OTHER = {"email": "other@example.org", "password": "test-password"}


@pytest.fixture
def api(tmp_path, monkeypatch):
    engine = create_engine(f"sqlite:///{tmp_path / 'sessions.db'}")
    Base.metadata.create_all(engine)
    sessions = sessionmaker(engine, autoflush=False)
    monkeypatch.setattr(ws, "SessionLocal", sessions)
    monkeypatch.setattr(auth.settings, "registration_enabled", True)

    def session():
        with sessions() as db:
            yield db

    app = FastAPI()
    register_exception_handlers(app)
    app.dependency_overrides[get_db] = session
    app.state.ws_manager = WSConnectionManager()
    for router, prefix in (
        (auth.router, "/auth"), (two_factor.router, "/auth/2fa"),
        (devices.router, "/devices"), (admin.router, "/admin"),
        (profile.router, "/profile"), (sync.router, "/sync"), (ws.router, ""),
    ):
        app.include_router(router, prefix=prefix)
    try:
        with TestClient(app) as client:
            yield client, sessions
    finally:
        engine.dispose()


def _login(client, device, *, register=False, owner=OWNER, kind="web", **options):
    response = client.post("/auth/register" if register else "/auth/login", json={
        **owner, "device_id": device, "device_name": "Same name", "client_type": kind, **options,
    })
    assert response.status_code == 200, response.text
    session = response.json()
    assert decode_token(session["access_token"])["device_id"] == session["device_id"]
    return session


def _headers(session, **extra):
    return {"Authorization": "Bearer " + session["access_token"], **extra}


def _refresh(client, session):
    return client.post("/auth/refresh", json={"refresh_token": session["refresh_token"]})


def _revoked(response):
    assert response.status_code == 401, response.text
    assert response.json()["detail"] == "device_revoked"
    assert response.json()["error"]["code"] == "DEVICE_REVOKED"


def test_revoke_own_other_session_only_and_keep_its_sync_history(api):
    client, sessions = api
    web = _login(client, "browser", register=True)
    phone = _login(client, "phone", kind="app")
    second = _login(client, "phone", kind="app")
    other = _login(client, "another", register=True, owner=OTHER)
    rotated = _refresh(client, second).json()
    spoof = _headers(web, **{"X-Device-ID": "phone"})
    listing = client.get("/admin/devices", headers=spoof).json()
    assert {d["id"]: d["is_current"] for d in listing["items"]} == {"browser": True, "phone": False}
    for row in listing["items"]:
        for field in ("created_at", "last_seen_at"):
            stored = datetime.fromisoformat(row[field])
            assert stored.utcoffset() == timedelta(0)
            assert abs(datetime.now(timezone.utc) - stored) < timedelta(minutes=1)
    denied = client.post("/devices/browser/revoke", headers=spoof)
    assert denied.status_code == 409 and denied.json()["detail"] == "current_device"
    for key in ("absent", "another"):
        assert client.post(f"/devices/{key}/revoke", headers=spoof).status_code == 404
    push = client.post("/sync/push", headers=_headers(phone), json={
        "device_id": "phone",
        "changes": [{
            "operation_id": "original", "ledger_id": "main", "entity_type": "ledger",
            "entity_sync_id": "main", "action": "upsert", "payload": {"ledgerName": "Main"},
            "updated_at": datetime.now(timezone.utc).isoformat(),
        }],
    })
    assert push.json()["accepted"] == 1
    for _ in range(2):
        assert client.post("/devices/phone/revoke", headers=spoof).json() == {"ok": True, "device_id": "phone"}
    for path in ("/admin/devices", "/devices?view=sessions"):
        items = client.get(path, headers=spoof).json()
        if isinstance(items, dict):
            items = items["items"]
        assert [item["id"] for item in items] == ["browser"]
    for old in (phone, second, rotated):
        _revoked(client.get("/profile/me", headers=_headers(old, **{"X-Device-ID": "browser"})))
        _revoked(_refresh(client, old))
    assert client.get("/profile/me", headers=_headers(other)).status_code == 200
    silent = {**OWNER, "device_id": "phone", "client_type": "app"}
    _revoked(client.post("/auth/login", json=silent))
    wrong = client.post("/auth/login", json={**silent, "password": "wrong"})
    assert wrong.status_code == 401 and wrong.json()["detail"] == "Invalid credentials"
    fresh = _login(client, "phone", kind="app", interactive_login=True)
    assert fresh["device_id"] != "phone"
    assert client.get("/profile/me", headers=_headers(fresh)).status_code == 200
    _revoked(client.get("/profile/me", headers=_headers(phone)))
    _revoked(_refresh(client, phone))
    with sessions() as db:
        assert db.get(Device, "phone").revoked_at is not None
        assert all(token.revoked_at for token in db.scalars(
            select(RefreshToken).where(RefreshToken.device_id == "phone")
        ))
        receipt = db.get(SyncOperationReceipt, ("phone", "original"))
        assert db.get(SyncChange, receipt.change_id).payload_json["ledgerName"] == "Main"


def test_legacy_access_refreshes_before_device_management_and_admin_cannot_remove_others(api):
    client, sessions = api
    web = _login(client, "browser", register=True)
    other = _login(client, "other", register=True, owner=OTHER)
    with sessions.begin() as db:
        db.get(User, web["user"]["id"]).is_admin = True
    legacy, _ = create_access_token(web["user"]["id"], client_type="web", scopes=[SCOPE_WEB_READ])
    response = client.get("/profile/me", headers={"Authorization": "Bearer " + legacy, "X-Device-ID": "browser"})
    assert response.status_code == 401 and response.json()["detail"] != "device_revoked"
    refreshed = _refresh(client, web)
    assert refreshed.status_code == 200
    headers = _headers(refreshed.json())
    devices = client.get("/admin/devices", headers=headers).json()["items"]
    assert {d["id"]: d["is_current"] for d in devices} == {"browser": True, "other": False}
    assert client.post("/devices/other/revoke", headers=headers).status_code == 404
    assert _refresh(client, other).status_code == 200
    retry = _refresh(client, web)
    assert retry.status_code == 401 and retry.json()["detail"] == "Refresh token expired"


def test_old_expired_refresh_still_reports_device_revocation(api):
    client, sessions = api
    owner = _login(client, "browser", register=True)
    phone = _login(client, "phone", kind="app")
    expired = _create_token(phone["user"]["id"], "refresh", timedelta(seconds=-1))
    with sessions.begin() as db:
        db.add(RefreshToken(
            user_id=phone["user"]["id"], device_id="phone", token_hash=hash_token(expired),
            expires_at=datetime.now(timezone.utc) - timedelta(seconds=1),
        ))
    assert client.post("/devices/phone/revoke", headers=_headers(owner)).status_code == 200
    _revoked(_refresh(client, {"refresh_token": expired}))


def test_device_removal_disconnects_every_target_socket_and_denies_reconnect(api):
    client, _ = api
    web = _login(client, "browser", register=True)
    phone = _login(client, "phone", kind="app")

    def connect(session):
        return client.websocket_connect("/ws", params={"token": session["access_token"]})

    with connect(phone) as first, connect(phone) as second, connect(web) as survivor:
        assert client.post("/devices/phone/revoke", headers=_headers(web)).status_code == 200
        for socket in (first, second):
            with pytest.raises(WebSocketDisconnect) as closed:
                socket.receive_json()
            assert (closed.value.code, closed.value.reason) == (4401, "device_revoked")
        survivor.send_json({"type": "ping"})
        assert survivor.receive_json() == {"type": "pong"}
        with connect(phone) as retry, pytest.raises(WebSocketDisconnect) as closed:
            retry.receive_json()
        assert (closed.value.code, closed.value.reason) == (4401, "device_revoked")


def test_other_worker_cannot_send_frames_to_a_revoked_device(api):
    client, sessions = api
    owner = _login(client, "browser", register=True)
    phone = _login(client, "phone", kind="app")
    user_id = phone["user"]["id"]
    with sessions() as db:
        url = db.get_bind().url

    class Socket:
        def __init__(self):
            self.messages = []

        async def accept(self):
            pass

        async def close(self, code, reason):
            self.messages.append((code, reason))

        async def send_text(self, text):
            self.messages.append(text)

    async def run():
        worker = WSConnectionManager()
        worker.start(url)
        first, survivor = Socket(), Socket()
        try:
            await worker.connect(user_id, first, device_id="phone")
            await worker.connect(user_id, survivor, device_id="browser")
            assert client.post("/devices/phone/revoke", headers=_headers(owner)).status_code == 200
            await worker._send_local(user_id, "private update")
            assert first.messages == [(4401, "device_revoked")]
            assert survivor.messages == ["private update"]
        finally:
            await worker.stop()

    asyncio.run(run())


def test_refresh_racing_with_revocation_never_keeps_a_working_token(api):
    client, _ = api
    web = _login(client, "web", register=True)
    phone = _login(client, "phone", kind="app")
    with ThreadPoolExecutor(max_workers=2) as pool:
        refresh = pool.submit(_refresh, client, phone)
        removal = pool.submit(client.post, "/devices/phone/revoke", headers=_headers(web))
        assert removal.result(timeout=5).status_code == 200
        response = refresh.result(timeout=5)
    if response.status_code == 200:
        _revoked(_refresh(client, response.json()))
        _revoked(client.get("/profile/me", headers=_headers(response.json())))
    else:
        _revoked(response)
    _revoked(_refresh(client, phone))


def test_two_factor_login_blocks_old_silent_retry_before_challenge_and_at_verification(api):
    client, _ = api
    web = _login(client, "browser", register=True)
    _login(client, "phone", kind="app")
    headers = _headers(web)
    setup = client.post("/auth/2fa/setup", headers=headers)
    code = pyotp.TOTP(setup.json()["secret"])
    assert client.post("/auth/2fa/confirm", headers=headers, json={"code": code.now()}).status_code == 200
    body = {**OWNER, "device_id": "phone", "client_type": "app"}
    before = client.post("/auth/login", json=body).json()["challenge_token"]
    assert client.post("/devices/phone/revoke", headers=headers).status_code == 200
    _revoked(client.post("/auth/login", json=body))
    # A still-valid challenge cannot bypass a removal racing with verification.
    _revoked(client.post("/auth/2fa/verify", json={
        "challenge_token": before, "code": code.now(), "device_id": "changed",
    }))
    after = client.post("/auth/login", json={**body, "interactive_login": True}).json()["challenge_token"]
    verified = client.post("/auth/2fa/verify", json={"challenge_token": after, "code": code.now()})
    assert verified.status_code == 200, verified.text
    assert verified.json()["device_id"] != "phone"
    assert client.get("/profile/me", headers=_headers(verified.json())).status_code == 200


def test_explicit_web_login_after_removal_cannot_revive_old_credential(api):
    client, _ = api
    web = _login(client, "browser", register=True)
    old = _login(client, "old-web")
    assert client.post("/devices/old-web/revoke", headers=_headers(web)).status_code == 200
    fresh = _login(client, "old-web")
    assert fresh["device_id"] != "old-web"
    _revoked(_refresh(client, old))
    _revoked(client.get("/profile/me", headers=_headers(old)))
    assert client.get("/profile/me", headers=_headers(fresh)).status_code == 200
    assert client.post("/auth/login", json={**OWNER, "client_type": "mcp_internal"}).status_code == 422
