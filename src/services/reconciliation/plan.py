"""Compute exact field changes and account deltas, then re-compute them under lock."""

from __future__ import annotations

import hashlib
import hmac
import json
from collections import Counter
from dataclasses import dataclass
from datetime import date, datetime, time
from typing import Any

from fastapi import HTTPException

from ...config import get_settings
from ...models import StatementLine
from .matching import (
    Review,
    bank_time,
    binding_key,
    eligible_for_statement,
    instant,
    review_date,
    tx_type,
)


def digest(data: Any) -> str:
    return hashlib.sha256(
        json.dumps(data, sort_keys=True, separators=(",", ":")).encode()
    ).hexdigest()


def _note(facts: dict, draft: dict) -> str | None:
    value = draft.get("draft_note")
    return (facts["note"] if value is None else value).strip() or None


def _date(facts: dict, draft: dict) -> date:
    raw = draft.get("date")
    day = review_date(raw if raw is not None else facts["date"] or facts["posted"])
    if day is None:
        raise HTTPException(422, "INVALID_DATE")
    return day


def _check_category(review: Review, draft: dict, kind: str) -> str:
    category_id = draft.get("category_id")
    if not category_id or review.categories.get(category_id, {}).get("kind") != kind:
        raise HTTPException(422, "INVALID_CATEGORY")
    return category_id


def _new_fields(review: Review, line: StatementLine, card: str) -> dict:
    f, d = line.facts, line.draft or {}
    if f["kind"] not in ("repayment", "refund", "expense", "income", "interest"):
        raise HTTPException(422, "INVALID_ACTION")
    if not (d.get("reason") or "").strip() and any(
        t["account_id"] == card and t["amount_minor"] == abs(f["amount_minor"])
        for t in review.matches[line.id]
    ):
        raise HTTPException(409, "POSSIBLE_DUPLICATE")
    fields: dict[str, Any] = {
        "tx_type": tx_type(f),
        "amount": abs(f["amount_minor"]) / 100,
        "currency_code": review.summary["currency"],
        "happened_at": instant(
            _date(f, d), time.fromisoformat(f["time"]) if f.get("time") else time(12)
        ).isoformat(),
        "note": _note(f, d),
    }
    if f["kind"] == "repayment":
        origin = d.get("from_account_id")
        if origin not in review.accounts or origin == card:
            raise HTTPException(422, "INVALID_ACCOUNT")
        fields.update(from_account_id=origin, to_account_id=card, financial_details={"is_repayment": True})
    else:
        fields["account_id"] = card
        if f["kind"] == "refund":
            original = review.infos.get(d.get("original_id") or "")
            if not original or original["type"] != "expense":
                raise HTTPException(422, "INVALID_ORIGINAL")
            fields["financial_details"] = {
                "settlement_kind": "refund",
                "original_transaction_id": original["id"],
            }
        else:
            fields["category_id"] = _check_category(review, d, tx_type(f))
    return fields


def _update_fields(review: Review, line: StatementLine, card: str, before: dict) -> dict:
    f, d = line.facts, line.draft or {}
    changed = set(d.get("fields") or [])
    if changed and (not before["editable"] or f["kind"] not in ("expense", "income", "interest")):
        raise HTTPException(422, "INVALID_ACTION")
    fields: dict[str, Any] = {}
    if "amount" in changed:
        fields["amount"] = abs(f["amount_minor"]) / 100
    if "date" in changed:
        previous = review.txs[before["id"]]
        fields["happened_at"] = instant(
            _date(f, d), bank_time(previous.happened_at).time()
        ).isoformat()
    if "account" in changed:
        fields["account_id"] = card
    if "category" in changed:
        fields["category_id"] = _check_category(review, d, tx_type(f))
    if d.get("write_note"):
        fields["note"] = _note(f, d)
    if not fields:
        raise HTTPException(422, "INVALID_ACTION")
    return fields


def _after(review: Review, f: dict, card: str, before: dict | None, fields: dict) -> dict:
    after = (
        dict(before)
        if before
        else {
            "id": "",
            "revision": 0,
            "type": tx_type(f),
            "reason": "new",
            "editable": False,
            "category_id": None,
            "category_name": None,
        }
    )
    if "note" in fields:
        after["note"] = fields["note"]
    if "amount" in fields:
        after["amount_minor"] = abs(f["amount_minor"])
    if "happened_at" in fields:
        local = bank_time(datetime.fromisoformat(fields["happened_at"]))
        after.update(
            date=local.date().isoformat(),
            time=local.strftime("%H:%M:%S" if f.get("time") else "%H:%M"),
        )
    if "category_id" in fields:
        category = review.categories[fields["category_id"]]
        after.update(category_id=category["id"], category_name=category["name"])
    if sender := fields.get("from_account_id"):
        after.update(from_account_id=sender, from_account_name=review.accounts[sender]["name"])
    after.update(account_id=card, account_name=review.accounts[card]["name"])
    return after


