"""Cloud-owned upcoming reminders, approvals and one-off amounts across devices."""

import asyncio
from datetime import datetime, timedelta, timezone
from uuid import uuid4

import pytest
from sqlalchemy import select
from test_mcp_attachments import ledger as ledger
from test_mcp_attachments import run
from test_recurring_app_cloud import app_session, route, sample, submit

from src.mcp import rule_tools as rules
from src.mcp.tools import write_tools
from src.models import Ledger, LedgerMember, MCPStateRecord, ReadTxProjection, SyncChange
from src.recurring_budget import recurring_reserve


def draft(mode, **fields):
    request = sample()
    request["data"].update(
        starts_at="2020-01-01",
        execution_mode=mode,
        allow_backfill=True,
        **fields,
    )
    return request


def change(row, action="confirm_occurrence", **fields):
    return {
        "action": action,
        "record_id": row["id"],
        "expected_revision": row["revision"],
        "due_at": row["next_due_at"],
        **fields,
    }


def item(ctx, rule_id):
    response = ctx.client.get(route(ctx), headers=ctx.headers).json()
    assert response["occurrence_actions_supported"]
    assert datetime.fromisoformat(response["server_now"]).tzinfo
    return next(row for row in response["items"] if row["id"] == rule_id)


def amounts(ctx):
    with ctx.sessions() as db:
        return list(
            db.scalars(select(ReadTxProjection.amount).order_by(ReadTxProjection.happened_at))
        )


def test_confirmation_amount_is_per_occurrence_and_notices_are_shared(ledger, monkeypatch):
    events = []

    async def capture(*, payload, **kwargs):
        events.append(payload)

    monkeypatch.setattr("src.websocket_manager.broadcast_to_ledger", capture)
    phone = app_session(ledger)
    row = submit(ledger, draft("confirm", reminder_days=3, notify_after=True))
    assert run(rules.run_due_recurring_rules(ledger.user, ledger.ledger_id))["results"] == []
    assert amounts(ledger) == []

    approved = submit(ledger, change(row, amount=19.5, confirm=True), phone)
    assert approved["next_due_at"].startswith("2020-02-05")
    assert approved["data"]["rule"]["transaction"]["amount"] == 32
    assert approved["data"]["rule"]["reminder_days"] == 3
    assert approved["data"]["posted_notice_at"] == row["next_due_at"]
    assert approved["data"]["posted_notice_amount"] == 19.5
    assert approved["data"]["posted_notice_currency"] == "CNY"
    submit(ledger, change(row, amount=44), status=409)
    submit(ledger, change(row, "skip_occurrence"), status=409)
    submit(ledger, change(approved, due_at=row["next_due_at"]), status=409)
    assert amounts(ledger) == [19.5]

    current = item(ledger, row["id"])
    assert current["last_generated_local_date"] == "2020-01-05"
    submit(ledger, change(current, "dismiss_notice"), status=409)
    seen = submit(ledger, change(current, "dismiss_notice", due_at=row["next_due_at"]))
    assert not any(k.startswith("posted_notice_") for k in seen["data"])
    assert seen["next_due_at"] == current["next_due_at"]
    again = submit(ledger, change(seen))
    assert again["data"]["posted_notice_amount"] == 32
    assert again["data"]["executed_count"] == 2
    assert amounts(ledger) == [19.5, 32]
    with ledger.sessions() as db:
        assert (
            len(db.scalars(select(SyncChange).where(SyncChange.entity_type == "transaction")).all())
            == 2
        )
    assert [e["ledgerId"] for e in events if e.get("resource") == "recurring_rule"] == [
        ledger.ledger_id
    ] * 4


