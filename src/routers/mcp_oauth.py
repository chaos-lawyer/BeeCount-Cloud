"""MCP OAuth 2.1 Authorization Server (RFC 9728 / RFC 8414 / RFC 7591 / PKCE S256).

让 ChatGPT / Gemini / Claude.ai 等仅支持 OAuth 的远程 MCP 客户端能够通过标准
OAuth 2.1 + Dynamic Client Registration + PKCE (S256) 流程连接 BeeCount Cloud
的 `/api/v1/mcp` 端点，同时完全保留原有静态 PAT (`bcmcp_...`) 认证。
"""
from __future__ import annotations

import base64
import hashlib
import hmac
import html
import json
import logging
import secrets
from datetime import datetime, timedelta, timezone
from typing import Any
from urllib.parse import parse_qsl, urlencode, urlparse, urlunparse
from uuid import uuid4

import jwt
from fastapi import APIRouter, Depends, Request
from fastapi.responses import HTMLResponse, JSONResponse, RedirectResponse
from sqlalchemy import or_, select
from sqlalchemy.orm import Session

from ..config import get_settings
from ..database import get_db
from ..models import OAuthAuthorizationCode, OAuthClient, OAuthToken, User
from ..security import (
    OAUTH_ACCESS_PREFIX,
    OAUTH_REFRESH_PREFIX,
    SCOPE_MCP_READ,
    SCOPE_MCP_RECONCILIATION,
    SCOPE_MCP_WRITE,
    generate_oauth_token,
    hash_token,
    verify_password,
)
from ..services.totp import decrypt_totp_secret, verify_totp_code

logger = logging.getLogger(__name__)

router = APIRouter()

VALID_MCP_SCOPES = (SCOPE_MCP_READ, SCOPE_MCP_WRITE, SCOPE_MCP_RECONCILIATION)
VALID_AUTH_METHODS = frozenset({"none", "client_secret_post", "client_secret_basic"})
AUTH_CODE_TTL_SECONDS = 300
ACCESS_TOKEN_TTL_SECONDS = 3600
REFRESH_TOKEN_TTL_SECONDS = 30 * 24 * 3600
CSRF_TTL_SECONDS = 600


def public_base_url(request: Request) -> str:
    """Resolve canonical public origin, respecting reverse-proxy forwarded headers."""
    fwd_host = (request.headers.get("x-forwarded-host") or "").split(",")[0].strip()
    fwd_proto = (request.headers.get("x-forwarded-proto") or "").split(",")[0].strip().lower()
    if fwd_host:
        proto = fwd_proto if fwd_proto in ("http", "https") else request.url.scheme
        return f"{proto}://{fwd_host}".rstrip("/")
    return str(request.base_url).rstrip("/")


def _as_utc(dt: datetime) -> datetime:
    if dt.tzinfo is None:
        return dt.replace(tzinfo=timezone.utc)
    return dt.astimezone(timezone.utc)


def _oauth_error(error: str, description: str, status_code: int = 400) -> JSONResponse:
    return JSONResponse(
        status_code=status_code,
        content={"error": error, "error_description": description},
        headers={"Cache-Control": "no-store", "Pragma": "no-cache"},
    )


def _is_allowed_redirect_uri(uri: str) -> bool:
    try:
        parsed = urlparse(uri)
    except Exception:
        return False
    if parsed.fragment:
        return False
    if parsed.scheme == "https" and bool(parsed.netloc):
        return True
    if parsed.scheme == "http" and parsed.hostname in ("localhost", "127.0.0.1", "::1"):
        return True
    return False


def _parse_requested_scopes(raw: str | None) -> list[str]:
    if not raw:
        return [SCOPE_MCP_READ]
    tokens = [s.strip() for s in raw.split() if s.strip()]
    matched = [s for s in VALID_MCP_SCOPES if s in tokens]
    return matched if matched else [SCOPE_MCP_READ]


def _append_query_params(uri: str, params: dict[str, str]) -> str:
    parsed = urlparse(uri)
    query = dict(parse_qsl(parsed.query, keep_blank_values=True))
    query.update({k: v for k, v in params.items() if v is not None and v != ""})
    return urlunparse(parsed._replace(query=urlencode(query)))


