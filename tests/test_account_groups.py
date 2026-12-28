"""Asset display preferences are private and never reclassify a financial account."""

import base64
from io import BytesIO

import pytest
from PIL import Image
from test_account_hidden_sync import (
    _account_row,
    _latest_account_change,
    _login,
    _make_client,
    _push,
)

from src.main import app
from src.schemas import SyncChangeIn, WriteAccountCreateRequest

PROFILE = "/api/v1/profile/me"
NAME = "group-owner@example.org"


def _png(size=64):
    stream = BytesIO()
    Image.new("RGBA", (size, size), (10, 80, 160, 100)).save(stream, format="PNG")
    return "data:image/png;base64," + base64.b64encode(stream.getvalue()).decode()


def _layout(version=0, icon="emoji:🥑"):
    return {
        "version": version,
        "default_icons": {"liability": "gift", "daily": _png()},
        "groups": [{"id": "trip", "name": "旅行", "icon": icon, "account_ids": ["one", "two"]}],
    }


@pytest.fixture
def api():
    c, sessions = _make_client()
    try:
        phone = _login(c, NAME, device_id="phone", client_type="app")
        web = _login(c, NAME, device_id="web", client_type="web")
        yield (
            c,
            sessions,
            {"Authorization": f"Bearer {phone}"},
            {"Authorization": f"Bearer {web}", "X-Device-ID": "web"},
        )
    finally:
        app.dependency_overrides.clear()
        c.close()


def test_personal_groups_survive_old_clients_and_require_fresh_version(api, caplog):
    c, _, phone, web = api
    saved = c.patch(
        PROFILE,
        headers=phone,
        json={"appearance": {"compact_amount": True}, "account_groups": _layout()},
    )
    assert saved.status_code == 200, saved.text
    assert saved.json()["appearance"] == {"compact_amount": True, "account_groups": _layout(1)}
    for old in [{"compact_amount": False, "account_groups": {"groups": []}}, {}]:
        assert c.patch(PROFILE, headers=phone, json={"appearance": old}).json()["appearance"][
            "account_groups"
        ] == _layout(1)
    stale = c.patch(PROFILE, headers=web, json={"account_groups": _layout(0, "vip")})
    assert stale.status_code == 409 and stale.json()["detail"] == "ACCOUNT_GROUPS_CHANGED"
    assert c.get(PROFILE, headers=web).json()["appearance"]["account_groups"] == _layout(1)
    edited = c.patch(PROFILE, headers=web, json={"account_groups": _layout(1, "emoji:🏳️‍🌈")})
    assert edited.json()["appearance"]["account_groups"] == _layout(2, "emoji:🏳️‍🌈")
    other = _login(c, "group-other@example.org", device_id="other", client_type="app")
    assert not c.get(PROFILE, headers={"Authorization": f"Bearer {other}"}).json()["appearance"]
    assert "data:image/png" not in caplog.text
    empty = {"version": 2, "groups": [], "default_icons": {}}
    assert c.patch(PROFILE, headers=phone, json={"account_groups": empty}).json()["appearance"][
        "account_groups"
    ] == {**empty, "version": 3}


def test_asset_order_survives_legacy_edits_and_resets_explicitly(api):
    c, _, phone, web = api
    layout = {
        **_layout(),
        "group_order": ["liability", "trip", "@ungrouped"],
        "account_order": ["two", "offline", "one"],
        "removed_defaults": ["daily", "investment", "fixed_receivable"],
    }

    def save(headers, body):
        response = c.patch(PROFILE, headers=headers, json={"account_groups": body})
        assert response.status_code == 200
        return response.json()["appearance"]["account_groups"]

    assert save(web, layout) == {**layout, "version": 1}
    assert c.get(PROFILE, headers=phone).json()["appearance"]["account_groups"] == {
        **layout,
        "version": 1,
    }
    # A legacy app can rename or delete groups, but cannot reset the order by omission.
    legacy = _layout(1)
    legacy["groups"][0]["name"] = "Vacation"
    assert save(phone, legacy) == {**layout, **legacy, "version": 2}
    after = save(phone, {**legacy, "groups": [], "version": 2})
    assert after["group_order"] == ["liability", "@ungrouped"]
    assert after["account_order"] == layout["account_order"]
    assert after["removed_defaults"] == layout["removed_defaults"]
    assert c.patch(PROFILE, headers=web, json={"account_groups": layout}).status_code == 409
    empty = {**after, "group_order": [], "account_order": [], "removed_defaults": []}
    assert save(web, empty) == {**empty, "version": 4}


