"""End-to-end tests for MCP OAuth 2.1 (RFC 9728 / RFC 8414 / RFC 7591 / PKCE S256)."""
from __future__ import annotations

import base64
import hashlib
import re
from datetime import datetime, timezone
from urllib.parse import parse_qs, urlparse
from uuid import uuid4

import pyotp
import pytest
from fastapi.testclient import TestClient
from sqlalchemy import create_engine
from sqlalchemy.orm import sessionmaker
from sqlalchemy.pool import StaticPool

from src.database import Base, get_db
from src.main import app
from src.mcp import auth as mcp_auth
from src.mcp import server as mcp_server
from src.models import User
from src.security import hash_password
from src.services.totp import encrypt_totp_secret


def _bootstrap(monkeypatch):
    engine = create_engine(
        "sqlite://",
        connect_args={"check_same_thread": False},
        poolclass=StaticPool,
    )
    Base.metadata.create_all(bind=engine)
    Session = sessionmaker(bind=engine, autocommit=False, autoflush=False)

    def override_get_db():
        db = Session()
        try:
            yield db
        finally:
            db.close()

    app.dependency_overrides[get_db] = override_get_db
    monkeypatch.setattr(mcp_auth, "SessionLocal", Session)
    return Session


def _seed_user(Session, *, email: str = "oauth@example.com", password: str = "secret123", totp_secret: str | None = None) -> str:
    uid = str(uuid4())
    with Session() as db:
        db.add(
            User(
                id=uid,
                email=email,
                password_hash=hash_password(password),
                is_admin=False,
                is_enabled=True,
                totp_enabled=totp_secret is not None,
                totp_secret_encrypted=encrypt_totp_secret(totp_secret) if totp_secret else None,
                created_at=datetime.now(timezone.utc),
            )
        )
        db.commit()
    return uid


def _pkce_pair() -> tuple[str, str]:
    verifier = "verifier_" + "a" * 40
    challenge = (
        base64.urlsafe_b64encode(hashlib.sha256(verifier.encode("ascii")).digest())
        .rstrip(b"=")
        .decode("ascii")
    )
    return verifier, challenge


def _extract_csrf(html_body: str) -> str:
    m = re.search(r'name="csrf_token"\s+value="([^"]+)"', html_body)
    assert m is not None, f"csrf_token not found in HTML: {html_body[:300]}"
    return m.group(1)


def test_discovery_metadata_and_401_challenge(monkeypatch) -> None:
    _bootstrap(monkeypatch)
    try:
        client = TestClient(app)

        # RFC 9728 Protected Resource Metadata (with reverse proxy headers)
        res = client.get(
            "/.well-known/oauth-protected-resource",
            headers={"X-Forwarded-Proto": "https", "X-Forwarded-Host": "cloud.beecount.app"},
        )
        assert res.status_code == 200
        body = res.json()
        assert body["resource"] == "https://cloud.beecount.app/api/v1/mcp"
        assert body["authorization_servers"] == ["https://cloud.beecount.app"]
        assert "mcp:read" in body["scopes_supported"]
        assert "mcp:write" in body["scopes_supported"]
        assert "mcp:reconciliation" in body["scopes_supported"]

        # RFC 8414 Authorization Server Metadata
        as_res = client.get(
            "/.well-known/oauth-authorization-server",
            headers={"X-Forwarded-Proto": "https", "X-Forwarded-Host": "cloud.beecount.app"},
        )
        assert as_res.status_code == 200
        as_body = as_res.json()
        assert as_body["issuer"] == "https://cloud.beecount.app"
        assert as_body["authorization_endpoint"] == "https://cloud.beecount.app/oauth/authorize"
        assert as_body["token_endpoint"] == "https://cloud.beecount.app/oauth/token"
        assert as_body["registration_endpoint"] == "https://cloud.beecount.app/oauth/register"
        assert as_body["revocation_endpoint"] == "https://cloud.beecount.app/oauth/revoke"
        assert as_body["code_challenge_methods_supported"] == ["S256"]
        assert "mcp:reconciliation" in as_body["scopes_supported"]

        # Unauthenticated MCP call returns 401 with WWW-Authenticate resource_metadata
        mcp_res = client.post(
            "/api/v1/mcp",
            json={"jsonrpc": "2.0", "id": 1, "method": "initialize"},
            headers={"X-Forwarded-Proto": "https", "X-Forwarded-Host": "cloud.beecount.app"},
        )
        assert mcp_res.status_code == 401
        www_auth = mcp_res.headers.get("www-authenticate", "")
        assert 'resource_metadata="https://cloud.beecount.app/.well-known/oauth-protected-resource"' in www_auth
    finally:
        app.dependency_overrides.clear()


