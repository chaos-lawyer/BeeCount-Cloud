"""MCP tool schemas, permissions and cross-transport bank statement review."""

import asyncio
import base64
from types import SimpleNamespace

import httpx
import pytest
from mcp.server.fastmcp.exceptions import ToolError
from sqlalchemy import select
from test_statement_mailbox import delivery
from test_statement_mailbox import folder as folder
from test_statement_reconciliation import (
    CREATE,
    ROOT,
    _bound,
    _commit,
    _draft,
    _mail,
    _mobile_tx,
    _ok,
    _preview,
    _pull,
    _upload,
)
from test_statement_reconciliation import api as api

from src import _mcp_internal_client
from src.mcp import server, statement_tools
from src.models import MCPCallLog, User

READ = {"mcp:read", "mcp:reconciliation"}
WRITE = READ | {"mcp:write"}
TOOLS = server.mcp._tool_manager._tools


@pytest.fixture
def call(api, monkeypatch):
    """Run registered FastMCP tools with genuine REST dependencies and private SQLite."""
    client, sessions, _ = api
    monkeypatch.setattr(server, "SessionLocal", sessions)
    with sessions() as db:
        users = {u.id: u for u in db.scalars(select(User))}

    async def invoke(name, args, owner, scopes):
        context = SimpleNamespace(
            request_context=SimpleNamespace(
                request=SimpleNamespace(
                    scope={"bc_mcp_user": users[owner], "bc_mcp_scopes": scopes}
                )
            )
        )
        async with httpx.AsyncClient(
            transport=httpx.ASGITransport(app=client.app), base_url="http://test"
        ) as internal:
            monkeypatch.setattr(_mcp_internal_client, "_client", internal)
            try:
                return await TOOLS[name].run(args, context=context)
            finally:
                # Finish the asynchronous call-log insert before checking the DB.
                await asyncio.gather(
                    *(t for t in asyncio.all_tasks() if t != asyncio.current_task())
                )

    def run(name, *, owner="owner", scopes=WRITE, **kwargs):
        return asyncio.run(invoke(name, kwargs, owner, scopes))

    return run


def test_statement_tools_are_typed_and_separate_from_generic_import():
    for tool in [*statement_tools.READ_FUNCTIONS, *statement_tools.WRITE_FUNCTIONS]:
        schema = TOOLS[tool.__name__].parameters
        assert not {"user", "ctx", "url", "headers", "file_path"} & schema["properties"].keys()
    assert TOOLS["get_statement"].annotations.readOnlyHint
    assert TOOLS["check_statement_mailbox"].annotations.openWorldHint
    assert TOOLS["commit_statement"].annotations.destructiveHint
    assert TOOLS["commit_statement"].annotations.idempotentHint
    assert (
        TOOLS["save_statement_drafts"].parameters["$defs"]["Draft"]["additionalProperties"] is False
    )


def test_old_grants_and_write_only_cannot_access_private_statements(call, api):
    for scopes, missing in [
        ({"mcp:read", "mcp:write"}, "mcp:reconciliation"),
        ({"mcp:write", "mcp:reconciliation"}, "mcp:read"),
    ]:
        with pytest.raises(ToolError, match=missing):
            call("list_statements", scopes=scopes)
        with pytest.raises(ToolError, match=missing):
            call("upload_statement", content_base64="xx", scopes=scopes)
    with pytest.raises(ToolError, match="mcp:write"):
        call("upload_statement", content_base64="xx", scopes=READ)
    with pytest.raises(ToolError, match="mcp:write"):
        call("check_statement_mailbox", scopes=READ)
    _, bound = _bound(api[0])
    sid = bound["id"]
    assert call("list_statements", owner="other")["items"] == []
    with pytest.raises(ToolError, match="STATEMENT_NOT_FOUND"):
        call("get_statement", statement_id=sid, owner="other")
    with pytest.raises(ToolError, match="STATEMENT_NOT_FOUND"):
        call(
            "save_statement_drafts",
            statement_id=sid,
            version=bound["version"],
            drafts={bound["lines"][0]["id"]: CREATE},
            owner="other",
        )
    with pytest.raises(ToolError, match="mcp:write"):
        call(
            "save_statement_drafts",
            statement_id=sid,
            version=bound["version"],
            drafts={bound["lines"][0]["id"]: CREATE},
            scopes=READ,
        )


