"""Who is signed in: the core asks `ext.identity`, and the dev header identity answers when no add-on is loaded."""

import pytest
from websockets.asyncio.client import connect
from websockets.exceptions import ConnectionClosed

from api import auth
from core.extensions import ext
from core.settings import settings
from tests.api.test_runs import hub, server  # noqa: F401  (fixtures)


class OneUser:
    """A test Identity that signs in one fixed email, for every request."""

    def __init__(self, email):
        self.email = email

    async def user_for_request(self, request, db):
        return await auth.user_for_email(db, self.email)

    async def user_for_websocket(self, websocket, db):
        return await auth.user_for_email(db, self.email)

    def may_sign_in(self, user):
        return True

    def is_admin(self, user):
        return False


async def test_no_addon_and_no_dev_auth_is_401(client, monkeypatch):
    monkeypatch.setattr(settings, "dev_auth", False)
    assert (await client.get("/me", headers={"X-Dev-User": "a@example.com"})).status_code == 401
    assert (await client.get("/me", headers={"Authorization": "Bearer x.y.z"})).status_code == 401


async def test_no_dev_auth_refuses_the_websocket(server, monkeypatch):  # noqa: F811
    addr, _ = server
    monkeypatch.setattr(settings, "dev_auth", False)
    url = f"ws://{addr}/runs/00000000-0000-0000-0000-000000000000/live?dev_user=a@example.com"
    async with connect(url, proxy=None) as ws:
        with pytest.raises(ConnectionClosed) as e:
            await ws.recv()
    assert e.value.rcvd.code == 4401


async def test_dev_header_signs_in_when_dev_auth_is_on(client):
    r = await client.get("/me", headers={"X-Dev-User": "a@example.com"})
    assert r.status_code == 200 and r.json()["email"] == "a@example.com" and r.json()["is_admin"] is False


async def test_dev_admin_is_always_false(client, monkeypatch):
    r = await client.get("/me", headers={"X-Dev-User": "a@example.com"})
    assert r.json()["is_admin"] is False


async def test_an_identity_point_replaces_the_dev_header(client, monkeypatch):
    monkeypatch.setattr(ext, "identity", OneUser("b@example.com"))
    assert (await client.get("/me")).json()["email"] == "b@example.com"