def _make_csrf_token(payload: dict[str, str]) -> str:
    settings = get_settings()
    now = datetime.now(timezone.utc)
    claims = {
        "type": "mcp_oauth_csrf",
        "iat": int(now.timestamp()),
        "exp": int((now + timedelta(seconds=CSRF_TTL_SECONDS)).timestamp()),
        "params": payload,
    }
    return jwt.encode(claims, settings.jwt_secret, algorithm=settings.jwt_algorithm)


def _verify_csrf_token(token: str, expected: dict[str, str]) -> bool:
    settings = get_settings()
    try:
        claims = jwt.decode(token, settings.jwt_secret, algorithms=[settings.jwt_algorithm])
    except Exception:
        return False
    if claims.get("type") != "mcp_oauth_csrf":
        return False
    return claims.get("params") == expected


def _verify_pkce_s256(verifier: str, challenge: str) -> bool:
    if not verifier or not challenge:
        return False
    digest = hashlib.sha256(verifier.encode("ascii")).digest()
    computed = base64.urlsafe_b64encode(digest).rstrip(b"=").decode("ascii")
    return hmac.compare_digest(computed, challenge)


def _render_authorize_page(
    *,
    client_name: str,
    redirect_uri: str,
    scopes: list[str],
    csrf_token: str,
    hidden_fields: dict[str, str],
    email: str = "",
    error: str = "",
    need_totp: bool = False,
) -> HTMLResponse:
    esc = html.escape
    hidden_html = "\n".join(
        f'<input type="hidden" name="{esc(k)}" value="{esc(v)}">'
        for k, v in hidden_fields.items()
    )
    read_checked = "checked" if SCOPE_MCP_READ in scopes else ""
    write_checked = "checked" if SCOPE_MCP_WRITE in scopes else ""
    reconciliation_checked = "checked" if SCOPE_MCP_RECONCILIATION in scopes else ""
    error_html = (
        f'<div class="err" role="alert">{esc(error)}</div>' if error else ""
    )
    totp_hint = (
        "该账号已开启两步验证，请输入 6 位验证码"
        if need_totp
        else "如已开启两步验证（2FA），请填写 6 位验证码；未开启可留空"
    )
    totp_required = "required" if need_totp else ""
    redirect_host = urlparse(redirect_uri).netloc or redirect_uri

    body = f"""<!DOCTYPE html>
<html lang="zh-CN">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>授权访问 BeeCount Cloud MCP</title>
<style>
  :root {{ color-scheme: light dark; }}
  * {{ box-sizing: border-box; }}
  body {{
    margin: 0; padding: 24px 16px; min-height: 100vh;
    display: flex; align-items: center; justify-content: center;
    font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif;
    background: #f6f7f9; color: #18181b;
  }}
  @media (prefers-color-scheme: dark) {{
    body {{ background: #09090b; color: #f4f4f5; }}
    .card {{ background: #18181b !important; border-color: #27272a !important; }}
    input[type="email"], input[type="password"], input[type="text"] {{
      background: #09090b !important; color: #f4f4f5 !important; border-color: #3f3f46 !important;
    }}
    .scope-box {{ background: #27272a66 !important; border-color: #3f3f46 !important; }}
    .btn-deny {{ background: #27272a !important; color: #e4e4e7 !important; border-color: #3f3f46 !important; }}
  }}
  .card {{
    width: 100%; max-width: 420px; background: #fff;
    border: 1px solid #e4e4e7; border-radius: 14px; padding: 24px;
    box-shadow: 0 8px 30px rgba(0,0,0,0.06);
  }}
  h1 {{ margin: 0 0 6px; font-size: 20px; font-weight: 600; }}
  .sub {{ margin: 0 0 18px; font-size: 13px; color: #71717a; line-height: 1.5; }}
  .client {{ font-weight: 600; color: inherit; }}
  .err {{
    margin-bottom: 14px; padding: 10px 12px; border-radius: 8px;
    background: #fef2f2; color: #b91c1c; border: 1px solid #fecaca; font-size: 13px;
  }}
  label.field {{ display: block; margin-bottom: 12px; font-size: 13px; font-weight: 500; }}
  input[type="email"], input[type="password"], input[type="text"] {{
    width: 100%; margin-top: 6px; padding: 9px 11px; font-size: 14px;
    border: 1px solid #d4d4d8; border-radius: 8px; outline: none;
  }}
  .hint {{ font-size: 12px; color: #71717a; margin-top: 4px; font-weight: 400; }}
  .scope-box {{
    margin: 14px 0 18px; padding: 12px; border-radius: 10px;
    background: #fafafa; border: 1px solid #e4e4e7;
  }}
  .scope-title {{ font-size: 12px; font-weight: 600; color: #71717a; margin-bottom: 8px; }}
  .scope-item {{ display: flex; align-items: flex-start; gap: 8px; font-size: 13px; margin: 6px 0; }}
  .actions {{ display: flex; gap: 10px; }}
  button {{
    flex: 1; padding: 10px 14px; border-radius: 8px; font-size: 14px;
    font-weight: 600; cursor: pointer; border: 1px solid transparent;
  }}
  .btn-allow {{ background: #f59e0b; color: #18181b; }}
  .btn-deny {{ background: #f4f4f5; color: #3f3f46; border-color: #d4d4d8; }}
  .foot {{ margin-top: 14px; font-size: 11px; color: #71717a; text-align: center; }}
</style>
</head>
<body>
  <div class="card">
    <h1>授权连接 BeeCount MCP</h1>
    <p class="sub">
      应用 <span class="client">{esc(client_name)}</span> 请求访问你的 BeeCount 账本数据。
    </p>
    {error_html}
    <form method="post" action="/oauth/authorize">
      <input type="hidden" name="csrf_token" value="{esc(csrf_token)}">
      {hidden_html}
      <label class="field">
        邮箱
        <input type="email" name="email" value="{esc(email)}" autocomplete="username" required>
      </label>
      <label class="field">
        密码
        <input type="password" name="password" autocomplete="current-password" required>
      </label>
      <label class="field">
        两步验证码（可选）
        <input type="text" name="totp_code" inputmode="numeric" pattern="[0-9]*" autocomplete="one-time-code" placeholder="6 位数字" {totp_required}>
        <div class="hint">{esc(totp_hint)}</div>
      </label>
      <div class="scope-box">
        <div class="scope-title">授予权限</div>
        <label class="scope-item">
          <input type="checkbox" name="granted_scope" value="{SCOPE_MCP_READ}" {read_checked}>
          <span><strong>mcp:read</strong> — 查询账本、账户、分类、流水与统计分析</span>
        </label>
        <label class="scope-item">
          <input type="checkbox" name="granted_scope" value="{SCOPE_MCP_WRITE}" {write_checked}>
          <span><strong>mcp:write</strong> — 新增、修改或删除交易、分类与预算</span>
        </label>
        <label class="scope-item">
          <input type="checkbox" name="granted_scope" value="{SCOPE_MCP_RECONCILIATION}" autocomplete="off" {reconciliation_checked}>
          <span><strong>mcp:reconciliation</strong> — 勾选 mcp:read 后可查看个人银行账单、支付平台及表格账单明细。再勾选 mcp:write，还可检查已配置的邮箱、上传账单文件、预览并确认入账。</span>
        </label>
      </div>
      <div class="actions">
        <button type="submit" name="action" value="deny" class="btn-deny" formnovalidate>拒绝</button>
        <button type="submit" name="action" value="approve" class="btn-allow">登录并授权</button>
      </div>
    </form>
    <div class="foot">授权完成后将跳转至 {esc(redirect_host)}</div>
  </div>
</body>
</html>"""
    return HTMLResponse(
        content=body,
        headers={
            "Cache-Control": "no-store",
            "Pragma": "no-cache",
            "X-Frame-Options": "DENY",
            # Omit form-action: Chromium/Safari enforce form-action on 302
            # redirect targets after POST, which silently blocks OAuth
            # callbacks to external client redirect_uris.
            "Content-Security-Policy": "default-src 'none'; style-src 'unsafe-inline'; frame-ancestors 'none'",
        },
    )


