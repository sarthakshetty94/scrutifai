"""/me/api-tokens: make a token (shown once), list and revoke. Only a signed-in person, never an API token."""

import pytest

from core import apitokens
from core.settings import settings
from db.models import ApiToken

A = {"X-Dev-User": "a@example.com"}
B = {"X-Dev-User": "b@example.com"}


@pytest.fixture(autouse=True)
def _web(monkeypatch):
    monkeypatch.setattr(settings, "web_url", "https://app.example.com")


async def test_make_list_revoke(client, db):
    r = await client.post("/me/api-tokens", json={"name": "laptop"}, headers=A)
    assert r.status_code == 201, r.text
    made = r.json()
    token = made["token"]
    assert token.startswith("scr_")
    assert made["last4"] == token[-4:]
    assert made["name"] == "laptop"
    assert "claude mcp add --transport http --scope user scrutifai https://app.example.com/mcp" in made["command"]
    assert f'--header "Authorization: Bearer {token}"' in made["command"]

    listed = (await client.get("/me/api-tokens", headers=A)).json()
    assert [t["id"] for t in listed["tokens"]] == [made["id"]]
    assert "token" not in listed["tokens"][0]
    assert listed["tokens"][0]["last4"] == token[-4:]

    assert (await client.delete(f"/me/api-tokens/{made['id']}", headers=A)).status_code == 200
    assert (await client.get("/me/api-tokens", headers=A)).json()["tokens"] == []
    assert await apitokens.user_for_token(db, token) is None


async def test_another_user_cannot_see_or_revoke(client):
    made = (await client.post("/me/api-tokens", json={}, headers=A)).json()
    assert (await client.get("/me/api-tokens", headers=B)).json()["tokens"] == []
    assert (await client.delete(f"/me/api-tokens/{made['id']}", headers=B)).status_code == 404
    assert len((await client.get("/me/api-tokens", headers=A)).json()["tokens"]) == 1


async def test_bad_id_is_404(client):
    assert (await client.delete("/me/api-tokens/not-a-uuid", headers=A)).status_code == 404


async def test_an_api_token_cannot_manage_tokens(client, monkeypatch):
    made = (await client.post("/me/api-tokens", json={}, headers=A)).json()
    monkeypatch.setattr(settings, "dev_auth", False)
    bearer = {"Authorization": f"Bearer {made['token']}"}
    assert (await client.get("/me/api-tokens", headers=bearer)).status_code == 401
    assert (await client.post("/me/api-tokens", json={}, headers=bearer)).status_code == 401
    assert (await client.get("/me", headers=bearer)).status_code == 401


async def test_limit_is_409(client, db, monkeypatch):
    monkeypatch.setattr(apitokens, "MAX_LIVE", 1)
    assert (await client.post("/me/api-tokens", json={}, headers=A)).status_code == 201
    assert (await client.post("/me/api-tokens", json={}, headers=A)).status_code == 409


async def test_rows_store_no_token(client, db):
    made = (await client.post("/me/api-tokens", json={"name": "x"}, headers=A)).json()
    row = await db.get(ApiToken, __import__("uuid").UUID(made["id"]))
    assert row.token_hash == apitokens.hash_token(made["token"])
