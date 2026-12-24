"""A cpu_flag from the host agent sets runs.cpu_flagged_at once and is told to the add-on's listeners
(core/extensions.py `computer_flagged`), never to the run events. The hosted add-on's abuse log line is tested in
hosted/tests/api/test_cpu_flag.py."""

from sqlalchemy import func, select

from core.extensions import ext
from core.hostproto import RunEventMsg
from db.models import Run, RunEvent
from tests.api.test_hosts import add_host, add_run, fresh, host_ws, server, tokens, wait_for  # noqa: F401  (fixtures)


class Listener:
    def __init__(self):
        self.heard = []

    async def computer_flagged(self, db, run, flag, **details):
        self.heard.append((str(run.id), flag, details))


class Deaf:
    """A listener without the hook: it is skipped."""


async def test_cpu_flag_sets_column_tells_listeners_and_is_not_a_run_event(server, db, monkeypatch):
    listener = Listener()
    monkeypatch.setattr(ext, "events", [*ext.events, Deaf(), listener])
    h = await add_host(db); r = await add_run(db, h)
    async with host_ws(server, active=[str(r.id)]) as ws:
        await ws.send(RunEventMsg(run_id=str(r.id), kind="cpu_flag", payload={"minutes": 30, "cpus": 2.0}).model_dump_json())
        async def flagged(): return (await fresh(db, Run, r.id)).cpu_flagged_at is not None
        await wait_for(flagged)
        first = (await fresh(db, Run, r.id)).cpu_flagged_at
        await ws.send(RunEventMsg(run_id=str(r.id), kind="cpu_flag", payload={"minutes": 30, "cpus": 2.0}).model_dump_json())
        async def two(): return len(listener.heard) == 2
        await wait_for(two)
    assert (await fresh(db, Run, r.id)).cpu_flagged_at == first
    assert listener.heard[0] == (str(r.id), "cpu_flag", {"host": h.name, "minutes": 30, "cpus": 2.0})
    assert (await db.scalar(select(func.count()).select_from(RunEvent).where(RunEvent.run_id == r.id, RunEvent.kind == "cpu_flag"))) == 0


async def test_cpu_flag_with_no_listener_only_keeps_the_time(server, db):
    h = await add_host(db); r = await add_run(db, h)
    async with host_ws(server, active=[str(r.id)]) as ws:
        await ws.send(RunEventMsg(run_id=str(r.id), kind="cpu_flag", payload={"minutes": 30, "cpus": 2.0}).model_dump_json())
        async def flagged(): return (await fresh(db, Run, r.id)).cpu_flagged_at is not None
        await wait_for(flagged)
    assert (await db.scalar(select(func.count()).select_from(RunEvent).where(RunEvent.run_id == r.id, RunEvent.kind == "cpu_flag"))) == 0