# --------------------------------------------------------------------------- #
# 1. Discovery Metadata (RFC 9728 + RFC 8414)
# --------------------------------------------------------------------------- #


@router.get("/.well-known/oauth-protected-resource", include_in_schema=False)
@router.get(
    "/.well-known/oauth-protected-resource/{_resource_path:path}",
    include_in_schema=False,
)
def oauth_protected_resource_metadata(request: Request, _resource_path: str = "") -> dict[str, Any]:
    settings = get_settings()
    base = public_base_url(request)
    resource = f"{base}{settings.api_prefix}/mcp"
    return {
        "resource": resource,
        "authorization_servers": [base],
        "scopes_supported": list(VALID_MCP_SCOPES),
        "bearer_methods_supported": ["header"],
    }


@router.get("/.well-known/oauth-authorization-server", include_in_schema=False)
@router.get("/.well-known/openid-configuration", include_in_schema=False)
def oauth_authorization_server_metadata(request: Request) -> dict[str, Any]:
    base = public_base_url(request)
    return {
        "issuer": base,
        "authorization_endpoint": f"{base}/oauth/authorize",
        "token_endpoint": f"{base}/oauth/token",
        "registration_endpoint": f"{base}/oauth/register",
        "revocation_endpoint": f"{base}/oauth/revoke",
        "response_types_supported": ["code"],
        "grant_types_supported": ["authorization_code", "refresh_token"],
        "token_endpoint_auth_methods_supported": ["none", "client_secret_post", "client_secret_basic"],
        "code_challenge_methods_supported": ["S256"],
        "scopes_supported": list(VALID_MCP_SCOPES),
    }


