"""Typed capability adapters: Context is injected, user identity never comes from arguments."""

from __future__ import annotations

import asyncio
import inspect
from functools import wraps

from mcp.server.fastmcp import Context
from mcp.types import ToolAnnotations

from ..security import SCOPE_MCP_READ, SCOPE_MCP_RECONCILIATION, SCOPE_MCP_WRITE
from .auth import get_mcp_scopes_from_context, require_mcp_scope


def adapter(fn, readonly, public_sig, logged_call, *, statement=False):
    @wraps(fn)
    async def wrapped(ctx: Context, **kwargs):
        if statement:
            # Existing PATs/OAuth grants cannot silently acquire access to bank mail.
            require_mcp_scope(ctx, SCOPE_MCP_RECONCILIATION)
            require_mcp_scope(ctx, SCOPE_MCP_READ)

        async def body(user):
            if inspect.iscoroutinefunction(fn):
                result = await fn(user, **kwargs)
            else:
                result = await asyncio.to_thread(fn, user, **kwargs)
            if fn.__name__ == "get_bookkeeping_context":
                scopes = get_mcp_scopes_from_context(ctx)
                result["pat_scopes"] = sorted(scopes)
                if {SCOPE_MCP_READ, SCOPE_MCP_RECONCILIATION} <= scopes:
                    result["capabilities"].append("statement_reconciliation")
            return result

        return await logged_call(
            ctx,
            name=fn.__name__,
            scope=SCOPE_MCP_READ if readonly else SCOPE_MCP_WRITE,
            kwargs=kwargs,
            private=statement,
            body=body,
        )

    wrapped.__signature__ = public_sig  # type: ignore[attr-defined]  # FastMCP inspects the injected Context.
    wrapped.__annotations__ = {
        param.name: param.annotation for param in public_sig.parameters.values()
    }
    wrapped.__annotations__["return"] = public_sig.return_annotation
    return wrapped


def register_functions(mcp, logged_call, read_functions, write_functions, *, statement=False):
    for function in [*read_functions, *write_functions]:
        read_only = function in read_functions
        signature = inspect.signature(function, eval_str=True)
        params = list(signature.parameters.values())
        params[0] = params[0].replace(name="ctx", annotation=Context)
        public_signature = signature.replace(parameters=params)

        wrapped = adapter(function, read_only, public_signature, logged_call, statement=statement)
        name = function.__name__
        # Preview shares the Web write permission but has no side effects.
        read_hint = (read_only and name != "export_transactions") or name == "preview_statement"
        repeatable = {"retry_operation", "commit_statement", "upload_statement"}
        external = {"parse_receipt", "preview_text_transactions", "check_statement_mailbox"}
        mcp.add_tool(
            wrapped,
            name=name,
            annotations=ToolAnnotations(
                readOnlyHint=read_hint,
                destructiveHint=not read_only and not read_hint,
                idempotentHint=read_hint or name in repeatable,
                openWorldHint=name in external,
            ),
        )
