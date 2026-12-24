"""MCP OAuth (api/routes/oauth.py): metadata, registration, consent, code + PKCE, refresh rotation, the /mcp 401."""

import base64
import hashlib
import secrets
import uuid
from datetime import datetime, timedelta, timezone
from urllib.parse import parse_qs, urlsplit

import pytest
from sqlalchemy import select, update

from api import auth, oauth
from api.routes import mcp as mcp_mod
from api.routes import oauth as oauth_routes
from core import apitokens
from core.settings import settings
from db.models import ApiToken, OAuthCode, OAuthGrant, OAuthRefreshToken

A = {"X-Dev-User": "a@example.com"}
B = {"X-Dev-User": "b@example.com"}
WEB = "https://app.example.com"
REDIRECT = "http://localhost:51234/callback"
PING = {"jsonrpc": "2.0", "id": 1, "method": "ping"}


@pytest.fixture(autouse=True)
def _web(monkeypatch):
    monkeypatch.setattr(settings, "web_url", WEB)
    oauth_routes.reset_limits()
    mcp_mod._calls.clear()


def pkce() -> tuple[str, str]:
    verifier = secrets.token_urlsafe(48)
    challenge = base64.urlsafe_b64encode(hashlib.sha256(verifier.encode()).digest()).rstrip(b"=").decode()
    return verifier, challenge


async def register(client, name="Claude Code", uris=(REDIRECT,)) -> str:
    r = await client.post("/oauth/register", json={"client_name": name, "redirect_uris": list(uris), "token_endpoint_auth_method": "none"})
    assert r.status_code == 201, r.text
    return r.json()["client_id"]


def ask(client_id: str, challenge: str, **over) -> dict:
    body = {
        "response_type": "code",
        "client_id": client_id,
        "redirect_uri": REDIRECT,
        "code_challenge": challenge,
        "code_challenge_method": "S256",
        "state": "st-123",
        "scope": "computers",
        "resource": f"{WEB}/mcp",
    }
    body.update(over)
    return {k: v for k, v in body.items() if v is not None}


def params(url: str) -> dict:
    return {k: v[0] for k, v in parse_qs(urlsplit(url).query).items()}


async def code_for(client, client_id: str, challenge: str, headers=A, **over) -> str:
    r = await client.post("/oauth/authorize/approve", json=ask(client_id, challenge, **over), headers=headers)
    assert r.status_code == 200, r.text
    got = params(r.json()["redirect"])
    assert got["state"] == "st-123" and got["iss"] == WEB
    return got["code"]


async def exchange(client, client_id, code, verifier, redirect=REDIRECT, **extra):
    form = {"grant_type": "authorization_code", "code": code, "redirect_uri": redirect, "client_id": client_id, "code_verifier": verifier, **extra}
    return await client.post("/oauth/token", data=form)


async def full_flow(client, name="Claude Code"):
    client_id = await register(client, name)
    verifier, challenge = pkce()
    code = await code_for(client, client_id, challenge)
    r = await exchange(client, client_id, code, verifier, resource=f"{WEB}/mcp")
    assert r.status_code == 200, r.text
    return client_id, r.json()


# -- metadata and the 401 ------------------------------------------------------------------------


async def test_metadata(client):
    for path in ("/.well-known/oauth-protected-resource", "/.well-known/oauth-protected-resource/mcp"):
        prm = (await client.get(path)).json()
        assert prm["resource"] == f"{WEB}/mcp"
        assert prm["authorization_servers"] == [WEB]
        assert prm["bearer_methods_supported"] == ["header"]
    md = (await client.get("/.well-known/oauth-authorization-server")).json()
    assert md["issuer"] == WEB
    assert md["authorization_endpoint"] == f"{WEB}/authorize"
    assert md["token_endpoint"] == f"{WEB}/oauth/token"
    assert md["registration_endpoint"] == f"{WEB}/oauth/register"
    assert md["device_authorization_endpoint"] == f"{WEB}/oauth/device"
    assert md["code_challenge_methods_supported"] == ["S256"]
    assert md["response_types_supported"] == ["code"]
    assert md["token_endpoint_auth_methods_supported"] == ["none"]
    assert set(md["grant_types_supported"]) == {"authorization_code", "refresh_token", oauth.DEVICE_GRANT}
    assert md["authorization_response_iss_parameter_supported"] is True