# --------------------------------------------------------------------------- #
# 2. Dynamic Client Registration (RFC 7591)
# --------------------------------------------------------------------------- #


@router.post("/oauth/register", include_in_schema=False)
async def oauth_register_client(request: Request, db: Session = Depends(get_db)) -> JSONResponse:
    try:
        body = await request.json()
    except Exception:
        return _oauth_error("invalid_client_metadata", "Request body must be valid JSON")

    if not isinstance(body, dict):
        return _oauth_error("invalid_client_metadata", "Request body must be a JSON object")

    redirect_uris = body.get("redirect_uris")
    if (
        not isinstance(redirect_uris, list)
        or not redirect_uris
        or not all(isinstance(u, str) and _is_allowed_redirect_uri(u) for u in redirect_uris)
    ):
        return _oauth_error(
            "invalid_redirect_uri",
            "redirect_uris must be a non-empty list of https:// or localhost http:// URIs",
        )

    auth_method = str(body.get("token_endpoint_auth_method") or "none").strip()
    if auth_method not in VALID_AUTH_METHODS:
        return _oauth_error(
            "invalid_client_metadata",
            f"Unsupported token_endpoint_auth_method: {auth_method}",
        )

    client_name = str(body.get("client_name") or "MCP Client").strip()[:255] or "MCP Client"
    raw_grants = body.get("grant_types") or ["authorization_code", "refresh_token"]
    if not isinstance(raw_grants, list) or "authorization_code" not in raw_grants:
        return _oauth_error("invalid_client_metadata", "grant_types must include authorization_code")
    grant_types = [g for g in raw_grants if g in ("authorization_code", "refresh_token")]

    raw_resp_types = body.get("response_types") or ["code"]
    if not isinstance(raw_resp_types, list) or "code" not in raw_resp_types:
        return _oauth_error("invalid_client_metadata", "response_types must include code")

    scope_str = " ".join(_parse_requested_scopes(body.get("scope") if isinstance(body.get("scope"), str) else "mcp:read mcp:write"))

    client_id = f"bccli_{secrets.token_urlsafe(18)}"
    client_secret: str | None = None
    client_secret_hash: str | None = None
    if auth_method != "none":
        client_secret = f"bcsec_{secrets.token_urlsafe(32)}"
        client_secret_hash = hash_token(client_secret)

    now = datetime.now(timezone.utc)
    client = OAuthClient(
        client_id=client_id,
        client_secret_hash=client_secret_hash,
        client_name=client_name,
        redirect_uris_json=json.dumps(redirect_uris),
        grant_types_json=json.dumps(grant_types),
        response_types_json=json.dumps(["code"]),
        token_endpoint_auth_method=auth_method,
        scope=scope_str,
        created_at=now,
    )
    db.add(client)
    db.commit()

    resp: dict[str, Any] = {
        "client_id": client_id,
        "client_id_issued_at": int(now.timestamp()),
        "client_name": client_name,
        "redirect_uris": redirect_uris,
        "grant_types": grant_types,
        "response_types": ["code"],
        "token_endpoint_auth_method": auth_method,
        "scope": scope_str,
    }
    if client_secret is not None:
        resp["client_secret"] = client_secret
        resp["client_secret_expires_at"] = 0

    logger.info("mcp.oauth.register client_id=%s name=%s auth_method=%s", client_id, client_name, auth_method)
    return JSONResponse(status_code=201, content=resp, headers={"Cache-Control": "no-store"})


