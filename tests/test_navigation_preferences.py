"""Cross-device private preferences share a profile, never a ledger snapshot."""

import pytest
import test_account_groups
from test_account_groups import PROFILE, _layout, _login, _png

api = test_account_groups.api

NAV = [{"key": "budgets", "visible": True}, {"key": "overview", "visible": False}]


def test_profile_navigation_roundtrip_and_legacy_appearance(api, monkeypatch):
    client, _, phone, web = api
    from src.main import app

    events = []

    async def broadcast(uid, message):
        events.append((uid, message))

    monkeypatch.setattr(app.state.ws_manager, "broadcast_to_user", broadcast)
    patch = {"web_navigation": NAV, "ledger_icons": {"home": _png(), "trip": "emoji:🚄"}}
    result = client.patch(PROFILE, headers=web, json={**patch, "account_groups": _layout()})
    assert result.status_code == 200, result.text
    profile = result.json()
    assert events[-1][0] == profile["user_id"]
    assert events[-1][1]["type"] == "profile_change"
    assert "data:image" not in str(events)
    data = {**patch, "web_navigation_version": 1, "ledger_icons_version": 1, "account_groups": _layout(1)}
    assert client.get(PROFILE, headers=phone).json()["appearance"] == data
    old = {"ledger_icons_version": 123, "ledger_icons": {"home": "bad url"}, "web_navigation": []}
    for appearance in [old, {}]:
        assert client.patch(PROFILE, headers=phone, json={"appearance": appearance}).json()["appearance"] == data
    other = _login(client, "unrelated@example.org", device_id="other", client_type="app")
    assert not client.get(PROFILE, headers={"Authorization": f"Bearer {other}"}).json()["appearance"]


def test_icon_merge_reset_and_conditional_import(api):
    c, _, phone, web = api

    def save(headers, **patch):
        r = c.patch(PROFILE, headers=headers, json=patch)
        assert r.status_code == 200, r.text
        return r.json()["appearance"]

    assert not save(phone, appearance={"ledger_icons": {"x": "gift"}, "web_navigation_version": 11})
    save(phone, ledger_icons={"1": "gift", "a": "emoji:🐝"})
    save(phone, ledger_icons={"1": None})
    restored = save(web, initialize_preferences=True, web_navigation=NAV,
                    ledger_icons={"1": "gift", "a": "vip", "b": "gift"})
    assert restored["ledger_icons"] == {"1": None, "a": "emoji:🐝", "b": "gift"}
    assert restored["ledger_icons_version"] == 3
    assert restored["web_navigation_version"] == 1
    assert save(web, initialize_preferences=True, ledger_icons={"a": None},
                web_navigation=NAV[::-1]) == restored
    assert save(phone, ledger_icons={"1": None}) == restored
    after = save(web, web_navigation=NAV[::-1])
    assert after == {**restored, "web_navigation": NAV[::-1], "web_navigation_version": 2}
    assert c.get(PROFILE, headers=phone).json()["appearance"] == after


def test_default_ledger_is_per_user_versioned_and_can_be_cleared(api, monkeypatch):
    client, _, phone, web = api
    from src.main import app

    events = []

    async def broadcast(uid, message):
        events.append((uid, message))

    monkeypatch.setattr(app.state.ws_manager, "broadcast_to_user", broadcast)

    def patch(headers, **values):
        response = client.patch(PROFILE, headers=headers, json=values)
        assert response.status_code == 200, response.text
        assert events[-1][0] == response.json()["user_id"]
        assert events[-1][1]["type"] == "profile_change"
        return response.json()["appearance"]

    assert not patch(web, appearance={"default_ledger_id": "stale", "default_ledger_id_version": 13})
    assert patch(phone, default_ledger_id=None) == {"default_ledger_id": None, "default_ledger_id_version": 1}
    saved = patch(phone, default_ledger_id="trip", ledger_icons={"trip": "gift"})
    assert saved == {
        "default_ledger_id": "trip", "default_ledger_id_version": 2,
        "ledger_icons": {"trip": "gift"}, "ledger_icons_version": 1,
    }
    assert client.get(PROFILE, headers=web).json()["appearance"] == saved
    assert patch(web, default_ledger_id="trip") == saved
    assert patch(web, appearance={}) == saved
    assert patch(web, appearance={"default_ledger_id": "stale", "default_ledger_id_version": 99}) == saved
    assert patch(web, default_ledger_id="home") == {
        **saved, "default_ledger_id": "home", "default_ledger_id_version": 3,
    }
    other = _login(client, "unrelated@example.org", device_id="other", client_type="app")
    assert not client.get(PROFILE, headers={"Authorization": f"Bearer {other}"}).json()["appearance"]
    cleared = patch(web, default_ledger_id=None)
    assert cleared == {**saved, "default_ledger_id": None, "default_ledger_id_version": 4}
    assert patch(phone, default_ledger_id="trip", initialize_preferences=True) == cleared
    assert client.get(PROFILE, headers=phone).json()["appearance"] == cleared


@pytest.mark.parametrize("payload", [
    {"default_ledger_id": ""}, {"default_ledger_id": "   "}, {"default_ledger_id": 1},
    {"default_ledger_id": "\0local:1"}, {"default_ledger_id": "a" * 129},
    {"web_navigation": []}, {"web_navigation": NAV * 2},
    {"web_navigation": [{"key": "admin-users", "visible": True}]},
    {"web_navigation": [{"key": "overview", "visible": "false"}]},
    {"ledger_icons": {"home": "https://invalid.example.com"}},
    {"ledger_icons": {"\n": "gift"}}, {"ledger_icons": {"": "vip"}},
    {"ledger_icons": {"1": _png(100)}}, {"ledger_icons": {"a": "emoji:🚄🚄"}},
])
def test_invalid_preference_is_atomic(api, payload):
    c, _, phone, web = api
    assert c.patch(PROFILE, headers=web, json={"display_name": "invalid", **payload}).status_code == 422
    profile = c.get(PROFILE, headers=phone).json()
    assert not profile["appearance"] and profile["display_name"] != "invalid"
