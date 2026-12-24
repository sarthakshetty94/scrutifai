"""Team GPU workers (docs/superpowers/specs/2026-12-19-team-gpu-and-layouts-design.md G1-G6): a proposed worker may ask
for a GPU, the owner can flip it before Start workers, a team has at most `team_max_gpu` GPU computers, and when no GPU
is free the worker starts as a normal computer and never fails."""

import uuid

import pytest
from sqlalchemy import select, update

from core.hostproto import StartRun
from core.settings import settings
from db.models import Host, Run, RunEvent, TeamMessage
from tests.api.test_mcp import FakeHub, _settings, _token, hub, rpc, text_of  # noqa: F401  (fixtures)
from tests.api.test_teams_v2 import (  # noqa: F401  (fixtures)
    H, OPUS, SONNET, TASK1, TASK2, _feed, _lead_head, _new, _propose, _running, _teams_on, mcall,
)

NO_FREE = "asked for a GPU, but none is free right now. It runs without one."


@pytest.fixture(autouse=True)
def _gpu_for_agents(monkeypatch):
    """The hosted rule these tests are about: GPU computers for connected agents are on, one per team. The open
    defaults (no team rule, no cap across hosts) have their own tests below."""
    monkeypatch.setattr(settings, "external_gpu", True)
    monkeypatch.setattr(settings, "team_max_gpu", 1)
    monkeypatch.setattr(settings, "max_gpu_runs", 4)


def _hw(start: StartRun) -> str:
    return (start.config or {}).get("hardware")


async def _runs(db, team_id) -> dict[str, Run]:
    rows = (
        await db.execute(select(Run).where(Run.team_id == uuid.UUID(team_id)).execution_options(populate_existing=True))
    ).scalars().all()
    return {r.team_label: r for r in rows}


async def _accept(client, team, pid, body=None):
    r = await client.post(f"/teams/{team['id']}/proposals/{pid}/accept", json=body, headers=H)
    assert r.status_code == 200, r.text
    return r.json()["members"]


async def _gpu_slots(db, n: int):
    await db.execute(update(Host).values(gpu_slots=n))
    await db.commit()


async def test_proposal_keeps_gpu_choice(client, db, hub):
    team = await _new(client, db, models=[SONNET])
    await _running(db, team["id"])
    await _propose(client, db, team, [{"task": TASK1, "model": SONNET["id"], "gpu": True}, {"task": TASK2, "model": SONNET["id"]}])
    feed = await _feed(client, team["id"])
    assert [w["gpu"] for w in feed["proposal"]["workers"]] == [True, False]
    assert feed["gpu"] == {"used": 0, "max": 1, "free": True}


async def test_proposal_refuses_a_gpu_that_is_not_true_or_false(client, db, hub):
    team = await _new(client, db, models=[SONNET])
    await _running(db, team["id"])
    head, _ = await _lead_head(db, team)
    res = await mcall(client, head, "propose_workers", {"workers": [{"task": TASK1, "model": SONNET["id"], "gpu": "yes"}]})
    assert res["isError"] and "gpu" in text_of(res)


async def test_accept_gives_gpu_when_free(client, db, hub):
    team = await _new(client, db, models=[SONNET])
    await _running(db, team["id"])
    pid, _, _ = await _propose(client, db, team, [{"task": TASK1, "model": SONNET["id"], "gpu": True}, {"task": TASK2, "model": SONNET["id"]}])
    new = await _accept(client, team, pid)
    assert [(m["label"], m["gpu"]) for m in new] == [("W1", True), ("W2", False)]
    assert [_hw(s) for s in hub.sent(StartRun)] == ["cpu", "gpu", "cpu"]
    feed = await _feed(client, team["id"])
    assert {m["label"]: m["gpu"] for m in feed["members"]} == {"Lead": False, "W1": True, "W2": False}
    assert feed["gpu"]["used"] == 1 and feed["gpu"]["free"] is False
    assert not [m for m in feed["messages"] if NO_FREE in m["text"]]


