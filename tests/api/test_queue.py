"""The run queue: caps on live CPU and GPU runs across all hosts, a waiting line, and starting the oldest
waiting run when a slot frees."""

import uuid

import pytest
from sqlalchemy import select

from api import auth
from api.routes.runs import CreateRun, start_queued, start_run
from core.hostproto import StartRun
from core.settings import settings
from db.models import Run
from tests.api.test_runs import A, B, add_host, events_of, fresh, hub, set_status  # noqa: F401  (hub is a fixture)

C = {"X-Dev-User": "c@example.com"}
CFG = {"harness": "external", "hardware": "cpu"}
GPU_CFG = {**CFG, "hardware": "gpu"}


@pytest.fixture(autouse=True)
def caps(monkeypatch):
    monkeypatch.setattr(settings, "max_cpu_runs", 1)
    monkeypatch.setattr(settings, "max_gpu_runs", 1)


async def start(db, hub, headers=A, cfg=CFG, task="write hello.txt") -> dict:
    """Start a computer for the user the headers name: {"id", "status"}."""
    user = await auth.user_for_email(db, headers["X-Dev-User"])
    return await start_run(db, hub, user.id, CreateRun(task_text=task, config=cfg))


def starts(hub) -> list[str]:
    return [m.run_id for _, m in hub.commands if isinstance(m, StartRun)]


async def test_full_run_waits_in_line(client, db, hub):
    await add_host(db, total=10, gpu=10)
    first = await start(db, hub)
    assert first["status"] == "starting"
    r = await start(db, hub, B)
    assert r["status"] == "queued"
    rid = r["id"]
    assert starts(hub) == [first["id"]]  # no StartRun for the waiting run
    assert [e.payload for e in await events_of(db, uuid.UUID(rid))] == [{"status": "queued", "reason": None}]
    got = (await client.get(f"/runs/{rid}", headers=B)).json()
    assert (got["status"], got["queue_position"]) == ("queued", 1)
    assert "queue_position" not in (await client.get(f"/runs/{first['id']}", headers=A)).json()


async def test_no_host_waits_in_line(client, db, hub):
    await add_host(db, online=False)
    r = await start(db, hub)
    assert r["status"] == "queued"
    assert hub.commands == []
    await add_host(db, "h2")
    assert await start_queued(db, hub) == [uuid.UUID(r["id"])]


async def test_oldest_starts_when_a_slot_frees(client, db, hub):
    await add_host(db, total=10, gpu=10)
    a = (await start(db, hub))["id"]
    b = (await start(db, hub, B))["id"]
    c = (await start(db, hub, C))["id"]
    assert await start_queued(db, hub) == []  # still full

    await set_status(db, a, "done")
    hub.commands.clear()
    assert await start_queued(db, hub) == [uuid.UUID(b)]
    [(host, msg)] = hub.commands
    assert (host, msg.run_id) == ("h1", b)
    run_b = await fresh(db, Run, uuid.UUID(b))
    assert run_b.status == "starting" and msg.gateway_token == ""
    assert msg.task_text == "write hello.txt" and msg.config["hardware"] == "cpu"
    assert [e.payload["status"] for e in await events_of(db, run_b.id)] == ["queued", "starting"]
    assert (await client.get(f"/runs/{c}", headers=C)).json()["queue_position"] == 1


async def test_gpu_line_does_not_hold_up_cpu_runs(client, db, hub, monkeypatch):
    monkeypatch.setattr(settings, "external_gpu", True)
    await add_host(db, total=10, gpu=10)
    assert (await start(db, hub, A, GPU_CFG))["status"] == "starting"
    assert (await start(db, hub, B, GPU_CFG))["status"] == "queued"
    assert (await start(db, hub, C))["status"] == "starting"


async def test_cpu_and_gpu_caps_count_runs_on_every_host(client, db, hub, monkeypatch):
    monkeypatch.setattr(settings, "max_cpu_runs", 2)
    await add_host(db, "h1", total=1, gpu=1)
    await add_host(db, "h2", total=1, gpu=1)
    await add_host(db, "h3", total=1, gpu=1)
    assert (await start(db, hub, A))["status"] == "starting"
    assert (await start(db, hub, B))["status"] == "starting"
    assert (await start(db, hub, C))["status"] == "queued"  # h3 is free, but 2 CPU runs are live


async def test_new_run_does_not_jump_the_line(client, db, hub):
    await add_host(db, total=10, gpu=10)
    a = (await start(db, hub))["id"]
    b = (await start(db, hub, B))["id"]
    await set_status(db, a, "done")  # a slot is free, but b has waited longer
    assert (await start(db, hub, C))["status"] == "queued"
    assert await start_queued(db, hub) == [uuid.UUID(b)]


async def test_stop_a_waiting_run(client, db, hub):
    await add_host(db, total=10, gpu=10)
    await start(db, hub)
    b = (await start(db, hub, B))["id"]
    hub.commands.clear()
    r = await client.post(f"/runs/{b}/stop", headers=B)
    assert r.status_code == 200 and r.json()["status"] == "failed"
    run = await fresh(db, Run, uuid.UUID(b))
    assert (run.status, run.end_reason) == ("failed", "user")
    assert hub.commands == []
    assert await start_queued(db, hub) == []


async def test_a_user_can_queue_several_runs(client, db, hub):
    await add_host(db, total=10, gpu=10)
    await start(db, hub)
    assert (await start(db, hub, B))["status"] == "queued"
    assert (await start(db, hub, B))["status"] == "queued"


async def test_failed_start_of_a_waiting_run_marks_it_failed(client, db, hub):
    await add_host(db, total=10, gpu=10)
    a = (await start(db, hub))["id"]
    b = (await start(db, hub, B))["id"]
    await set_status(db, a, "done")
    hub.fail["start_run"] = "refused"
    assert await start_queued(db, hub) == [uuid.UUID(b)]
    run = await fresh(db, Run, uuid.UUID(b))
    assert (run.status, run.end_reason) == ("failed", "start_failed")
    rows = (await db.execute(select(Run).where(Run.status == "queued"))).scalars().all()
    assert rows == []
