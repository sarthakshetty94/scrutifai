import asyncio
import contextlib
import socket

import pytest
import uvicorn
from sqlalchemy import func, select
from sqlalchemy.ext.asyncio import async_sessionmaker
from websockets.asyncio.client import connect
from websockets.exceptions import ConnectionClosed

from core.settings import settings
from db.models import User
from db.session import get_db


async def count(db, model):
    return (await db.execute(select(func.count()).select_from(model))).scalar_one()

async def test_dev_sign_in_creates_one_verified_user_without_credit(client, db):
    # The core's version of the changed-email test: the dev identity has no email change, so only a verified user
    # that is made once, is not an admin and gets no sign-up credit. The email-change rule is tested in hosted/.
    for _ in range(2):
        r = await client.get("/me", headers={"X-Dev-User": "u@x.test"})
        assert r.status_code == 200 and r.json()["is_admin"] is False
    assert await count(db, User) == 1
    u = (await db.execute(select(User))).scalar_one()
    assert u.email == "u@x.test" and u.email_verified


async def test_dev_auth_off_rejects_x_dev_user(client, monkeypatch):
    monkeypatch.setattr(settings, "dev_auth", False)
    assert (await client.get("/me", headers={"X-Dev-User": "a@example.com"})).status_code == 401
    assert (await client.get("/me?dev_user=a@example.com")).status_code == 401


@contextlib.asynccontextmanager
async def ws_server(db):
    """The app under uvicorn on a free port. Yields the port and a session maker."""
    from api.main import app

    maker = async_sessionmaker(db.bind, expire_on_commit=False)

    async def _get_db():
        async with maker() as s:
            yield s

    app.dependency_overrides[get_db] = _get_db
    sock = socket.socket()
    sock.bind(("127.0.0.1", 0))
    port = sock.getsockname()[1]
    srv = uvicorn.Server(uvicorn.Config(app, ws="wsproto", lifespan="off", log_level="warning", timeout_graceful_shutdown=2))
    task = asyncio.create_task(srv.serve(sockets=[sock]))
    while not srv.started:
        await asyncio.sleep(0.01)
    try:
        yield port, maker
    finally:
        srv.should_exit = True
        await task
        app.dependency_overrides.clear()


async def test_ws_without_token_closes_4401(db):
    async with ws_server(db) as (port, _):
        async with connect(f"ws://127.0.0.1:{port}/runs/00000000-0000-0000-0000-000000000000/events") as ws:
            with pytest.raises(ConnectionClosed) as e:
                await ws.recv()
        assert e.value.rcvd.code == 4401
        assert await count(db, User) == 0