# --------------------------------------------------------------------------- #
# 3. Authorization Endpoint (GET consent form + POST approval)
# --------------------------------------------------------------------------- #


def _validate_authorize_params(
    db: Session,
    *,
    client_id: str,
    redirect_uri: str,
    response_type: str,
    code_challenge: str,
    code_challenge_method: str,
) -> tuple[OAuthClient | None, JSONResponse | None]:
    if not client_id:
        return None, _oauth_error("invalid_request", "Missing client_id")
    client = db.scalar(select(OAuthClient).where(OAuthClient.client_id == client_id))
    if client is None:
        return None, _oauth_error("invalid_client", "Unknown client_id")
    try:
        registered_uris = json.loads(client.redirect_uris_json or "[]")
    except Exception:
        registered_uris = []
    if not redirect_uri or redirect_uri not in registered_uris:
        return None, _oauth_error("invalid_request", "redirect_uri does not match registered client")
    if response_type != "code":
        return None, _oauth_error("unsupported_response_type", "Only response_type=code is supported")
    if not code_challenge or code_challenge_method != "S256":
        return None, _oauth_error("invalid_request", "PKCE with code_challenge_method=S256 is required")
    return client, None


@router.get("/oauth/authorize", include_in_schema=False)
def oauth_authorize_get(
    client_id: str = "",
    redirect_uri: str = "",
    response_type: str = "",
    scope: str = "",
    state: str = "",
    code_challenge: str = "",
    code_challenge_method: str = "",
    resource: str = "",
    db: Session = Depends(get_db),
):
    client, err = _validate_authorize_params(
        db,
        client_id=client_id,
        redirect_uri=redirect_uri,
        response_type=response_type,
        code_challenge=code_challenge,
        code_challenge_method=code_challenge_method,
    )
    if err is not None or client is None:
        return err

    # Clients may request every advertised scope. Only an explicit choice in
    # the consent form can add statement access, including for default clients.
    scopes = [s for s in _parse_requested_scopes(scope) if s != SCOPE_MCP_RECONCILIATION]
    hidden = {
        "client_id": client_id,
        "redirect_uri": redirect_uri,
        "response_type": response_type,
        "state": state,
        "code_challenge": code_challenge,
        "code_challenge_method": code_challenge_method,
        "resource": resource,
    }
    return _render_authorize_page(
        client_name=client.client_name,
        redirect_uri=redirect_uri,
        scopes=scopes,
        csrf_token=_make_csrf_token(hidden),
        hidden_fields=hidden,
    )