async def test_mcp_401_points_at_the_metadata(client):
    r = await client.post("/mcp", json=PING)
    assert r.status_code == 401
    header = r.headers["www-authenticate"]
    assert header.startswith("Bearer ")
    assert f'resource_metadata="{WEB}/.well-known/oauth-protected-resource"' in header
    assert "error=" not in header  # no token was sent (RFC 6750 3.1)
    r = await client.post("/mcp", json=PING, headers={"Authorization": "Bearer scr_wrong"})
    assert r.status_code == 401
    assert 'error="invalid_token"' in r.headers["www-authenticate"]
    assert "resource_metadata=" in r.headers["www-authenticate"]


async def test_personal_tokens_still_work(client, db):
    user = await auth.user_for_email(db, "p@example.com")
    _, token = await apitokens.create(db, user, "laptop")
    assert (await client.post("/mcp", json=PING, headers={"Authorization": f"Bearer {token}"})).status_code == 200


# -- registration --------------------------------------------------------------------------------


async def test_registration(client, db):
    r = await client.post("/oauth/register", json={"client_name": "Claude Code", "redirect_uris": [REDIRECT], "token_endpoint_auth_method": "client_secret_post"})
    assert r.status_code == 201
    out = r.json()
    assert out["client_id"] and "client_secret" not in out
    assert out["token_endpoint_auth_method"] == "none"  # every client is public
    assert out["redirect_uris"] == [REDIRECT]
    assert out["client_name"] == "Claude Code"
    assert out["grant_types"] == ["authorization_code", "refresh_token"]
    bad = await client.post("/oauth/register", json={"redirect_uris": ["http://evil.example.com/cb"]})
    assert bad.status_code == 400 and bad.json()["error"] == "invalid_redirect_uri"
    none = await client.post("/oauth/register", json={"client_name": "x"})
    assert none.status_code == 400 and none.json()["error"] == "invalid_redirect_uri"
    many = await client.post("/oauth/register", json={"redirect_uris": [f"http://localhost/{i}" for i in range(11)]})
    assert many.status_code == 400
    junk = await client.post("/oauth/register", content=b"not json", headers={"Content-Type": "application/json"})
    assert junk.status_code == 400 and junk.json()["error"] == "invalid_client_metadata"
    long_name = await client.post("/oauth/register", json={"client_name": "n" * 500, "redirect_uris": [REDIRECT]})
    assert len(long_name.json()["client_name"]) == oauth.NAME_MAX


async def test_registration_is_rate_limited(client, monkeypatch):
    monkeypatch.setattr(oauth_routes, "REGISTER_PER_MIN", 2)
    for _ in range(2):
        assert (await client.post("/oauth/register", json={"redirect_uris": [REDIRECT]})).status_code == 201
    assert (await client.post("/oauth/register", json={"redirect_uris": [REDIRECT]})).status_code == 429


# -- consent -------------------------------------------------------------------------------------


async def test_check_shows_the_client_and_where_it_returns(client):
    client_id = await register(client)
    _, challenge = pkce()
    r = await client.post("/oauth/authorize/check", json=ask(client_id, challenge))
    assert r.status_code == 200, r.text
    assert r.json() == {"client_name": "Claude Code", "redirect_host": "localhost", "on_this_computer": True}


async def test_bad_client_or_redirect_never_redirects(client):
    client_id = await register(client)
    _, challenge = pkce()
    for body in (ask("nope", challenge), ask(client_id, challenge, redirect_uri="http://localhost:1/other"), ask(client_id, challenge, redirect_uri=None)):
        for path in ("/oauth/authorize/check", "/oauth/authorize/deny"):
            r = await client.post(path, json=body)
            assert r.status_code == 400, (path, body)
            assert "redirect" not in r.json()
        r = await client.post("/oauth/authorize/approve", json=body, headers=A)
        assert r.status_code == 400 and "redirect" not in r.json()