@dataclass
class Decision:
    line: StatementLine
    card: str
    fields: dict
    before: dict | None
    after: dict | None


def _decision(review: Review, line: StatementLine) -> Decision:
    f, d = line.facts, line.draft or {}
    card = review.statement.bindings[binding_key(f)]
    action = d.get("action")
    if line.result or not f["included"]:
        raise HTTPException(409, "STALE_VERSION")
    if action == "ignore":
        if not (d.get("reason") or "").strip():
            raise HTTPException(422, "INVALID_ACTION")
        return Decision(line, card, {}, None, None)
    if line.id in review.duplicate_orders:
        raise HTTPException(409, "ALREADY_LINKED")
    if action == "create":
        fields = _new_fields(review, line, card)
        return Decision(line, card, fields, None, _after(review, f, card, None, fields))
    if action not in ("link", "update"):
        raise HTTPException(422, "INVALID_ACTION")
    before = review.infos.get(d.get("tx_id") or "")
    if not before or before["revision"] != d.get("revision"):
        raise HTTPException(409, "TRANSACTION_CHANGED")
    if before["type"] != tx_type(f) or not eligible_for_statement(review.txs[before["id"]]):
        raise HTTPException(422, "INVALID_ACTION")
    if before["id"] in review.used:
        # Only an explicitly selected, matching payment at another source can
        # share a transaction. A second confirmation may never edit it.
        if action != "link" or not any(
            t["id"] == before["id"] and t["reason"] == "reconciled" for t in review.matches[line.id]
        ):
            raise HTTPException(409, "ALREADY_LINKED")
        before = dict(before, reason="reconciled", editable=False)
    fields = _update_fields(review, line, card, before) if action == "update" else {}
    if (
        before["amount_minor"] != abs(f["amount_minor"])
        and "amount" not in fields
        and d.get("reason") != "keep_difference"
    ):
        raise HTTPException(422, "INVALID_ACTION")
    if fields.get("account_id", before["account_id"]) != card:
        raise HTTPException(422, "INVALID_ACCOUNT")
    return Decision(line, card, fields, before, _after(review, f, card, before, fields))


def make_plan(review: Review, ids: list[str]) -> tuple[list[Decision], dict]:
    review.require_bound()
    lines = {line.id: line for line in review.lines}
    if len(set(ids)) != len(ids) or not set(ids).issubset(lines):
        raise HTTPException(422, "INVALID_ACTION")
    decisions = [_decision(review, lines[key]) for key in ids]
    targets: set[str] = set()
    origins: set[str] = set()
    impacts: Counter[str] = Counter()
    items, evidence = [], []
    for decision in decisions:
        line, before, after = decision.line, decision.before, decision.after
        d = line.draft or {}
        if before:
            if before["id"] in targets:
                raise HTTPException(409, "ALREADY_LINKED")
            targets.add(before["id"])
        if d["action"] == "create" and d.get("original_id"):
            origins.add(d["original_id"])
        if after and decision.fields:
            if before and before["type"] == "expense":
                impacts[before["account_id"]] += before["amount_minor"]
            elif before and before["type"] == "income":
                impacts[before["account_id"]] -= before["amount_minor"]
            if after["type"] == "expense":
                impacts[decision.card] -= after["amount_minor"]
            elif after["type"] == "income" or not before:
                impacts[decision.card] += after["amount_minor"]
                if after["type"] == "transfer":
                    impacts[after["from_account_id"]] -= after["amount_minor"]
        items.append({"line_id": line.id, "action": d["action"], "before": before, "after": after})
        # Include all potential matches, even those beyond the initial display limit.
        evidence.append(
            (
                line.id,
                d,
                decision.fields,
                [(t["id"], t["revision"], t["reason"]) for t in review.matches[line.id]],
            )
        )
    if any(
        x.before and x.before["id"] in origins and x.fields.keys() - {"note"} for x in decisions
    ):
        raise HTTPException(409, "TRANSACTION_CHANGED")
    result = {"items": items, "impacts": {k: v for k, v in impacts.items() if k and v}}
    signature = digest(
        [
            review.statement.user_id,
            review.statement.id,
            review.statement.version,
            review.statement.ledger_id,
            review.statement.bindings,
            evidence,
            result,
            [review.infos.get(key) for key in sorted(origins)],
        ]
    )
    token = hmac.new(
        get_settings().jwt_secret.encode(), b"review-v1:" + signature.encode(), "sha256"
    )
    return decisions, dict(result, preview_id=token.hexdigest())