@router.post("/oauth/authorize", include_in_schema=False)
async def oauth_authorize_post(request: Request, db: Session = Depends(get_db)):
    form = await request.form()
    client_id = str(form.get("client_id") or "")
    redirect_uri = str(form.get("redirect_uri") or "")
    response_type = str(form.get("response_type") or "")
    state = str(form.get("state") or "")
    code_challenge = str(form.get("code_challenge") or "")
    code_challenge_method = str(form.get("code_challenge_method") or "")
    resource = str(form.get("resource") or "")
    csrf_token = str(form.get("csrf_token") or "")
    action = str(form.get("action") or "approve")
    email = str(form.get("email") or "").strip().lower()
    password = str(form.get("password") or "")
    totp_code = str(form.get("totp_code") or "").strip()

    client, err = _validate_authorize_params(
        db,
        client_id=client_id,
        redirect_uri=redirect_uri,
        response_type=response_type,
        code_challenge=code_challenge,
        code_challenge_method=code_challenge_method,
    )
    if err is not None or client is None:
        return err

    hidden = {
        "client_id": client_id,
        "redirect_uri": redirect_uri,
        "response_type": response_type,
        "state": state,
        "code_challenge": code_challenge,
        "code_challenge_method": code_challenge_method,
        "resource": resource,
    }

    if not _verify_csrf_token(csrf_token, hidden):
        return _render_authorize_page(
            client_name=client.client_name,
            redirect_uri=redirect_uri,
            scopes=[SCOPE_MCP_READ],
            csrf_token=_make_csrf_token(hidden),
            hidden_fields=hidden,
            email=email,
            error="授权页面已过期，请重新提交。",
        )

    if action == "deny":
        target = _append_query_params(redirect_uri, {"error": "access_denied", "state": state})
        return RedirectResponse(url=target, status_code=302)

    raw_scopes = [str(v) for v in form.getlist("granted_scope")]
    granted_scopes = [s for s in VALID_MCP_SCOPES if s in raw_scopes]
    if not granted_scopes or (
        SCOPE_MCP_RECONCILIATION in granted_scopes and SCOPE_MCP_READ not in granted_scopes
    ):
        return _render_authorize_page(
            client_name=client.client_name,
            redirect_uri=redirect_uri,
            scopes=granted_scopes or [SCOPE_MCP_READ],
            csrf_token=_make_csrf_token(hidden),
            hidden_fields=hidden,
            email=email,
            error=(
                "核对银行账单需同时勾选 mcp:read。"
                if granted_scopes else "请至少勾选一项权限（例如 mcp:read）。"
            ),
        )

    user = db.scalar(select(User).where(User.email == email))
    if user is None or not user.is_enabled or not verify_password(password, user.password_hash):
        return _render_authorize_page(
            client_name=client.client_name,
            redirect_uri=redirect_uri,
            scopes=granted_scopes,
            csrf_token=_make_csrf_token(hidden),
            hidden_fields=hidden,
            email=email,
            error="邮箱或密码不正确。",
        )

    if user.totp_enabled:
        if not totp_code:
            return _render_authorize_page(
                client_name=client.client_name,
                redirect_uri=redirect_uri,
                scopes=granted_scopes,
                csrf_token=_make_csrf_token(hidden),
                hidden_fields=hidden,
                email=email,
                error="该账号已启用两步验证，请输入 6 位动态验证码。",
                need_totp=True,
            )
        if not user.totp_secret_encrypted or not verify_totp_code(
            decrypt_totp_secret(user.totp_secret_encrypted), totp_code
        ):
            return _render_authorize_page(
                client_name=client.client_name,
                redirect_uri=redirect_uri,
                scopes=granted_scopes,
                csrf_token=_make_csrf_token(hidden),
                hidden_fields=hidden,
                email=email,
                error="两步验证码错误，请重试。",
                need_totp=True,
            )

    now = datetime.now(timezone.utc)
    raw_code = secrets.token_urlsafe(32)
    db.add(
        OAuthAuthorizationCode(
            code_hash=hash_token(raw_code),
            client_id=client.client_id,
            user_id=user.id,
            redirect_uri=redirect_uri,
            scopes_json=json.dumps(granted_scopes),
            code_challenge=code_challenge,
            code_challenge_method="S256",
            resource=resource or None,
            expires_at=now + timedelta(seconds=AUTH_CODE_TTL_SECONDS),
            created_at=now,
        )
    )
    db.commit()

    logger.info(
        "mcp.oauth.authorize.approved user=%s client_id=%s scopes=%s",
        user.id,
        client.client_id,
        ",".join(granted_scopes),
    )
    target = _append_query_params(redirect_uri, {"code": raw_code, "state": state})
    return RedirectResponse(url=target, status_code=302)