@pytest.mark.parametrize(
    "over,error",
    [
        ({"code_challenge_method": "plain"}, "invalid_request"),
        ({"code_challenge_method": None}, "invalid_request"),  # a missing method means plain (RFC 7636 4.3)
        ({"code_challenge": None}, "invalid_request"),
        ({"response_type": "token"}, "unsupported_response_type"),
        ({"resource": "https://evil.example.com/mcp"}, "invalid_target"),
    ],
)
async def test_bad_requests_go_back_to_the_client_with_an_error(client, over, error):
    client_id = await register(client)
    _, challenge = pkce()
    r = await client.post("/oauth/authorize/check", json=ask(client_id, challenge, **over))
    assert r.status_code == 400
    back = params(r.json()["redirect"])
    assert back["error"] == error and back["state"] == "st-123" and back["iss"] == WEB
    r = await client.post("/oauth/authorize/approve", json=ask(client_id, challenge, **over), headers=A)
    assert params(r.json()["redirect"])["error"] == error


async def test_approve_needs_a_signed_in_account(client):
    client_id = await register(client)
    _, challenge = pkce()
    assert (await client.post("/oauth/authorize/approve", json=ask(client_id, challenge))).status_code == 401
    assert (await client.get("/oauth/authorize/approve")).status_code == 405  # POST only


async def test_cancel(client):
    client_id = await register(client)
    _, challenge = pkce()
    r = await client.post("/oauth/authorize/deny", json=ask(client_id, challenge))
    back = params(r.json()["redirect"])
    assert back == {"error": "access_denied", "state": "st-123", "iss": WEB}
    assert r.json()["redirect"].startswith(REDIRECT + "?")


# -- the code flow -------------------------------------------------------------------------------


async def test_full_code_flow(client, db):
    client_id, tok = await full_flow(client)
    assert tok["token_type"] == "Bearer"
    assert tok["access_token"].startswith("scr_")
    assert tok["expires_in"] == oauth.ACCESS_TTL_S
    assert tok["refresh_token"] and tok["scope"] == "computers"
    assert (await client.post("/mcp", json=PING, headers={"Authorization": f"Bearer {tok['access_token']}"})).status_code == 200
    # The access token is an api_tokens row named after the client, so the Connect page shows it.
    listed = (await client.get("/me/api-tokens", headers=A)).json()["tokens"]
    assert [t["name"] for t in listed] == ["Claude Code"]
    # Nothing is stored in the clear.
    row = (await db.execute(select(ApiToken))).scalar_one()
    assert row.token_hash == apitokens.hash_token(tok["access_token"])
    ref = (await db.execute(select(OAuthRefreshToken))).scalar_one()
    assert ref.token_hash == apitokens.hash_token(tok["refresh_token"])
    code = (await db.execute(select(OAuthCode))).scalar_one()
    assert len(code.code_hash) == 64


async def test_token_response_is_not_cached(client):
    client_id = await register(client)
    verifier, challenge = pkce()
    code = await code_for(client, client_id, challenge)
    r = await exchange(client, client_id, code, verifier)
    assert r.headers["cache-control"] == "no-store"


async def test_token_endpoint_takes_json_too(client):
    client_id = await register(client)
    verifier, challenge = pkce()
    code = await code_for(client, client_id, challenge)
    form = {"grant_type": "authorization_code", "code": code, "redirect_uri": REDIRECT, "client_id": client_id, "code_verifier": verifier}
    assert (await client.post("/oauth/token", json=form)).status_code == 200


async def test_wrong_verifier(client):
    client_id = await register(client)
    verifier, challenge = pkce()
    code = await code_for(client, client_id, challenge)
    r = await exchange(client, client_id, code, pkce()[0])
    assert r.status_code == 400 and r.json()["error"] == "invalid_grant"
    # A failed try used the code up: it cannot be retried with the right verifier.
    assert (await exchange(client, client_id, code, verifier)).json()["error"] == "invalid_grant"


async def test_reused_code_revokes_what_it_made(client, db):
    client_id = await register(client)
    verifier, challenge = pkce()
    code = await code_for(client, client_id, challenge)
    first = await exchange(client, client_id, code, verifier)
    assert first.status_code == 200
    again = await exchange(client, client_id, code, verifier)
    assert again.status_code == 400 and again.json()["error"] == "invalid_grant"
    bearer = {"Authorization": f"Bearer {first.json()['access_token']}"}
    assert (await client.post("/mcp", json=PING, headers=bearer)).status_code == 401
    r = await client.post("/oauth/token", data={"grant_type": "refresh_token", "refresh_token": first.json()["refresh_token"], "client_id": client_id})
    assert r.json()["error"] == "invalid_grant"


