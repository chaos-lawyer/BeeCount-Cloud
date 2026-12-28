"""Post-commit, owner-only notifications. Reconnects can always refetch the inbox."""

import logging

from ...websocket_manager import WSConnectionManager

log = logging.getLogger(__name__)


async def notify_owner(
    manager: WSConnectionManager | None, owner: str, event: dict | None = None
) -> None:
    if manager is None:
        return
    try:
        await manager.broadcast_to_user(owner, event or {"type": "statement_inbox_change"})
    except Exception:
        log.warning("Statement notification unavailable")
