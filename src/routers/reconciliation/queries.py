"""Date and pagination parameters for the private statement read endpoints."""

from datetime import date, datetime, timezone
from typing import Annotated, TypeVar

from fastapi import HTTPException, Query
from pydantic import AfterValidator, AwareDatetime, BeforeValidator


def _day(value: str) -> str:
    # Statement JSON stores calendar days, not instants. Keep canonical strings
    # so the database and the in-memory line filter have the same ordering.
    if date.fromisoformat(value).isoformat() != value:
        raise ValueError("Expected YYYY-MM-DD")
    return value


def _require_iso(value: str) -> str:
    # AwareDatetime otherwise accepts numeric Unix timestamps too.
    if value[10:11] not in ("T", "t", " "):
        raise ValueError("Expected an ISO timestamp with a time zone")
    return value


def _utc(value: datetime) -> datetime:
    # SQLite drops the offset on bind. Convert to the stored UTC clock first.
    try:
        return value.astimezone(timezone.utc)
    except OverflowError as exc:
        raise ValueError("Timestamp outside UTC range") from exc


Clock = Annotated[str, Query(pattern=r"^(?:[01][0-9]|2[0-3]):[0-5][0-9]:[0-5][0-9]$")]
Day = Annotated[str, AfterValidator(_day)]
ImportedAt = Annotated[AwareDatetime, BeforeValidator(_require_iso), AfterValidator(_utc)]
Offset = Annotated[int | None, Query(ge=0, le=2**63 - 1)]
Limit = Annotated[int | None, Query(ge=1, le=2**63 - 1)]

_Bound = TypeVar("_Bound", str, datetime)


def check_range(lower: _Bound | None, upper: _Bound | None) -> None:
    if lower is not None and upper is not None and lower > upper:
        raise HTTPException(422, "INVALID_DATE_RANGE")