async def test_expired_code(client, db):
    client_id = await register(client)
    verifier, challenge = pkce()
    code = await code_for(client, client_id, challenge)
    await db.execute(update(OAuthCode).values(expires_at=datetime.now(timezone.utc) - timedelta(seconds=1)))
    await db.commit()
    r = await exchange(client, client_id, code, verifier)
    assert r.status_code == 400 and r.json()["error"] == "invalid_grant"


async def test_code_bound_to_client_and_redirect(client):
    client_id = await register(client)
    other = await register(client, "Other")
    verifier, challenge = pkce()
    code = await code_for(client, client_id, challenge)
    assert (await exchange(client, other, code, verifier)).json()["error"] == "invalid_grant"
    code = await code_for(client, client_id, challenge)
    assert (await exchange(client, client_id, code, verifier, redirect="http://localhost:51234/elsewhere")).json()["error"] == "invalid_grant"
    code = await code_for(client, client_id, challenge)
    assert (await exchange(client, client_id, code, verifier, resource="https://evil.example.com/mcp")).json()["error"] == "invalid_target"


async def test_unregistered_redirect_gets_no_code(client):
    client_id = await register(client)
    _, challenge = pkce()
    r = await client.post("/oauth/authorize/approve", json=ask(client_id, challenge, redirect_uri="http://localhost:51234/evil"), headers=A)
    assert r.status_code == 400 and "redirect" not in r.json()


async def test_loopback_port_may_change(client):
    client_id = await register(client)
    verifier, challenge = pkce()
    code = await code_for(client, client_id, challenge, redirect_uri="http://localhost:60001/callback")
    assert (await exchange(client, client_id, code, verifier, redirect="http://localhost:60001/callback")).status_code == 200


async def test_token_errors(client):
    r = await client.post("/oauth/token", data={"grant_type": "password", "username": "x"})
    assert r.status_code == 400 and r.json()["error"] == "unsupported_grant_type"
    r = await client.post("/oauth/token", data={"grant_type": "authorization_code"})
    assert r.status_code == 400 and r.json()["error"] == "invalid_request"
    r = await client.post("/oauth/token", data={"grant_type": "authorization_code", "code": "x", "redirect_uri": REDIRECT, "client_id": "nope", "code_verifier": "a" * 43})
    assert r.status_code == 401 and r.json()["error"] == "invalid_client"


# -- refresh -------------------------------------------------------------------------------------


async def refresh(client, client_id, token):
    return await client.post("/oauth/token", data={"grant_type": "refresh_token", "refresh_token": token, "client_id": client_id})


async def test_refresh_rotates(client, db):
    client_id, tok = await full_flow(client)
    r = await refresh(client, client_id, tok["refresh_token"])
    assert r.status_code == 200, r.text
    new = r.json()
    assert new["refresh_token"] != tok["refresh_token"] and new["access_token"] != tok["access_token"]
    assert (await client.post("/mcp", json=PING, headers={"Authorization": f"Bearer {tok['access_token']}"})).status_code == 401
    assert (await client.post("/mcp", json=PING, headers={"Authorization": f"Bearer {new['access_token']}"})).status_code == 200
    # Still one connection on the Connect page.
    assert len((await client.get("/me/api-tokens", headers=A)).json()["tokens"]) == 1


async def test_refresh_reuse_revokes_the_family(client, db):
    client_id, tok = await full_flow(client)
    new = (await refresh(client, client_id, tok["refresh_token"])).json()
    stolen = await refresh(client, client_id, tok["refresh_token"])
    assert stolen.status_code == 400 and stolen.json()["error"] == "invalid_grant"
    assert (await client.post("/mcp", json=PING, headers={"Authorization": f"Bearer {new['access_token']}"})).status_code == 401
    assert (await refresh(client, client_id, new["refresh_token"])).json()["error"] == "invalid_grant"
    assert (await client.get("/me/api-tokens", headers=A)).json()["tokens"] == []


async def test_refresh_needs_the_same_client(client):
    client_id, tok = await full_flow(client)
    other = await register(client, "Other")
    assert (await refresh(client, other, tok["refresh_token"])).json()["error"] == "invalid_grant"
    assert (await refresh(client, client_id, tok["refresh_token"])).status_code == 200


