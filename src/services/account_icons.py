"""Small, self-contained account artwork shared by Web, sync and profile groups."""

from __future__ import annotations

import base64
import io
import re
from typing import Annotated, Literal, get_args

import regex
from PIL import Image
from pydantic import AfterValidator, BaseModel, ConfigDict, Field, field_validator, model_validator

_PREFIX = "data:image/png;base64,"
_MAX_BYTES = 24 * 1024
_EMOJI = regex.compile(
    r"(?=\X\Z)(?:\p{Regional_Indicator}{2}|[#*0-9]\ufe0f?\u20e3|"
    r"\p{Extended_Pictographic}[\ufe0e\ufe0f]?\p{Emoji_Modifier}?"
    r"(?:\u200d\p{Extended_Pictographic}[\ufe0e\ufe0f]?\p{Emoji_Modifier}?)*"
    r"(?:[\U000e0020-\U000e007e]+\U000e007f)?)"
)


def _thumbnail(value: str) -> bool:
    # Never resolve URLs or load unbounded images. Accept only the small,
    # single-frame, metadata-free PNG produced by the two client renderers.
    if not value.startswith(_PREFIX) or len(value) > len(_PREFIX) + 4 * (_MAX_BYTES // 3):
        return False
    try:
        raw = base64.b64decode(value[len(_PREFIX) :], validate=True)
        if not raw.startswith(b"\x89PNG\r\n\x1a\n"):
            return False
        pos = 8
        while pos + 12 <= len(raw):
            size = int.from_bytes(raw[pos : pos + 4], "big")
            kind = raw[pos + 4 : pos + 8]
            if kind not in {
                b"IHDR",
                b"IDAT",
                b"IEND",
                b"pHYs",
                b"sRGB",
                b"gAMA",
                b"cHRM",
                b"sBIT",
                b"PLTE",
                b"tRNS",
            }:
                return False
            pos += size + 12
            if kind == b"IEND":
                break
        if pos != len(raw) or raw[-8:-4] != b"IEND":
            return False
        with Image.open(io.BytesIO(raw), formats=["PNG"]) as image:
            if image.size != (64, 64):
                return False
            image.verify()
        with Image.open(io.BytesIO(raw), formats=["PNG"]) as image:
            image.load()
        return True
    except (OSError, SyntaxError, ValueError, Image.DecompressionBombError, OverflowError):
        return False


def validate_icon(value: str) -> str:
    if re.fullmatch(r"[a-z0-9]{1,32}", value):
        return value
    if value.startswith("emoji:") and len(value) <= 22 and _EMOJI.fullmatch(value[6:]):
        return value
    if _thumbnail(value):
        return value
    raise ValueError("Invalid account icon")


AccountIcon = Annotated[str, AfterValidator(validate_icon)]
DefaultGroup = Literal["daily", "liability", "investment", "fixed_receivable"]
# Earlier releases allowed "ungrouped" as a custom ID. Use a disjoint namespace.
_SYSTEM_IDS = {*get_args(DefaultGroup), "@ungrouped"}
GroupId = Annotated[str, Field(pattern=r"^[a-zA-Z0-9_-]{1,64}$")]
AccountId = Annotated[str, Field(min_length=1, max_length=255, pattern=r"^[^\s\x00-\x1f]+$")]


class CustomAccountGroup(BaseModel):
    model_config = ConfigDict(extra="forbid")
    id: GroupId
    name: str = Field(min_length=1, max_length=32)
    icon: AccountIcon | None = None
    account_ids: list[AccountId] = Field(max_length=5000)

    @field_validator("name")
    @classmethod
    def clean_name(cls, value: str) -> str:
        if not value.strip() or any(ord(c) < 32 for c in value):
            raise ValueError("Invalid group name")
        return value.strip()


class AccountGroupLayout(BaseModel):
    """Private layout. Account IDs are opaque and may reach sync after the profile."""

    model_config = ConfigDict(extra="forbid")
    version: int = Field(strict=True, ge=0, le=2**53 - 2)
    groups: list[CustomAccountGroup] = Field(max_length=100)
    default_icons: dict[DefaultGroup, AccountIcon] = Field(default_factory=dict)
    group_order: list[GroupId | Literal["@ungrouped"]] = Field(default_factory=list, max_length=105)
    account_order: list[AccountId] = Field(default_factory=list, max_length=5000)
    removed_defaults: list[DefaultGroup] = Field(default_factory=list, max_length=4)

    @field_validator("group_order", "account_order", "removed_defaults")
    @classmethod
    def unique_keys(cls, keys: list[str]) -> list[str]:
        if len(keys) != len(set(keys)):
            raise ValueError("Duplicate asset layout key")
        return keys

    @model_validator(mode="after")
    def validate_groups(self) -> AccountGroupLayout:
        ids = {g.id for g in self.groups}
        if len(ids) != len(self.groups) or ids.intersection(_SYSTEM_IDS):
            raise ValueError("Duplicate or reserved group id")
        if set(self.group_order) - ids - _SYSTEM_IDS:
            raise ValueError("Unknown group in asset order")
        if len({g.name.casefold() for g in self.groups}) != len(self.groups):
            raise ValueError("Duplicate group name")
        accounts = [key for g in self.groups for key in g.account_ids]
        if len(accounts) > 5000 or len(set(accounts)) != len(accounts):
            raise ValueError("Duplicate or excessive group memberships")
        return self

    def next_revision(self, previous: dict | None) -> dict:
        """A legacy group editor omits sort fields. An explicit [] resets them."""
        data = self.model_dump()
        data["version"] += 1
        for key in ("group_order", "account_order", "removed_defaults"):
            if key not in self.model_fields_set:
                if previous and key in previous:
                    data[key] = previous[key]
                else:
                    data.pop(key)
        if "group_order" in data:
            # A legacy editor can still delete a previously ranked custom group.
            valid = _SYSTEM_IDS.union(g.id for g in self.groups)
            data["group_order"] = [key for key in data["group_order"] if key in valid]
        return data
