"""Private statement intake and review. No statement data goes through ledger sync."""

from fastapi import APIRouter

from . import endpoints, inbox

router = APIRouter()
router.include_router(endpoints.router)
router.include_router(inbox.router)

__all__ = ["router"]
