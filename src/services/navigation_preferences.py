"""Private navigation, startup ledger and per-ledger artwork."""

from typing import Annotated, Literal

from fastapi import HTTPException
from pydantic import BaseModel, ConfigDict, Field, StrictBool, field_validator

from .account_icons import AccountIcon

_PROTECTED = (
    "web_navigation", "web_navigation_version",
    "ledger_icons", "ledger_icons_version",
    "default_ledger_id", "default_ledger_id_version",
)
LedgerKey = Annotated[str, Field(min_length=1, max_length=128, pattern=r"^[^\x00-\x1f\x7f]+$")]


class NavigationItem(BaseModel):
    model_config = ConfigDict(extra="forbid")
    key: Literal[
        "overview", "transactions", "accounts", "categories", "tags",
        "budgets", "recurring", "reconciliation", "ledgers", "attachments",
    ]
    visible: StrictBool


class NavigationPatch(BaseModel):
    web_navigation: list[NavigationItem] | None = Field(default=None, min_length=1, max_length=10)
    # Use the same external ID as /read/ledgers. A new device may set an icon
    # before the first ledger upload, just like it can configure account groups.
    ledger_icons: dict[LedgerKey, AccountIcon | None] | None = Field(default=None, max_length=256)
    # This personal preference may arrive before a newly created ledger.
    # Readers resolve it only against their own accessible ledger list.
    default_ledger_id: LedgerKey | None = None
    initialize_preferences: StrictBool = False

    @field_validator("default_ledger_id")
    @classmethod
    def valid_default(cls, value: str | None) -> str | None:
        if value is not None and not value.strip():
            raise ValueError("Empty ledger ID")
        return value

    @field_validator("web_navigation")
    @classmethod
    def unique_pages(cls, items: list[NavigationItem] | None) -> list[NavigationItem] | None:
        if items and len({item.key for item in items}) != len(items):
            raise ValueError("Duplicate navigation page")
        return items

    def apply_navigation(self, saved: dict, appearance: dict) -> None:
        # Old clients send full appearance objects, including on theme reset.
        # Never accept those copies as edits to the individually owned fields.
        for key in _PROTECTED:
            if key in saved:
                appearance[key] = saved[key]
            else:
                appearance.pop(key, None)

        def replace(key: str, value: list | dict | str | None) -> None:
            if key in saved and saved[key] == value:
                return
            appearance[key] = value
            version = saved.get(key + "_version")
            appearance[key + "_version"] = version + 1 if type(version) is int and version >= 0 else 1

        if self.web_navigation and (not self.initialize_preferences or "web_navigation" not in saved):
            replace("web_navigation", [item.model_dump() for item in self.web_navigation])

        # Missing is a partial update. An explicit null must be acknowledged
        # even on a new profile so offline clients can retire a queued reset.
        if "default_ledger_id" in self.model_fields_set and (
            not self.initialize_preferences or "default_ledger_id" not in saved
        ):
            replace("default_ledger_id", self.default_ledger_id)

        if self.ledger_icons:
            current = saved.get("ledger_icons")
            icons = dict(current) if isinstance(current, dict) else {}
            for ledger_id, icon in self.ledger_icons.items():
                # Explicit null represents a reset. It also keeps an older
                # browser from resurrecting the icon during its first import.
                if not self.initialize_preferences or ledger_id not in icons:
                    icons[ledger_id] = icon
            if len(icons) > 4096 or sum(len(value or "") for value in icons.values()) > 3 * 1024 * 1024:
                raise HTTPException(status_code=422, detail="LEDGER_ICON_LIMIT")
            replace("ledger_icons", icons)
