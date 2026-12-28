"""Explicit account deletion decisions operate on the entire owner scope or none of it."""

from copy import deepcopy

import pytest
from sqlalchemy import select
from test_account_hidden_sync import _iso, _login, _make_client, _push

from src.main import app
from src.models import Ledger, ReadTxProjection, SyncChange, UserAccountProjection
from src.snapshot_mutator import delete_account

URL = "/api/v1/write/ledgers/home/accounts/old"
PREVIEW = URL + "/deletion-preview"


@pytest.fixture
def api():
    c, sessions = _make_client()
    try:
        email = "review@example.org"
        phone = {"Authorization": "Bearer " + _login(c, email)}
        web = {
            "Authorization": "Bearer " + _login(c, email, device_id="browser", client_type="web")
        }
        for book in ["home", "work"]:
            _push(c, phone, book, "ledger", book, {"syncId": book, "ledgerName": book})
        for key in ["old", "other", "new", "usd"]:
            _push(
                c,
                phone,
                None,
                "account",
                key,
                {
                    "syncId": key,
                    "name": key.upper(),
                    "type": "cash",
                    "currency": "USD" if key == "usd" else "CNY",
                    "initialBalance": 25,
                },
            )
        yield c, sessions, phone, web
    finally:
        app.dependency_overrides.clear()
        c.close()


def _tx(api, key, book="home", **fields):
    c, _, phone, _ = api
    data = {
        "syncId": key,
        "type": "expense",
        "amount": 12,
        "happenedAt": _iso(),
        "note": key,
        "accountId": "old",
        "accountName": "OLD",
        **fields,
    }
    _push(c, phone, book, "transaction", key, data)


def _preview(c, web):
    response = c.get(PREVIEW, headers=web)
    assert response.status_code == 200, response.text
    return response.json()


def _plan(preview, delete=()):
    target = next(t for t in preview["targets"] if t["id"] == "new")
    return {
        "base_change_id": 0,
        "expected_revision": preview["revision"],
        "decisions": [
            {
                "ledger_id": tx["ledger_id"],
                "tx_id": tx["tx_id"],
                "expected_revision": tx["revision"],
                **(
                    {"action": "delete"}
                    if tx["tx_id"] in delete
                    else {
                        "action": "move",
                        "target_account_id": target["id"],
                        "target_revision": target["revision"],
                    }
                ),
            }
            for tx in preview["transactions"]
        ],
    }


def _delete(c, web, plan):
    return c.request("DELETE", URL, headers=web, json=plan)


def test_move_and_delete_across_books_both_transfer_directions_and_replay(api):
    c, sessions, _, web = api
    _tx(api, "same", note="keep", excludeFromStats=True, categoryName="Food", tags="Travel")
    _tx(
        api,
        "same",
        "work",
        type="transfer",
        fromAccountId="other",
        fromAccountName="OTHER",
        toAccountId="old",
        toAccountName="OLD",
    )
    _tx(
        api,
        "out",
        type="transfer",
        fromAccountId="old",
        fromAccountName="OLD",
        toAccountId="other",
        toAccountName="OTHER",
    )
    _tx(api, "remove", "work", type="income")
    _tx(api, "unrelated", accountId="other", accountName="OLD")
    preview = _preview(c, web)
    assert {t["id"] for t in preview["targets"]} == {"other", "new"}
    assert {t["side"] for t in preview["transactions"]} == {"account", "from", "to"}
    assert len(preview["transactions"]) == 4
    plan = _plan(preview, {"remove"})
    headers = {**web, "Idempotency-Key": "review-123"}
    result = _delete(c, headers, plan)
    assert result.status_code == 200, result.text
    assert _delete(c, headers, plan).json()["idempotency_replayed"]
    assert c.get(PREVIEW, headers=web).status_code == 404
    with sessions() as db:
        assert db.scalar(select(UserAccountProjection).filter_by(sync_id="old")) is None
        assert (
            db.scalar(select(UserAccountProjection).filter_by(sync_id="new")).initial_balance == 25
        )
        books = {b.external_id: b.id for b in db.scalars(select(Ledger))}
        outgoing = db.get(ReadTxProjection, (books["home"], "out"))
        assert (outgoing.from_account_sync_id, outgoing.to_account_sync_id) == ("new", "other")
        incoming = db.get(ReadTxProjection, (books["work"], "same"))
        assert (incoming.from_account_sync_id, incoming.to_account_sync_id) == ("other", "new")
        tx = db.get(ReadTxProjection, (books["home"], "same"))
        assert (tx.account_sync_id, tx.account_name, tx.note, tx.exclude_from_stats) == (
            "new",
            "NEW",
            "keep",
            True,
        )
        assert (tx.amount, tx.category_name, tx.tags_csv) == (12, "Food", "Travel")
        assert db.get(ReadTxProjection, (books["home"], "unrelated")).account_sync_id == "other"
        assert db.get(ReadTxProjection, (books["work"], "remove")) is None
        changes = db.scalars(
            select(SyncChange).order_by(SyncChange.change_id.desc()).limit(5)
        ).all()
        assert (changes[0].scope, changes[0].entity_type, changes[0].action) == (
            "user",
            "account",
            "delete",
        )
        assert {r.ledger_id for r in changes[1:]} == set(books.values())
        assert all(c.entity_type == "transaction" for c in changes[1:])