def test_dynamic_client_registration_validation(monkeypatch) -> None:
    _bootstrap(monkeypatch)
    try:
        client = TestClient(app)

        # Reject javascript: or non-localhost http:// redirect_uri
        bad = client.post(
            "/oauth/register",
            json={"client_name": "Evil", "redirect_uris": ["javascript:alert(1)"]},
        )
        assert bad.status_code == 400
        assert bad.json()["error"] == "invalid_redirect_uri"

        bad_http = client.post(
            "/oauth/register",
            json={"client_name": "Insecure", "redirect_uris": ["http://evil.example.com/cb"]},
        )
        assert bad_http.status_code == 400

        # Valid public client (ChatGPT / Gemini style)
        ok = client.post(
            "/oauth/register",
            json={
                "client_name": "ChatGPT",
                "redirect_uris": ["https://chatgpt.com/connector_platform_oauth_redirect"],
                "token_endpoint_auth_method": "none",
            },
        )
        assert ok.status_code == 201
        data = ok.json()
        assert data["client_id"].startswith("bccli_")
        assert "client_secret" not in data

        # Valid confidential client
        conf = client.post(
            "/oauth/register",
            json={
                "client_name": "Gemini",
                "redirect_uris": ["https://gemini.google.com/oauth/callback"],
                "token_endpoint_auth_method": "client_secret_basic",
            },
        )
        assert conf.status_code == 201
        conf_data = conf.json()
        assert conf_data["client_secret"].startswith("bcsec_")
    finally:
        app.dependency_overrides.clear()


