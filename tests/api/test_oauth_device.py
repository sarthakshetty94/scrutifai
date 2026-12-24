"""The CLI's device-code sign-in (RFC 8628, api/routes/oauth.py): start, pending, slow_down, approve, deny, expiry."""

from datetime import datetime, timedelta, timezone

import pytest
from sqlalchemy import select, update

from api import oauth
from api.routes import mcp as mcp_mod
from api.routes import oauth as oauth_routes
from core import apitokens
from core.settings import settings
from db.models import OAuthDeviceCode

A = {"X-Dev-User": "a@example.com"}
WEB = "https://app.example.com"
PING = {"jsonrpc": "2.0", "id": 1, "method": "ping"}


@pytest.fixture(autouse=True)
def _web(monkeypatch):
    monkeypatch.setattr(settings, "web_url", WEB)
    oauth_routes.reset_limits()
    mcp_mod._calls.clear()


async def start(client, **body):
    r = await client.post("/oauth/device", data=body)
    assert r.status_code == 200, r.text
    return r.json()


async def poll(client, device_code):
    return await client.post("/oauth/token", data={"grant_type": oauth.DEVICE_GRANT, "device_code": device_code, "client_id": "scrutifai-cli"})


async def let_poll_again(db):
    """Moves the last poll back past the interval, so the next poll is not too soon."""
    await db.execute(update(OAuthDeviceCode).values(last_polled_at=datetime.now(timezone.utc) - timedelta(seconds=60)))
    await db.commit()


async def test_start(client, db):
    out = await start(client, client_id="scrutifai-cli")
    assert set(out) >= {"device_code", "user_code", "verification_uri", "verification_uri_complete", "interval", "expires_in"}
    assert out["verification_uri"] == f"{WEB}/device"
    assert out["verification_uri_complete"] == f"{WEB}/device?code={out['user_code']}"
    assert out["interval"] == oauth.DEVICE_INTERVAL_S and out["expires_in"] == oauth.DEVICE_TTL_S
    assert oauth.normal_user_code(out["user_code"]) == out["user_code"]
    row = (await db.execute(select(OAuthDeviceCode))).scalar_one()
    assert row.device_code_hash == apitokens.hash_token(out["device_code"])
    assert row.user_code_hash != out["user_code"]  # stored hashed


async def test_start_takes_json(client):
    r = await client.post("/oauth/device", json={"client_name": "my laptop"})
    assert r.status_code == 200 and r.json()["user_code"]


async def test_pending_slow_down_approved(client, db):
    out = await start(client, client_name="ScrutifAI CLI")
    r = await poll(client, out["device_code"])
    assert r.status_code == 400 and r.json()["error"] == "authorization_pending"
    r = await poll(client, out["device_code"])  # at once again: too soon
    assert r.json()["error"] == "slow_down"
    row = (await db.execute(select(OAuthDeviceCode).execution_options(populate_existing=True))).scalar_one()
    assert row.interval == oauth.DEVICE_INTERVAL_S + 5

    check = await client.post("/oauth/device/check", json={"user_code": out["user_code"].lower()}, headers=A)
    assert check.status_code == 200 and check.json()["client_name"] == "ScrutifAI CLI"
    ok = await client.post("/oauth/device/approve", json={"user_code": out["user_code"]}, headers=A)
    assert ok.status_code == 200 and ok.json()["ok"] is True

    await let_poll_again(db)
    r = await poll(client, out["device_code"])
    assert r.status_code == 200, r.text
    tok = r.json()
    assert tok["token_type"] == "Bearer" and tok["access_token"].startswith("scr_")
    assert (await client.post("/mcp", json=PING, headers={"Authorization": f"Bearer {tok['access_token']}"})).status_code == 200
    assert [t["name"] for t in (await client.get("/me/api-tokens", headers=A)).json()["tokens"]] == ["ScrutifAI CLI"]
    # Only once.
    await let_poll_again(db)
    assert (await poll(client, out["device_code"])).json()["error"] == "invalid_grant"


async def test_denied(client, db):
    out = await start(client)
    r = await client.post("/oauth/device/deny", json={"user_code": out["user_code"]}, headers=A)
    assert r.status_code == 200
    await let_poll_again(db)
    assert (await poll(client, out["device_code"])).json()["error"] == "access_denied"
    assert (await client.post("/oauth/device/approve", json={"user_code": out["user_code"]}, headers=A)).status_code == 404


async def test_expired(client, db):
    out = await start(client)
    await db.execute(update(OAuthDeviceCode).values(expires_at=datetime.now(timezone.utc) - timedelta(seconds=1)))
    await db.commit()
    assert (await poll(client, out["device_code"])).json()["error"] == "expired_token"
    assert (await client.post("/oauth/device/approve", json={"user_code": out["user_code"]}, headers=A)).status_code == 404


async def test_unknown_codes(client):
    assert (await poll(client, "nope")).json()["error"] == "invalid_grant"
    assert (await client.post("/oauth/device/approve", json={"user_code": "BCDF-GHJK"}, headers=A)).status_code == 404
    assert (await client.post("/oauth/device/check", json={"user_code": "bad"}, headers=A)).status_code == 404


async def test_approve_needs_a_signed_in_account(client):
    out = await start(client)
    assert (await client.post("/oauth/device/approve", json={"user_code": out["user_code"]})).status_code == 401
    assert (await client.post("/oauth/device/check", json={"user_code": out["user_code"]})).status_code == 401
    assert (await client.get("/oauth/device/approve")).status_code == 405


async def test_approved_once_only(client):
    out = await start(client)
    assert (await client.post("/oauth/device/approve", json={"user_code": out["user_code"]}, headers=A)).status_code == 200
    again = await client.post("/oauth/device/approve", json={"user_code": out["user_code"]}, headers={"X-Dev-User": "b@example.com"})
    assert again.status_code == 404


async def test_code_guessing_is_rate_limited(client, monkeypatch):
    monkeypatch.setattr(oauth_routes, "DEVICE_TRIES_PER_MIN", 3)
    for _ in range(3):
        assert (await client.post("/oauth/device/approve", json={"user_code": "BCDF-GHJK"}, headers=A)).status_code == 404
    assert (await client.post("/oauth/device/approve", json={"user_code": "BCDF-GHJK"}, headers=A)).status_code == 429


async def test_start_is_rate_limited(client, monkeypatch):
    monkeypatch.setattr(oauth_routes, "DEVICE_PER_MIN", 2)
    for _ in range(2):
        assert (await client.post("/oauth/device", data={})).status_code == 200
    assert (await client.post("/oauth/device", data={})).status_code == 429


async def test_too_many_tokens(client, db, monkeypatch):
    monkeypatch.setattr(apitokens, "MAX_LIVE", 0)
    out = await start(client)
    r = await client.post("/oauth/device/approve", json={"user_code": out["user_code"]}, headers=A)
    assert r.status_code == 409 and "revoke" in r.json()["error_description"]