def test_no_partial_processing_or_orphans_on_bad_target_or_stale_review(api):
    c, _, _, web = api
    _tx(api, "transfer", "work", type="transfer", fromAccountId="old", toAccountId="other")
    _tx(api, "another")
    preview = _preview(c, web)
    plan = _plan(preview, {"another"})
    assert _delete(c, web, {"base_change_id": 0}).status_code == 400
    for target in ["usd", "old", "missing", "other"]:
        invalid = deepcopy(plan)
        move = next(t for t in invalid["decisions"] if t["tx_id"] == "transfer")
        move["target_account_id"] = target
        if target == "other":
            move["target_revision"] = next(
                t["revision"] for t in preview["targets"] if t["id"] == target
            )
        assert _delete(c, web, invalid).status_code == 409
    missing_version = deepcopy(plan)
    next(t for t in missing_version["decisions"] if t["action"] == "move").pop("target_revision")
    assert _delete(c, web, missing_version).status_code == 422
    first = plan["decisions"][0]
    for choices in [[], [first], [first, first]]:
        assert _delete(c, web, {**plan, "decisions": choices}).status_code == 409
    assert _delete(c, web, {**plan, "expected_revision": 999}).status_code == 409
    assert _preview(c, web) == preview
    _tx(api, "another", note="changed since preview")
    assert _delete(c, web, plan).status_code == 409
    latest = _plan(_preview(c, web))
    _tx(api, "concurrent", "work")
    assert _delete(c, web, latest).status_code == 409
    assert len(_preview(c, web)["transactions"]) == 3


def test_dependent_refund_rolls_back_and_is_removed_first_when_explicit(api):
    c, _, _, web = api
    _tx(api, "origin")
    _tx(api, "other")
    _tx(
        api,
        "receipt",
        type="income",
        financialDetails={"settlement_kind": "refund", "original_transaction_id": "origin"},
    )
    preview = _preview(c, web)
    assert len(preview["transactions"]) == 3
    response = _delete(c, web, _plan(preview, {"origin", "other"}))
    assert (
        response.status_code == 409
        and response.json()["error_code"] == "ACCOUNT_DELETION_DEPENDENCY"
    )
    assert _preview(c, web) == preview
    assert _delete(c, web, _plan(preview, {"origin", "receipt"})).status_code == 200


def test_empty_account_legacy_and_no_other_user_access(api):
    c, _, _, web = api
    other = {"Authorization": "Bearer " + _login(c, "other@example.org", client_type="web")}
    assert c.get(PREVIEW, headers=other).status_code == 404
    assert _delete(c, other, {"base_change_id": 0}).status_code == 404
    assert not _preview(c, web)["transactions"]
    assert _delete(c, web, {"base_change_id": 0}).status_code == 200


