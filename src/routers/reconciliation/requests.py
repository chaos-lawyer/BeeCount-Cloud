from typing import Annotated, Literal

from pydantic import BaseModel, ConfigDict, Field

Identifier = Annotated[str, Field(min_length=1, max_length=255)]


class RequestBody(BaseModel):
    model_config = ConfigDict(extra="forbid")


class Versioned(RequestBody):
    version: int = Field(ge=1)


class BindingRequest(Versioned):
    ledger_id: Identifier
    bindings: dict[str, Identifier] = Field(min_length=1, max_length=100)


class Draft(RequestBody):
    action: Literal["link", "create", "update", "ignore"] | None = None
    draft_note: str | None = None
    write_note: bool = False
    tx_id: Identifier | None = None
    revision: int | None = Field(default=None, ge=0)
    fields: list[Literal["account", "date", "amount", "category"]] = Field(
        default_factory=list, max_length=4
    )
    date: str | None = None
    category_id: Identifier | None = None
    from_account_id: Identifier | None = None
    original_id: Identifier | None = None
    reason: str | None = Field(default=None, max_length=512)


class DraftRequest(Versioned):
    drafts: dict[Identifier, Draft | None] = Field(min_length=1, max_length=1000)


class SearchRequest(RequestBody):
    q: str = Field(default="", max_length=256)
    original: bool = False


class Selection(Versioned):
    line_ids: list[Identifier] = Field(min_length=1, max_length=1000)


class CommitRequest(Selection):
    preview_id: str = Field(pattern=r"^[a-f0-9]{64}$")


class ClosingRequest(Versioned):
    action: Literal["mark", "balance", "close", "reopen"]
    stamp: str = Field(pattern="^[a-f0-9]{64}$")
    tx_id: Identifier | None = None
    state: Literal["pending", "cross_period", "wrong_card", "resolved"] | None = None
    bank_minor: int | None = Field(default=None, strict=True, ge=-9007199254740991, le=9007199254740991)
