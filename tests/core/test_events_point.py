"""The account and computer events point (core/extensions.py): hooks hear an account made and a computer started and
ended, one that raises never blocks the caller, and /me is the core fields alone without an add-on."""

import json

import pytest

from api import auth
from api.routes.runs import CreateRun
from api.routes import runs
from core import start_route
from core.extensions import ext
from db.models import Run, RunEvent
from tests.api.test_mcp import _host, _token, call, text_of
from tests.api.test_mcp import hub  # noqa: F401  (fixture)
from tests.api.test_runs import add_host, fresh

DEV = {"X-Dev-User": "a@example.com"}


class Boom:
    async def account_created(self, db, user_id):
        pass

    async def computer_started(self, db, run, via, queued):
        raise RuntimeError("Boom")

    async def computer_ended(self, db, run):
        pass


class Recorder:
    def __init__(self):
        self.log = []

    async def account_created(self, db, user_id):
        self.log.append(("account_created",))

    async def computer_started(self, db, run, via, queued):
        self.log.append(("started", via, queued))

    async def computer_ended(self, db, run):
        self.log.append(("ended", run.end_reason))


async def test_failing_hook_does_not_block_start(db, hub, monkeypatch, caplog):
    await add_host(db, total=2)
    monkeypatch.setattr(ext, "events", [Boom()])
    user = await auth.user_for_email(db, "a@example.com")
    out = await runs.start_run(db, hub, user.id, CreateRun(task_text="t", config={"harness": "external"}))
    await db.commit()
    assert (await fresh(db, Run, out["id"])).status == "starting"
    assert "Boom" in caplog.text


async def test_events_hear_start_and_end_with_the_route(client, db, hub, monkeypatch):
    seen = Recorder()
    monkeypatch.setattr(ext, "events", [seen])
    user, headers = await _token(db)
    await _host(db)
    rid = json.loads(text_of(await call(client, headers, "start_computer")))["run_id"]
    await call(client, headers, "stop_computer", {"run_id": rid})
    assert seen.log == [("account_created",), ("started", "mcp", False), ("ended", "user")]


async def test_me_has_only_core_fields_without_the_addon(client):
    assert set((await client.get("/me", headers=DEV)).json()) == {"id", "email", "is_admin", "joined"}


def test_route_mark_outer_wins_and_ends():
    assert start_route.current() == "web"
    with start_route.route("api"):
        with start_route.route("mcp"):  # /v1 calls the MCP code
            assert start_route.current() == "api"
        assert start_route.current() == "api"
    assert start_route.current() == "web"
    with pytest.raises(RuntimeError):
        with start_route.route("cli"):
            raise RuntimeError("the start failed")
    assert start_route.current() == "web"


async def test_ended_hook_rows_survive_a_queued_stop(client, db, hub, monkeypatch):
    """A computer_ended hook's write is committed with the run, not dropped (the hook runs before the commit)."""
    import uuid

    from sqlalchemy import select

    class Writes:
        async def account_created(self, db, user_id):
            pass

        async def computer_started(self, db, run, via, queued):
            pass

        async def computer_ended(self, db, run):
            db.add(RunEvent(run_id=run.id, kind="ended_probe", payload={"reason": run.end_reason}))

    monkeypatch.setattr(ext, "events", [Writes()])
    user = await auth.user_for_email(db, "a@example.com")
    uid, rid = user.id, uuid.uuid4()
    db.add(Run(id=rid, user_id=uid, status="queued", config={"harness": "external"}))
    await db.commit()
    assert (await client.post(f"/runs/{rid}/stop", headers=DEV)).status_code == 200
    await db.rollback()  # the session is shared with the app: only what was committed survives
    rows = (await db.execute(select(RunEvent).where(RunEvent.run_id == rid, RunEvent.kind == "ended_probe"))).scalars().all()
    assert [r.payload["reason"] for r in rows] == ["user"]