# --------------------------------------------------------------------------- #
# 4. Token Endpoint (authorization_code + refresh_token)
# --------------------------------------------------------------------------- #


async def _parse_token_request(request: Request) -> dict[str, str]:
    ctype = (request.headers.get("content-type") or "").lower()
    if "application/json" in ctype:
        try:
            raw = await request.json()
            if isinstance(raw, dict):
                return {str(k): "" if v is None else str(v) for k, v in raw.items()}
        except Exception:
            return {}
    try:
        form = await request.form()
        return {str(k): str(v) for k, v in form.items()}
    except Exception:
        return {}


def _extract_client_credentials(request: Request, params: dict[str, str]) -> tuple[str, str | None]:
    auth_header = request.headers.get("authorization") or ""
    if auth_header.lower().startswith("basic "):
        try:
            decoded = base64.b64decode(auth_header[6:].strip()).decode("utf-8")
            cid, _, csec = decoded.partition(":")
            if cid:
                return cid, csec
        except Exception:
            pass
    return params.get("client_id", "").strip(), params.get("client_secret")


def _authenticate_client(
    db: Session, client_id: str, client_secret: str | None
) -> tuple[OAuthClient | None, JSONResponse | None]:
    if not client_id:
        return None, _oauth_error("invalid_client", "Missing client_id", status_code=401)
    client = db.scalar(select(OAuthClient).where(OAuthClient.client_id == client_id))
    if client is None:
        return None, _oauth_error("invalid_client", "Unknown client_id", status_code=401)
    if client.token_endpoint_auth_method != "none":
        if not client_secret or not client.client_secret_hash:
            return None, _oauth_error("invalid_client", "Missing client_secret", status_code=401)
        if not hmac.compare_digest(hash_token(client_secret), client.client_secret_hash):
            return None, _oauth_error("invalid_client", "Invalid client_secret", status_code=401)
    return client, None


def _issue_oauth_tokens(
    db: Session,
    *,
    client_id: str,
    user_id: str,
    scopes: list[str],
    resource: str | None,
) -> JSONResponse:
    now = datetime.now(timezone.utc)
    access_plain, access_hash, access_prefix = generate_oauth_token(OAUTH_ACCESS_PREFIX)
    refresh_plain, refresh_hash, _ = generate_oauth_token(OAUTH_REFRESH_PREFIX)
    db.add(
        OAuthToken(
            id=str(uuid4()),
            client_id=client_id,
            user_id=user_id,
            access_token_hash=access_hash,
            access_token_prefix=access_prefix,
            refresh_token_hash=refresh_hash,
            scopes_json=json.dumps(scopes),
            resource=resource,
            expires_at=now + timedelta(seconds=ACCESS_TOKEN_TTL_SECONDS),
            refresh_expires_at=now + timedelta(seconds=REFRESH_TOKEN_TTL_SECONDS),
            created_at=now,
        )
    )
    db.commit()
    return JSONResponse(
        status_code=200,
        content={
            "access_token": access_plain,
            "token_type": "Bearer",
            "expires_in": ACCESS_TOKEN_TTL_SECONDS,
            "refresh_token": refresh_plain,
            "scope": " ".join(scopes),
        },
        headers={"Cache-Control": "no-store", "Pragma": "no-cache"},
    )