def test_transaction_lists_return_row_revisions_for_conflict_safe_delete(api):
    c, _, _, web = api
    _tx(api, "one")
    _tx(api, "two")
    preview = _preview(c, web)
    rev = next(t for t in preview["transactions"] if t["tx_id"] == "one")["revision"]
    for path in ["workspace", "ledgers/home"]:
        response = c.get("/api/v1/read/" + path + "/transactions", headers=web)
        data = response.json()
        rows = data["items"] if isinstance(data, dict) else data
        assert next(t for t in rows if t["id"] == "one")["revision"] == rev
    _tx(api, "one", note="updated")
    response = c.request(
        "DELETE",
        "/api/v1/write/ledgers/home/transactions/one",
        headers=web,
        json={"base_change_id": 0, "expected_revision": rev},
    )
    assert response.status_code == 409
    assert response.json()["error"]["code"] == "REVISION_CONFLICT"
    assert len(_preview(c, web)["transactions"]) == 2


def test_hidden_wrong_currency_and_renamed_targets_cannot_be_forced(api):
    c, _, phone, web = api
    _tx(api, "ordinary")
    _tx(api, "foreign", currencyCode="USD", nativeAmount=85)
    _push(c, phone, None, "account", "other", {"syncId": "other", "hidden": True})
    preview = _preview(c, web)
    assert [t["id"] for t in preview["targets"]] == ["new"]
    assert {t["tx_id"]: t["can_move"] for t in preview["transactions"]} == {
        "ordinary": True,
        "foreign": False,
    }
    assert _delete(c, web, _plan(preview)).status_code == 409
    plan = _plan(preview, {"foreign"})
    move = next(t for t in plan["decisions"] if t["action"] == "move")
    move["target_account_id"] = "other"
    assert _delete(c, web, plan).status_code == 409
    move["target_account_id"] = "new"
    move["target_revision"] = preview["targets"][0]["revision"]
    _push(c, phone, None, "account", "new", {"syncId": "new", "name": "Renamed"})
    assert _delete(c, web, plan).status_code == 409
    assert len(_preview(c, web)["transactions"]) == 2


@pytest.mark.parametrize("transfer", [False, True])
def test_ambiguous_legacy_name_does_not_authorize_deletion(api, transfer):
    c, sessions, phone, web = api
    if transfer:
        _tx(api, "legacy", type="transfer", fromAccountId="other", toAccountName="OLD")
    else:
        _tx(api, "legacy")
    # Simulate a projection predating account ID backfill.
    with sessions() as db:
        tx = db.scalar(select(ReadTxProjection).filter_by(sync_id="legacy"))
        if transfer:
            tx.to_account_sync_id = None
        else:
            tx.account_sync_id = None
        db.commit()
    plan = _plan(_preview(c, web), {"legacy"})
    _push(c, phone, None, "account", "duplicate", {"syncId": "duplicate", "name": "OLD"})
    for response in [c.get(PREVIEW, headers=web), _delete(c, web, plan)]:
        assert response.status_code == 409
        assert response.json()["error_code"] == "ACCOUNT_DELETION_AMBIGUOUS"
    with sessions() as db:
        assert db.scalar(select(ReadTxProjection).filter_by(sync_id="legacy")) is not None
        assert db.scalar(select(UserAccountProjection).filter_by(sync_id="old")) is not None
    # An explicit ID is authoritative even when another account has the same name.
    _tx(api, "legacy", note="manually reconciled")
    assert _delete(c, web, _plan(_preview(c, web))).status_code == 200


def test_snapshot_guard_never_detaches_an_unresolved_transaction():
    accounts = [{"syncId": "old", "name": "Shared name"}]
    for row in [{"accountId": "old"}, {"fromAccountId": "old"}, {"toAccountName": "Shared name"}]:
        with pytest.raises(ValueError, match="account has linked transactions"):
            delete_account({"accounts": accounts, "items": [row]}, "old")
    unrelated = {"accountId": "other", "accountName": "Shared name"}
    result = delete_account({"accounts": accounts, "items": [unrelated]}, "old")
    assert not result["accounts"]
    assert result["items"][0]["accountName"] == unrelated["accountName"]