async def test_accept_falls_back_when_no_gpu_host(client, db, hub):
    team = await _new(client, db, models=[SONNET])
    await _running(db, team["id"])
    await _gpu_slots(db, 0)
    pid, _, _ = await _propose(client, db, team, [{"task": TASK1, "model": SONNET["id"], "gpu": True}])
    assert (await _feed(client, team["id"]))["gpu"]["free"] is False
    new = await _accept(client, team, pid)
    assert new[0]["gpu"] is False
    assert _hw(hub.sent(StartRun)[-1]) == "cpu"
    lines = [m.text for m in (await db.execute(select(TeamMessage).where(TeamMessage.sender == "system"))).scalars()]
    assert f"W1 {NO_FREE}" in lines
    runs = await _runs(db, team["id"])
    [note] = (await db.execute(select(RunEvent).where(RunEvent.run_id == runs["Lead"].id, RunEvent.kind == "user_message"))).scalars().all()
    assert "W1 asked for a GPU, but none is free right now" in note.payload["text"]


async def test_second_gpu_in_team_falls_back(client, db, hub):
    team = await _new(client, db, models=[SONNET])
    await _running(db, team["id"])
    await _gpu_slots(db, 2)  # the host could take two: the team rule still allows one
    pid, _, _ = await _propose(client, db, team, [{"task": TASK1, "model": SONNET["id"], "gpu": True}, {"task": TASK2, "model": SONNET["id"], "gpu": True}])
    new = await _accept(client, team, pid)
    assert [m["gpu"] for m in new] == [True, False]
    assert [_hw(s) for s in hub.sent(StartRun)] == ["cpu", "gpu", "cpu"]


async def test_gpu_taken_between_proposal_and_accept_falls_back(client, db, hub):
    team = await _new(client, db, models=[SONNET])
    await _running(db, team["id"])
    pid, _, _ = await _propose(client, db, team, [{"task": TASK1, "model": SONNET["id"], "gpu": True}])
    assert (await _feed(client, team["id"]))["gpu"]["free"] is True
    host = (await db.execute(select(Host))).scalars().first()
    other_user = (await db.execute(select(Run.user_id))).scalars().first()
    db.add(Run(user_id=other_user, status="running", config={"hardware": "gpu"}, task_text="x", host_id=host.id))
    await db.commit()
    new = await _accept(client, team, pid)
    assert new[0]["gpu"] is False and _hw(hub.sent(StartRun)[-1]) == "cpu"


async def test_owner_override_turns_gpu_off_and_on(client, db, hub):
    team = await _new(client, db, models=[SONNET])
    await _running(db, team["id"])
    pid, _, _ = await _propose(client, db, team, [{"task": TASK1, "model": SONNET["id"], "gpu": True}, {"task": TASK2, "model": SONNET["id"]}])
    new = await _accept(client, team, pid, {"gpu": {"W1": False, "W2": True}})
    assert [(m["label"], m["gpu"]) for m in new] == [("W1", False), ("W2", True)]
    bad = await client.post(f"/teams/{team['id']}/proposals/{pid}/accept", json={"gpu": {"W1": "on"}}, headers=H)
    assert bad.status_code == 422


async def test_no_team_rule_gives_every_free_gpu_slot(client, db, hub, monkeypatch):
    """The open defaults: `team_max_gpu` 0 and `max_gpu_runs` 0 are no cap. The machine's GPU slots are the limit."""
    monkeypatch.setattr(settings, "team_max_gpu", 0)
    monkeypatch.setattr(settings, "max_gpu_runs", 0)
    team = await _new(client, db, models=[SONNET])
    await _running(db, team["id"])
    await _gpu_slots(db, 2)
    workers = [{"task": t, "model": SONNET["id"], "gpu": True} for t in (TASK1, TASK2, "Check the render")]
    pid, _, _ = await _propose(client, db, team, workers)
    assert (await _feed(client, team["id"]))["gpu"] == {"used": 0, "max": 2, "free": True}  # max: what it can have now
    new = await _accept(client, team, pid)
    assert [m["gpu"] for m in new] == [True, True, False]  # two GPU slots, so the third runs without one
    assert (await _feed(client, team["id"]))["gpu"] == {"used": 2, "max": 2, "free": False}