@router.post("/oauth/token", include_in_schema=False)
async def oauth_token(request: Request, db: Session = Depends(get_db)) -> JSONResponse:
    params = await _parse_token_request(request)
    grant_type = params.get("grant_type", "").strip()
    client_id, client_secret = _extract_client_credentials(request, params)

    client, err = _authenticate_client(db, client_id, client_secret)
    if err is not None or client is None:
        return err

    now = datetime.now(timezone.utc)

    if grant_type == "authorization_code":
        code = params.get("code", "").strip()
        redirect_uri = params.get("redirect_uri", "").strip()
        code_verifier = params.get("code_verifier", "").strip()
        resource = params.get("resource", "").strip() or None
        if not code or not redirect_uri or not code_verifier:
            return _oauth_error("invalid_request", "Missing code, redirect_uri, or code_verifier")

        code_row = db.scalar(
            select(OAuthAuthorizationCode).where(
                OAuthAuthorizationCode.code_hash == hash_token(code)
            )
        )
        if code_row is None or code_row.used_at is not None:
            return _oauth_error("invalid_grant", "Authorization code is invalid or already used")
        if _as_utc(code_row.expires_at) < now:
            return _oauth_error("invalid_grant", "Authorization code expired")
        if code_row.client_id != client.client_id:
            return _oauth_error("invalid_grant", "Authorization code was issued to another client")
        if code_row.redirect_uri != redirect_uri:
            return _oauth_error("invalid_grant", "redirect_uri mismatch")
        if not _verify_pkce_s256(code_verifier, code_row.code_challenge):
            return _oauth_error("invalid_grant", "Invalid PKCE code_verifier")
        if code_row.resource and resource and code_row.resource != resource:
            return _oauth_error("invalid_target", "resource parameter mismatch")

        user = db.scalar(select(User).where(User.id == code_row.user_id))
        if user is None or not user.is_enabled:
            return _oauth_error("invalid_grant", "User is disabled")

        code_row.used_at = now
        try:
            scopes = json.loads(code_row.scopes_json or "[]")
        except Exception:
            scopes = [SCOPE_MCP_READ]
        return _issue_oauth_tokens(
            db,
            client_id=client.client_id,
            user_id=user.id,
            scopes=scopes,
            resource=code_row.resource or resource,
        )

    if grant_type == "refresh_token":
        refresh_token = params.get("refresh_token", "").strip()
        if not refresh_token:
            return _oauth_error("invalid_request", "Missing refresh_token")

        token_row = db.scalar(
            select(OAuthToken).where(
                OAuthToken.refresh_token_hash == hash_token(refresh_token)
            )
        )
        if token_row is None or token_row.revoked_at is not None:
            return _oauth_error("invalid_grant", "Refresh token is invalid or revoked")
        if token_row.client_id != client.client_id:
            return _oauth_error("invalid_grant", "Refresh token was issued to another client")
        if token_row.refresh_expires_at is not None and _as_utc(token_row.refresh_expires_at) < now:
            return _oauth_error("invalid_grant", "Refresh token expired")

        user = db.scalar(select(User).where(User.id == token_row.user_id))
        if user is None or not user.is_enabled:
            return _oauth_error("invalid_grant", "User is disabled")

        try:
            scopes = json.loads(token_row.scopes_json or "[]")
        except Exception:
            scopes = [SCOPE_MCP_READ]

        # Rotate refresh token: revoke the old row and issue a fresh pair
        token_row.revoked_at = now
        return _issue_oauth_tokens(
            db,
            client_id=client.client_id,
            user_id=user.id,
            scopes=scopes,
            resource=token_row.resource,
        )

    return _oauth_error("unsupported_grant_type", f"Unsupported grant_type: {grant_type}")


# --------------------------------------------------------------------------- #
# 5. Token Revocation (RFC 7009)
# --------------------------------------------------------------------------- #


@router.post("/oauth/revoke", include_in_schema=False)
async def oauth_revoke(request: Request, db: Session = Depends(get_db)) -> JSONResponse:
    params = await _parse_token_request(request)
    token = params.get("token", "").strip()
    if token:
        digest = hash_token(token)
        row = db.scalar(
            select(OAuthToken).where(
                or_(
                    OAuthToken.access_token_hash == digest,
                    OAuthToken.refresh_token_hash == digest,
                )
            )
        )
        if row is not None and row.revoked_at is None:
            row.revoked_at = datetime.now(timezone.utc)
            db.commit()
    return JSONResponse(status_code=200, content={})