def test_upload_and_dates_are_shared_with_web(call, api):
    c, _, notify = api
    raw = _mail()
    uploaded = call("upload_statement", content_base64=base64.b64encode(raw).decode())
    assert uploaded["verified"] and not uploaded["duplicate"]
    assert _ok(_upload(c, raw))["duplicate"]
    notify.assert_awaited_once_with("owner", {"type": "statement_inbox_change"})
    older = _ok(_upload(c, _mail(year=2030)))
    assert call("list_statements", scopes=READ, limit=1) == {
        "items": [_ok(c.get(ROOT + "/statements"))[0]],
        "next_offset": 1,
    }
    assert call("list_statements", limit=1, offset=1)["items"][0]["id"] == older["id"]
    page = call("list_statements", period_from="2031-01-01", imported_to=uploaded["uploaded_at"])
    assert [s["id"] for s in page["items"]] == [uploaded["id"]]
    sid = uploaded["id"]
    desc = call("get_statement", scopes=READ, statement_id=sid, date_to="2031-01-08", limit=1)
    assert desc["lines"][0]["date"] == "2031-01-08"
    assert desc["filtered_total"] == 3 and desc["next_offset"] == 1
    assert (
        call(
            "get_statement",
            statement_id=sid,
            date_field="posted",
            order="asc",
            date_from="2031-01-03",
        )["lines"][0]["date"]
        == "2031-01-03"
    )
    with pytest.raises(ToolError, match="INVALID_DATE_RANGE"):
        call("list_statements", period_from="2032-01-01", period_to="2031-01-01")
    with pytest.raises(ToolError, match="INVALID_BINDINGS"):
        call(
            "bind_statement_accounts",
            statement_id=sid,
            version=uploaded["version"],
            ledger_id="shared",
            bindings={"0033": "card"},
        )
    bound = call(
        "bind_statement_accounts",
        statement_id=sid,
        version=uploaded["version"],
        ledger_id="mine",
        bindings={"0033": "card"},
    )
    assert bound["status"] == "pending" and "lines" not in bound
    assert not _pull(c)


def test_commit_needs_approval_and_exact_preview_replays_with_web(call, api):
    c, sessions, _ = api
    path, s = _bound(c)
    sid = s["id"]
    first, second, *_ = [row["id"] for row in s["lines"]]
    note = "Synthetic revised note"
    edited = call(
        "save_statement_drafts",
        statement_id=sid,
        version=s["version"],
        drafts={first: {**CREATE, "draft_note": note}, second: {"draft_note": "Later"}},
    )
    selection = dict(statement_id=sid, line_ids=[first], version=edited["version"])
    preview = call("preview_statement", **selection)
    assert preview["items"][0]["after"]["note"] == note
    assert preview["impacts"] == {"card": -1234}
    commit = dict(**selection, preview_id=preview["preview_id"], idempotency_key="synthetic-key")
    assert call("commit_statement", **commit)["status"] == "confirmation_required"
    with pytest.raises(ToolError):
        call("commit_statement", **commit, confirm="true")
    with pytest.raises(ToolError, match="PREVIEW_CHANGED"):
        call("commit_statement", **{**commit, "preview_id": "0" * 64}, confirm=True)
    assert not _pull(c)
    receipt = call("commit_statement", **commit, confirm=True)
    assert receipt["processed"] == 1
    assert call("commit_statement", **commit, confirm=True) == receipt
    body = {k: commit[k] for k in ["version", "line_ids", "preview_id"]}
    assert _ok(_commit(c, path, body, key="synthetic-key")) == receipt
    with pytest.raises(ToolError, match="IDEMPOTENCY_CONFLICT"):
        call("commit_statement", **{**commit, "line_ids": [second]}, confirm=True)
    with pytest.raises(ToolError, match="STALE_VERSION"):
        call("preview_statement", **selection)
    assert _ok(c.get(path))["lines"][1]["draft"] == {"draft_note": "Later"}
    reopen = dict(statement_id=sid, version=receipt["version"], line_ids=[first])
    assert call("reopen_statement_lines", **reopen)["status"] == "confirmation_required"
    assert call("reopen_statement_lines", **reopen, confirm=True)["processed"] == 0
    assert _ok(c.get(path))["lines"][0]["draft"] == {"draft_note": note}
    assert len(_pull(c)) == 1
    assert _pull(c)[0]["payload"]["note"] == note
    with sessions() as db:
        logs = list(db.scalars(select(MCPCallLog)))
        assert {row.status for row in logs} == {"ok", "error"}
        assert all(row.args_summary is None and row.error_message is None for row in logs)