async def test_expired_refresh(client, db):
    client_id, tok = await full_flow(client)
    await db.execute(update(OAuthRefreshToken).values(expires_at=datetime.now(timezone.utc) - timedelta(seconds=1)))
    await db.commit()
    assert (await refresh(client, client_id, tok["refresh_token"])).json()["error"] == "invalid_grant"


async def test_expired_access_token_is_refused(client, db):
    client_id, tok = await full_flow(client)
    await db.execute(update(OAuthGrant).values(access_expires_at=datetime.now(timezone.utc) - timedelta(seconds=1)))
    await db.commit()
    r = await client.post("/mcp", json=PING, headers={"Authorization": f"Bearer {tok['access_token']}"})
    assert r.status_code == 401
    # The connection still shows (and can be revoked) while its refresh token lives.
    assert len((await client.get("/me/api-tokens", headers=A)).json()["tokens"]) == 1
    new = (await refresh(client, client_id, tok["refresh_token"])).json()
    assert (await client.post("/mcp", json=PING, headers={"Authorization": f"Bearer {new['access_token']}"})).status_code == 200


async def test_revoked_on_the_connect_page_is_refused(client, db):
    client_id, tok = await full_flow(client)
    token_id = (await client.get("/me/api-tokens", headers=A)).json()["tokens"][0]["id"]
    assert (await client.delete(f"/me/api-tokens/{token_id}", headers=A)).status_code == 200
    assert (await client.post("/mcp", json=PING, headers={"Authorization": f"Bearer {tok['access_token']}"})).status_code == 401
    assert (await refresh(client, client_id, tok["refresh_token"])).json()["error"] == "invalid_grant"


async def test_signing_in_again_replaces_the_clients_old_connection(client):
    client_id = await register(client)
    verifier, challenge = pkce()
    first = (await exchange(client, client_id, await code_for(client, client_id, challenge), verifier)).json()
    second = (await exchange(client, client_id, await code_for(client, client_id, challenge), verifier)).json()
    assert (await client.post("/mcp", json=PING, headers={"Authorization": f"Bearer {first['access_token']}"})).status_code == 401
    assert (await client.post("/mcp", json=PING, headers={"Authorization": f"Bearer {second['access_token']}"})).status_code == 200
    assert len((await client.get("/me/api-tokens", headers=A)).json()["tokens"]) == 1


async def test_too_many_connections(client, monkeypatch):
    monkeypatch.setattr(apitokens, "MAX_LIVE", 1)
    await full_flow(client)
    other = await register(client, "Cursor")
    _, challenge = pkce()
    r = await client.post("/oauth/authorize/approve", json=ask(other, challenge), headers=A)
    assert r.status_code == 409 and "revoke" in r.json()["error_description"]


async def test_token_user_dependency(client, db):
    from api.auth_tokens import user_for_bearer

    _, tok = await full_flow(client)
    found = await user_for_bearer(db, tok["access_token"])
    assert found is not None and found[0].email == "a@example.com"
    assert await user_for_bearer(db, "scr_nope") is None
    assert await user_for_bearer(db, "") is None


async def test_teams_and_v1_take_oauth_tokens_and_refuse_expired_ones(client, db, monkeypatch):
    """/teams (token or sign-in) and /v1 check tokens with api.auth_tokens, so an OAuth access token ends after its hour."""
    monkeypatch.setattr(settings, "teams_enabled", True)
    _, tok = await full_flow(client)
    bearer = {"Authorization": f"Bearer {tok['access_token']}"}
    assert (await client.get("/teams", headers=bearer)).status_code == 200
    assert (await client.get("/v1/teams", headers=bearer)).json() == {"teams": []}
    await db.execute(update(OAuthGrant).values(access_expires_at=datetime.now(timezone.utc) - timedelta(seconds=1)))
    await db.commit()
    for path in ("/teams", "/v1/teams"):
        r = await client.get(path, headers=bearer)
        assert r.status_code == 401, path
        assert "resource_metadata=" in r.headers["www-authenticate"]
    assert (await client.get("/teams", headers=A)).status_code == 200  # the web sign-in still works on /teams