def test_can_remove_and_restore_every_default_without_changing_accounts(api):
    c, sessions, phone, web = api
    _push(
        c,
        phone,
        None,
        "account",
        "card",
        {
            "syncId": "card",
            "name": "Travel",
            "type": "bank_card",
            "initialBalance": 525,
        },
        device_id="phone",
    )
    previous = _latest_account_change(sessions, NAME, "card").change_id
    removed = ["daily", "liability", "investment", "fixed_receivable"]
    layout = {**_layout(), "removed_defaults": removed, "group_order": ["@ungrouped", "trip"]}
    for i, restore in enumerate([removed, ["daily"], []]):
        update = {**layout, "version": i, "removed_defaults": restore}
        saved = c.patch(PROFILE, headers=web, json={"account_groups": update})
        assert saved.status_code == 200
        stored = c.get(PROFILE, headers=phone).json()["appearance"]["account_groups"]
        assert stored == {**update, "version": i + 1}
    assert _latest_account_change(sessions, NAME, "card").change_id == previous
    row = _account_row(sessions, NAME, "card")
    assert (row.initial_balance, row.account_type) == (525, "bank_card")


def test_existing_custom_group_does_not_collide_with_ungrouped_section(api):
    c, _, _, web = api
    layout = _layout()
    layout["groups"][0]["id"] = "ungrouped"
    layout["group_order"] = ["@ungrouped", "ungrouped"]
    response = c.patch(PROFILE, headers=web, json={"account_groups": layout})
    assert response.status_code == 200
    assert response.json()["appearance"]["account_groups"] == {**layout, "version": 1}


def test_groups_reject_invalid_membership_and_icon(api):
    c, _, _, web = api
    base = _layout()
    first = base["groups"][0]
    second = {**first, "id": "other", "name": "日常", "account_ids": []}
    for invalid in [
        {**base, "groups": [first, {**second, "id": first["id"]}]},
        {**base, "groups": [first, {**second, "name": " 旅行 "}]},
        {**base, "groups": [first, {**second, "account_ids": ["one"]}]},
        {**base, "default_icons": {"unrelated": "vip"}},
        {**base, "groups": [{**first, "id": "@ungrouped"}]},
        {**base, "group_order": ["unknown"]},
        {**base, "group_order": ["trip", "trip"]},
        {**base, "account_order": ["one", "one"]},
        {**base, "account_order": [""]},
        {**base, "removed_defaults": ["daily", "daily"]},
        {**base, "removed_defaults": ["@ungrouped"]},
        _layout(icon="https://example.org/icon.png"),
        _layout(icon="emoji:🐝🐝"),
        _layout(icon=_png(16)),
    ]:
        assert c.patch(PROFILE, headers=web, json={"account_groups": invalid}).status_code == 422
    assert not c.get(PROFILE, headers=web).json()["appearance"]


def test_custom_icons_roundtrip_on_write_and_sync_without_changing_balance(api):
    c, sessions, phone, web = api
    _push(
        c,
        phone,
        "demo",
        "ledger",
        "demo",
        {"syncId": "demo", "ledgerName": "Demo", "currency": "CNY"},
        device_id="phone",
    )
    url = "/api/v1/write/ledgers/demo/accounts"
    created = c.post(
        url,
        headers=web,
        json={
            "base_change_id": 0,
            "name": "Card",
            "account_type": "bank_card",
            "brand_icon": "emoji:🧑‍⚕️",
            "initial_balance": 530,
        },
    )
    assert created.status_code == 200, created.text
    key = created.json()["entity_id"]
    assert _latest_account_change(sessions, NAME, key).payload_json["brandIcon"] == "emoji:🧑‍⚕️"
    _push(c, phone, "demo", "account", key, {"syncId": key, "brandIcon": _png()}, device_id="phone")
    row = _account_row(sessions, NAME, key)
    assert (row.brand_icon, row.initial_balance, row.account_type) == (_png(), 530, "bank_card")
    assert c.get("/api/v1/read/workspace/accounts", headers=web).json()[0]["brand_icon"] == _png()
    _push(c, phone, "demo", "account", key, {"syncId": key, "note": "demo"}, device_id="phone")
    assert _account_row(sessions, NAME, key).brand_icon == _png()
    _push(c, phone, "demo", "account", key, {"syncId": key, "brandIcon": None}, device_id="phone")
    assert _account_row(sessions, NAME, key).brand_icon is None
    _push(c, phone, "demo", "account", key, {"syncId": key, "brandIcon": "gift"}, device_id="phone")
    assert _account_row(sessions, NAME, key).brand_icon == "gift"
    assert (
        c.patch(
            url + "/" + key, headers=web, json={"base_change_id": 0, "brand_icon": None}
        ).status_code
        == 200
    )
    assert _account_row(sessions, NAME, key).brand_icon is None


@pytest.mark.parametrize(
    "icon",
    [
        "emoji:abc",
        "emoji:",
        "emoji:🍰🍵",
        "https://example.org",
        "data:image/svg+xml;base64,Zm9v",
        "data:image/png;base64,Zm9v",
        "data:image/png;base64," + "a" * 33000,
        _png(300),
    ],
)
def test_malformed_icons_rejected_on_both_writes(icon):
    with pytest.raises(ValueError):
        WriteAccountCreateRequest(base_change_id=0, name="test", brand_icon=icon)
    with pytest.raises(ValueError):
        SyncChangeIn(
            entity_type="account",
            entity_sync_id="counter",
            action="upsert",
            payload={"brandIcon": icon},
            updated_at="2030-01-01T10:20:00Z",
        )