def test_web_draft_mcp_correction_and_cross_transport_replay(call, api):
    c, _, _ = api
    _mobile_tx(c, "recorded", 2, 10, "水果铺")
    _mobile_tx(c, "unmatched", 20, 100, "Unrelated shop")
    path, s = _bound(c)
    sid = s["id"]
    info = call("get_statement", statement_id=sid, ledger_only=True)
    assert [tx["id"] for tx in info["ledger_only"]] == ["unmatched"]
    assert "lines" not in info
    matches = call("search_statement_transactions", statement_id=sid, q="水果铺", scopes=READ)
    (tx,) = matches["items"]
    first = s["lines"][0]["id"]
    selected = _draft(
        c,
        path,
        s["version"],
        {
            first: dict(
                action="update",
                tx_id=tx["id"],
                revision=tx["revision"],
                fields=["amount"],
                write_note=True,
                draft_note="Revised",
            )
        },
    )
    preview, body = _preview(c, path, selected)
    assert preview["items"][0]["before"]["note"] == "水果铺"
    result = call(
        "commit_statement", statement_id=sid, **body, idempotency_key="cross", confirm=True
    )
    assert _ok(_commit(c, path, body, key="cross")) == result
    assert _pull(c)[-1]["payload"]["note"] == "Revised"


def test_imap_check_reuses_owner_cooldown_and_dedup(call, api, folder):
    assert call("get_statement_mailbox", scopes=READ)["state"] == "waiting"
    assert call("check_statement_mailbox", owner="other") == {"enabled": False}
    assert folder.calls == 0
    assert folder.tick()
    folder.messages[2] = delivery()
    folder.uidnext = 3
    folder.due()
    assert call("check_statement_mailbox")["added"] == 1
    with pytest.raises(ToolError, match="MAILBOX_BUSY"):
        call("check_statement_mailbox")
    assert _ok(_upload(api[0]))["duplicate"]
    assert call("list_statements")["items"][0]["source"] == "imap"


def test_rejects_invalid_mail_size_and_path(call, monkeypatch):
    monkeypatch.setattr(statement_tools, "MAX_STATEMENT_BYTES", 5)
    for value in ["", "!", base64.b64encode(b"bad").decode()]:
        with pytest.raises(ToolError, match="INVALID_STATEMENT"):
            call("upload_statement", content_base64=value)
    for size in [6, 7]:
        with pytest.raises(ToolError, match="STATEMENT_TOO_LARGE"):
            call("upload_statement", content_base64=base64.b64encode(b"x" * size).decode())
    with pytest.raises(ToolError):
        call("get_statement", statement_id="../../profile")
    assert call("list_statements")["items"] == []