async def test_the_cap_across_hosts_still_limits_a_team_with_no_team_rule(client, db, hub, monkeypatch):
    monkeypatch.setattr(settings, "team_max_gpu", 0)
    monkeypatch.setattr(settings, "max_gpu_runs", 1)
    team = await _new(client, db, models=[SONNET])
    await _running(db, team["id"])
    await _gpu_slots(db, 2)
    pid, _, _ = await _propose(client, db, team, [{"task": TASK1, "model": SONNET["id"], "gpu": True}, {"task": TASK2, "model": SONNET["id"], "gpu": True}])
    assert (await _feed(client, team["id"]))["gpu"] == {"used": 0, "max": 1, "free": True}
    assert [m["gpu"] for m in await _accept(client, team, pid)] == [True, False]


async def test_no_team_rule_on_a_machine_with_no_gpu_runs_the_worker_without_one(client, db, hub, monkeypatch):
    monkeypatch.setattr(settings, "team_max_gpu", 0)
    monkeypatch.setattr(settings, "max_gpu_runs", 0)
    team = await _new(client, db, models=[SONNET])
    await _running(db, team["id"])
    await _gpu_slots(db, 0)
    pid, _, _ = await _propose(client, db, team, [{"task": TASK1, "model": SONNET["id"], "gpu": True}])
    assert (await _feed(client, team["id"]))["gpu"] == {"used": 0, "max": 0, "free": False}
    assert (await _accept(client, team, pid))[0]["gpu"] is False


async def test_no_gpu_for_connected_agents_means_none(client, db, hub, monkeypatch):
    """`external_gpu` off (production): a worker that asks for a GPU starts on a CPU computer, never a 503."""
    monkeypatch.setattr(settings, "external_gpu", False)
    team = await _new(client, db, models=[SONNET])
    await _running(db, team["id"])
    pid, _, _ = await _propose(client, db, team, [{"task": TASK1, "model": SONNET["id"], "gpu": True}])
    assert (await _feed(client, team["id"]))["gpu"] == {"used": 0, "max": 0, "free": False}
    assert (await _accept(client, team, pid))[0]["gpu"] is False
    assert _hw(hub.sent(StartRun)[-1]) in (None, "cpu")


# -- G6: the same option through MCP, POST /teams and /v1 --------------------------------------------


async def test_mcp_propose_tool_has_gpu_and_team_status_shows_it(client, db, hub):
    team = await _new(client, db, models=[SONNET])
    await _running(db, team["id"])
    head, _ = await _lead_head(db, team)
    r = await client.post("/mcp", json=rpc("tools/list", {}), headers=head)
    propose = next(t for t in r.json()["result"]["tools"] if t["name"] == "propose_workers")
    assert propose["inputSchema"]["properties"]["workers"]["items"]["properties"]["gpu"]["type"] == "boolean"
    pid, _, _ = await _propose(client, db, team, [{"task": TASK1, "model": SONNET["id"], "gpu": True}])
    await _accept(client, team, pid)
    res = await mcall(client, head, "team_status")
    import json

    status = json.loads(res["content"][-1]["text"])  # after the owner block (the Start workers note)
    assert status["gpu"]["used"] == 1
    assert {m["label"]: m["gpu"] for m in status["members"]} == {"Lead": False, "W1": True}


async def test_create_team_gpu_worker_up_front(client, db, hub):
    team = await _new(client, db, workers=2, gpu=True)
    assert [(m["label"], m["gpu"]) for m in team["members"]] == [("Lead", False), ("W1", True), ("W2", False)]
    assert [_hw(s) for s in hub.sent(StartRun)] == ["cpu", "gpu", "cpu"]
    assert (await client.post("/teams", json={"gpu": "yes"}, headers=H)).status_code == 422


async def test_create_team_gpu_falls_back_up_front(client, db, hub):
    await _new(client, db)  # makes the host
    await _gpu_slots(db, 0)
    team = await _new(client, db, workers=1, gpu=True)
    assert [m["gpu"] for m in team["members"]] == [False, False]
    feed = await _feed(client, team["id"])
    assert any(m["text"] == f"W1 {NO_FREE}" for m in feed["messages"])


async def test_v1_team_gpu(client, db, hub):
    _, auth = await _token(db, "a@example.com")
    await _new(client, db)  # makes the host
    r = await client.post("/v1/teams", json={"name": "Render", "workers": 1, "gpu": True}, headers=auth)
    assert r.status_code == 201, r.text
    assert [m.get("gpu") for m in r.json()["members"]] == [False, True]