def test_early_skip_and_reminder_ack_never_count_as_postings(ledger):
    data = sample()["data"]
    data.update(execution_mode="remind", reminder_days=7)
    row = submit(ledger, sample(data=data))
    submit(ledger, change(row), status=422)
    skipped = submit(ledger, change(row, "skip_occurrence"))
    assert skipped["next_due_at"].startswith("2030-02-05")
    assert skipped["data"]["executed_count"] == 0
    assert item(ledger, row["id"])["last_generated_local_date"] is None
    edited = submit(
        ledger,
        {
            **change(skipped, "update"),
            "data": {**data, "day_of_month": 28},
            "confirm": True,
        },
    )
    assert edited["next_due_at"].startswith("2030-02-28")
    finished = submit(ledger, draft("remind", ends_at="2020-01-06"))
    finished = submit(ledger, change(finished, "skip_occurrence"))
    assert finished["status"] == "completed"
    assert finished["next_due_at"] is None
    assert not finished["data"].get("last_due_at")
    assert not finished["data"].get("posted_notice_at")
    assert amounts(ledger) == []


def test_legacy_clients_and_scheduler_skip_human_queue_before_batch_limit(ledger):
    for mode in ("confirm", "remind"):
        request = draft(mode, reminder_days=0, notify_after=True)
        row = submit(ledger, request)
        assert submit(ledger, request)["id"] == row["id"]
        legacy = dict(request["data"])
        for key in ("execution_mode", "notify_after", "reminder_days"):
            legacy.pop(key)
        updated = submit(
            ledger,
            {
                "action": "update",
                "record_id": row["id"],
                "expected_revision": row["revision"],
                "confirm": True,
                "data": {**legacy, "name": "legacy label edit"},
            },
        )
        rule = updated["data"]["rule"]
        assert rule["execution_mode"] == mode and rule["notify_after"] is True
        assert rule["reminder_days"] == 0

    old_request = sample()
    old_request["data"].update(starts_at="2020-01-06", allow_backfill=True)
    automatic = submit(ledger, old_request)
    # Simulate the exact legacy storage shape (including the pre-upgrade creation hash).
    with ledger.sessions() as db:
        row = db.get(MCPStateRecord, automatic["id"])
        payload = dict(row.data_json)
        payload["rule"] = {
            k: v
            for k, v in payload["rule"].items()
            if k not in {"execution_mode", "reminder_days", "notify_after"}
        }
        row.data_json = payload
        db.commit()
    old_request["data"].update(execution_mode="auto", reminder_days=None, notify_after=False)
    assert submit(ledger, old_request)["id"] == automatic["id"]
    (result,) = run(rules.execute_due_rules(limit=1))
    assert result["rule_id"] == automatic["id"]
    assert amounts(ledger) == [32]
    assert not item(ledger, automatic["id"])["data"].get("posted_notice_at")


def test_mode_aware_reserve_and_auto_notification_on_final_occurrence(ledger):
    for mode in ("confirm", "remind", "auto"):
        row = submit(ledger, draft(mode, notify_after=True, ends_at="2020-01-06"))
    with ledger.sessions() as db:
        book = db.scalar(select(Ledger).where(Ledger.external_id == ledger.ledger_id))
        total, items = recurring_reserve(
            db,
            book,
            datetime(2020, 1, 1, tzinfo=timezone.utc),
            datetime(2020, 2, 1, tzinfo=timezone.utc),
        )
        assert len(items) == 2 and total == 64
    assert len(run(rules.execute_due_rules())) == 1
    current = item(ledger, row["id"])
    assert current["status"] == "completed"
    assert current["data"]["posted_notice_at"] == row["next_due_at"]
    seen = submit(ledger, change(current, "dismiss_notice", due_at=row["next_due_at"]))
    assert seen["status"] == "completed" and "posted_notice_at" not in seen["data"]
    assert amounts(ledger) == [32]


