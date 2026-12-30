import logging

from fastapi import APIRouter, HTTPException, Query, WebSocket
from starlette.concurrency import run_in_threadpool

from ..database import SessionLocal
from ..deps import DEVICE_REVOKED, require_active_device
from ..security import SCOPE_APP_WRITE, SCOPE_WEB_WRITE, decode_token

logger = logging.getLogger(__name__)

router = APIRouter()


def _check_session(payload: dict) -> None:
    with SessionLocal() as db:
        require_active_device(db, payload)


@router.websocket("/ws")
async def websocket_endpoint(websocket: WebSocket, token: str = Query(default="")) -> None:
    if not token:
        await websocket.close(code=1008)
        return

    try:
        payload = decode_token(token)
        if payload.get("type") != "access":
            await websocket.close(code=1008)
            return
        scopes = payload.get("scopes", [])
        if not isinstance(scopes, list):
            await websocket.close(code=1008)
            return
        normalized = {str(scope) for scope in scopes if isinstance(scope, str)}
        if SCOPE_APP_WRITE not in normalized and SCOPE_WEB_WRITE not in normalized:
            await websocket.close(code=1008)
            return
        user_id = payload.get("sub")
        if not user_id:
            await websocket.close(code=1008)
            return
    except Exception:
        await websocket.close(code=1008)
        return

    try:
        await run_in_threadpool(_check_session, payload)
    except HTTPException as exc:
        if exc.detail == DEVICE_REVOKED:
            # A denial before accept is an opaque HTTP 403 in ASGI. Send a real
            # close frame so a revoked phone can stop retrying this credential.
            await websocket.accept()
            await websocket.close(code=4401, reason=DEVICE_REVOKED)
        else:
            await websocket.close(code=1008)
        return

    manager = websocket.app.state.ws_manager
    device_id = payload["device_id"]
    await manager.connect(user_id, websocket, device_id=device_id)
    logger.info("ws.connect user=%s", user_id)
    try:
        while True:
            msg = await websocket.receive_text()
            # Another worker may have revoked this connection since handshake.
            try:
                await run_in_threadpool(_check_session, payload)
            except HTTPException:
                await manager.disconnect_device(user_id, device_id)
                break
            # Support client-initiated heartbeat: the client sends {"type":"ping"}
            # every ~25s and waits for a pong. If the socket is silently broken,
            # the pong won't arrive and the client's no-frames timer forces a
            # reconnect. Tolerate malformed payloads silently.
            if msg and '"ping"' in msg:
                try:
                    await websocket.send_text('{"type":"pong"}')
                except Exception:
                    break
    except Exception:
        pass
    finally:
        manager.disconnect(user_id, websocket)
        logger.info("ws.disconnect user=%s", user_id)