@pytest.mark.parametrize(
    ("requested", "granted"),
    [
        ("mcp:read mcp:write", "mcp:read mcp:write"),
        ("", "mcp:read mcp:reconciliation"),
        ("mcp:read mcp:write mcp:reconciliation", "mcp:read mcp:write"),
        ("mcp:read mcp:write mcp:reconciliation", "mcp:read mcp:write mcp:reconciliation"),
    ],
)
def test_full_oauth_pkce_flow_mcp_access_refresh_and_revoke(monkeypatch, requested, granted) -> None:
    Session = _bootstrap(monkeypatch)
    _seed_user(Session, email="alice@example.com", password="Password123!")

    captured_scope: dict = {}

    async def fake_handle_request(scope, receive, send):
        captured_scope["user"] = scope.get("bc_mcp_user")
        captured_scope["scopes"] = scope.get("bc_mcp_scopes")
        captured_scope["pat_name"] = scope.get("bc_mcp_pat_name")
        await send({"type": "http.response.start", "status": 200, "headers": [(b"content-type", b"application/json")]})
        await send({"type": "http.response.body", "body": b'{"jsonrpc":"2.0","id":1,"result":{"ok":true}}'})

    monkeypatch.setattr(mcp_server.mcp.session_manager, "handle_request", fake_handle_request)

    try:
        client = TestClient(app)

        # 1. Dynamic Client Registration
        redirect_uri = "https://chatgpt.com/connector_platform_oauth_redirect"
        reg = client.post(
            "/oauth/register",
            json={"client_name": "ChatGPT", "redirect_uris": [redirect_uri]},
        )
        assert reg.status_code == 201
        assert reg.json()["scope"] == "mcp:read mcp:write"
        client_id = reg.json()["client_id"]

        # 2. GET /oauth/authorize
        verifier, challenge = _pkce_pair()
        auth_params = {
            "client_id": client_id,
            "redirect_uri": redirect_uri,
            "response_type": "code",
            "scope": requested,
            "state": "st-123",
            "code_challenge": challenge,
            "code_challenge_method": "S256",
            "resource": "http://testserver/api/v1/mcp",
        }
        get_page = client.get("/oauth/authorize", params=auth_params)
        assert get_page.status_code == 200
        assert "ChatGPT" in get_page.text
        checkbox = re.search(r'<input [^>]*value="mcp:reconciliation"[^>]*>', get_page.text)
        assert checkbox and "checked" not in checkbox.group()
        csrf = _extract_csrf(get_page.text)

        # 2a. Deny redirects with access_denied
        deny = client.post(
            "/oauth/authorize",
            data={**auth_params, "csrf_token": csrf, "action": "deny"},
            follow_redirects=False,
        )
        assert deny.status_code == 302
        deny_q = parse_qs(urlparse(deny.headers["location"]).query)
        assert deny_q["error"] == ["access_denied"]
        assert deny_q["state"] == ["st-123"]

        missing_read = client.post(
            "/oauth/authorize",
            data={
                **auth_params,
                "csrf_token": csrf,
                "email": "alice@example.com",
                "password": "Password123!",
                "granted_scope": ["mcp:write", "mcp:reconciliation"],
            },
            follow_redirects=False,
        )
        assert missing_read.status_code == 200
        assert "需同时勾选 mcp:read" in missing_read.text

        # 2b. Approve with valid credentials
        approve = client.post(
            "/oauth/authorize",
            data={
                **auth_params,
                "csrf_token": csrf,
                "action": "approve",
                "email": "alice@example.com",
                "password": "Password123!",
                "granted_scope": granted.split(),
            },
            follow_redirects=False,
        )
        assert approve.status_code == 302
        loc = urlparse(approve.headers["location"])
        q = parse_qs(loc.query)
        assert q["state"] == ["st-123"]
        code = q["code"][0]

        # 3a. Wrong PKCE verifier rejected
        bad_tok = client.post(
            "/oauth/token",
            data={
                "grant_type": "authorization_code",
                "client_id": client_id,
                "code": code,
                "redirect_uri": redirect_uri,
                "code_verifier": "wrong_verifier_12345",
            },
        )
        assert bad_tok.status_code == 400
        assert bad_tok.json()["error"] == "invalid_grant"

        # 3b. Valid PKCE verifier issues access + refresh tokens
        tok = client.post(
            "/oauth/token",
            data={
                "grant_type": "authorization_code",
                "client_id": client_id,
                "code": code,
                "redirect_uri": redirect_uri,
                "code_verifier": verifier,
            },
        )
        assert tok.status_code == 200, tok.text
        tok_body = tok.json()
        access_token = tok_body["access_token"]
        refresh_token = tok_body["refresh_token"]
        assert access_token.startswith("bcoauth_")
        assert refresh_token.startswith("bcoauthr_")
        assert tok_body["token_type"] == "Bearer"
        assert tok_body["scope"] == granted

        # 3c. Authorization code is single-use
        replay = client.post(
            "/oauth/token",
            data={
                "grant_type": "authorization_code",
                "client_id": client_id,
                "code": code,
                "redirect_uri": redirect_uri,
                "code_verifier": verifier,
            },
        )
        assert replay.status_code == 400
        assert replay.json()["error"] == "invalid_grant"

        # 4. OAuth access token works on /api/v1/mcp
        mcp_ok = client.post(
            "/api/v1/mcp",
            headers={"Authorization": f"Bearer {access_token}"},
            json={"jsonrpc": "2.0", "id": 1, "method": "initialize"},
        )
        assert mcp_ok.status_code == 200
        assert captured_scope["user"].email == "alice@example.com"
        assert captured_scope["scopes"] == set(granted.split())
        assert captured_scope["pat_name"] == "OAuth: ChatGPT"

        # 5. OAuth MCP token is rejected on non-MCP APIs
        profile_res = client.get(
            "/api/v1/profile/me",
            headers={"Authorization": f"Bearer {access_token}"},
        )
        assert profile_res.status_code == 401

        # 6. Refresh token rotation
        ref = client.post(
            "/oauth/token",
            data={
                "grant_type": "refresh_token",
                "client_id": client_id,
                "refresh_token": refresh_token,
                "scope": "mcp:read mcp:write mcp:reconciliation",
            },
        )
        assert ref.status_code == 200, ref.text
        assert ref.json()["scope"] == granted
        new_access = ref.json()["access_token"]
        assert new_access != access_token

        # Old access token is now revoked
        old_mcp = client.post(
            "/api/v1/mcp",
            headers={"Authorization": f"Bearer {access_token}"},
            json={"jsonrpc": "2.0", "id": 1, "method": "initialize"},
        )
        assert old_mcp.status_code == 401

        # New access token works
        new_mcp = client.post(
            "/api/v1/mcp",
            headers={"Authorization": f"Bearer {new_access}"},
            json={"jsonrpc": "2.0", "id": 1, "method": "initialize"},
        )
        assert new_mcp.status_code == 200

        # 7. Revoke new token -> MCP returns 401
        rev = client.post("/oauth/revoke", data={"token": new_access})
        assert rev.status_code == 200
        after_rev = client.post(
            "/api/v1/mcp",
            headers={"Authorization": f"Bearer {new_access}"},
            json={"jsonrpc": "2.0", "id": 1, "method": "initialize"},
        )
        assert after_rev.status_code == 401
    finally:
        app.dependency_overrides.clear()