def test_volume_validation_future_dates_and_creation_ownership(ledger):
    for days in (-1, 1.5, 366, True):
        submit(ledger, draft("auto", reminder_days=days), status=422)
    submit(ledger, draft("other"), status=422)
    future = submit(ledger, sample(data={**sample()["data"], "execution_mode": "confirm"}))
    submit(ledger, change(future), status=422)
    row = submit(ledger, draft("confirm", reminder_days=365))
    for amount in (0, -1, True, "Infinity", "NaN"):
        submit(ledger, change(row, amount=amount), status=422)
    submit(ledger, change(row, confirm=False), status=422)
    submit(ledger, change(row, "skip_occurrence", amount=17), status=422)
    submit(ledger, change(row, due_at="2020-01-05"), status=422)
    submit(ledger, change(row, due_at=None), status=422)
    submit(ledger, change(row, record_id=str(uuid4())), status=404)

    editor, _, headers = ledger.register("editor@example.com")
    with ledger.sessions() as db:
        owner = db.scalar(select(Ledger).where(Ledger.external_id == ledger.ledger_id))
        db.add(LedgerMember(ledger_id=owner.id, user_id=editor.id, role="editor"))
        db.commit()
    submit(ledger, change(row), headers, 403)
    submit(ledger, change(row, "skip_occurrence"), headers, 403)
    assert amounts(ledger) == []


def test_mobile_approval_overlap_and_crash_resume_frozen_amount(ledger, monkeypatch):
    row = submit(ledger, draft("confirm", notify_after=True))
    original = write_tools.create_transactions

    async def compete():
        claimed, release = asyncio.Event(), asyncio.Event()

        async def interrupt(*args, **kwargs):
            claimed.set()
            await release.wait()
            await original(*args, **kwargs)
            raise RuntimeError("simulated crash after transaction commit")

        def resolve(action, amount=None):
            return rules.resolve_recurring_occurrence(
                ledger.user,
                ledger.ledger_id,
                action,
                row["id"],
                row["revision"],
                datetime.fromisoformat(row["next_due_at"]),
                amount,
            )

        monkeypatch.setattr(write_tools, "create_transactions", interrupt)
        first = asyncio.create_task(resolve("confirm_occurrence", 17.5))
        await claimed.wait()
        try:
            assert (await resolve("confirm_occurrence", 55))["status"] == "operation_pending"
            assert (await resolve("skip_occurrence"))["status"] == "operation_pending"
            assert await rules.execute_due_rules() == []
        finally:
            release.set()
        with pytest.raises(RuntimeError, match="simulated crash"):
            await first

    run(compete())
    monkeypatch.setattr(write_tools, "create_transactions", original)
    assert amounts(ledger) == [17.5]
    with ledger.sessions() as db:
        record = db.get(MCPStateRecord, row["id"])
        assert record.status == "executing"
        record.updated_at = datetime.now(timezone.utc) - timedelta(minutes=6)
        db.commit()
    (recovered,) = run(rules.execute_due_rules())
    assert recovered["operation"]["status"] == "created"
    assert run(rules.execute_due_rules()) == []
    current = item(ledger, row["id"])
    assert current["data"]["posted_notice_amount"] == 17.5
    assert "approved_amount" not in current["data"]
    assert amounts(ledger) == [17.5]


def test_local_skip_survives_handoff_and_monthly_reschedule(ledger):
    request = sample(migrate=True, consumed_through="2030-01-05", last_skipped_date="2030-01-05")
    request["data"].update(execution_mode="confirm", reminder_days=1)
    row = submit(ledger, request)
    assert row["next_occurrences"][0].startswith("2030-02-05")
    assert item(ledger, row["id"])["last_generated_local_date"] is None
    updated = submit(
        ledger,
        {
            "action": "update",
            "record_id": row["id"],
            "expected_revision": row["revision"],
            "data": {**request["data"], "day_of_month": 12},
            "confirm": True,
        },
    )
    assert updated["next_occurrences"][0].startswith("2030-02-12")
    assert updated["data"]["rule"]["execution_mode"] == "confirm"
    assert amounts(ledger) == []