def test_oauth_authorize_enforces_totp_for_2fa_user(monkeypatch) -> None:
    Session = _bootstrap(monkeypatch)
    totp_secret = pyotp.random_base32()
    _seed_user(Session, email="twofa@example.com", password="Password123!", totp_secret=totp_secret)

    try:
        client = TestClient(app)
        redirect_uri = "https://gemini.google.com/oauth/callback"
        client_id = client.post(
            "/oauth/register",
            json={"client_name": "Gemini", "redirect_uris": [redirect_uri]},
        ).json()["client_id"]

        _, challenge = _pkce_pair()
        auth_params = {
            "client_id": client_id,
            "redirect_uri": redirect_uri,
            "response_type": "code",
            "scope": "mcp:read",
            "state": "s2fa",
            "code_challenge": challenge,
            "code_challenge_method": "S256",
        }
        consent = client.get("/oauth/authorize", params=auth_params)
        csp = consent.headers.get("content-security-policy", "")
        assert "form-action" not in csp
        assert "frame-ancestors 'none'" in csp
        csrf = _extract_csrf(consent.text)

        # Missing TOTP -> stays on form with 2FA prompt
        no_totp = client.post(
            "/oauth/authorize",
            data={
                **auth_params,
                "csrf_token": csrf,
                "action": "approve",
                "email": "twofa@example.com",
                "password": "Password123!",
                "granted_scope": ["mcp:read", "mcp:reconciliation"],
            },
            follow_redirects=False,
        )
        assert no_totp.status_code == 200
        assert "两步验证" in no_totp.text
        assert re.search(r'<input [^>]*value="mcp:reconciliation"[^>]*checked', no_totp.text)

        # Valid TOTP -> succeeds with 302 redirect + code
        code_6 = pyotp.TOTP(totp_secret).now()
        csrf2 = _extract_csrf(no_totp.text)
        ok = client.post(
            "/oauth/authorize",
            data={
                **auth_params,
                "csrf_token": csrf2,
                "action": "approve",
                "email": "twofa@example.com",
                "password": "Password123!",
                "totp_code": code_6,
                "granted_scope": ["mcp:read", "mcp:reconciliation"],
            },
            follow_redirects=False,
        )
        assert ok.status_code == 302
        q = parse_qs(urlparse(ok.headers["location"]).query)
        assert "code" in q
    finally:
        app.dependency_overrides.clear()
