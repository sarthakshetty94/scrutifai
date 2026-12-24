"""Exit test 5 of the open edition boundary: the open mode, with no add-on, end to end through the API. Computers start
by /mcp and /v1, a team of three talks in #team, a computer's output is saved by the host and downloaded by its signed
link, and everything stops. The host is a fake hub for commands; its reports (`running`, the uploads, `done`) go
through the real hub handling and the real host upload route."""

import json
import uuid
from types import SimpleNamespace

import pytest
from sqlalchemy import func, select

from api.hosts import hub as host_hub
from core.extensions import ext
from core.hostproto import RunStatus
from core.sessions.lifecycle import LIVE
from core.settings import settings
from db.models import Host, Run, Team
from tests.api.test_mcp import _settings, _token, call, hub, text_of  # noqa: F401  (fixtures)

OWNER = "a@example.com"
HOST_TOKEN = "tok-h1"


@pytest.fixture(autouse=True)
def _host_token(monkeypatch):
    monkeypatch.setattr(settings, "host_tokens", {"h1": HOST_TOKEN})


async def _host(db, total: int) -> Host:
    h = Host(name="h1", token_hash="x", total_slots=total, gpu_slots=1, online=True)
    db.add(h)
    await db.commit()
    return h


async def _host_reports(db, host: Host, run_ids, status: str) -> None:
    """The host's status report for each run, applied as the hub applies one from the host's websocket."""
    conn = SimpleNamespace(name=host.name, host_id=host.id)
    for rid in run_ids:
        await host_hub._apply(db, conn, RunStatus(run_id=str(rid), status=status))


async def _host_saves_output(client, run_id, path: str, body: bytes) -> None:
    """What the host agent does while a computer stops: it uploads a file of /home/agent/output."""
    r = await client.put(f"/hosts/runs/{run_id}/files/output/{path}", content=body, headers={"X-Host-Token": HOST_TOKEN})
    assert r.status_code == 201, r.text


async def _statuses(db, user_id) -> set[str]:
    rows = (await db.execute(select(Run.status).where(Run.user_id == user_id).execution_options(populate_existing=True))).scalars().all()
    await db.commit()
    return set(rows)


async def test_open_mode_end_to_end(client, db, hub):
    assert ext.loaded is None  # the open edition; teams are on by default, no test switch turns them on
    user, auth = await _token(db, OWNER)
    host = await _host(db, total=8)

    # Two computers: one by the connector's MCP tool, one by the REST API.
    res = await call(client, auth, "start_computer", {"title": "By MCP"})
    assert not res.get("isError"), res
    by_mcp = json.loads(text_of(res))["run_id"]
    r = await client.post("/v1/computers", json={"title": "By v1"}, headers=auth)
    assert r.status_code == 201, r.text
    by_v1 = r.json()["run_id"]

    # A team: start_team makes the Lead, the Lead proposes two workers, the owner presses Start workers.
    res = await call(client, auth, "start_team", {"name": "Grants", "task": "Find grants"})
    assert not res.get("isError"), res
    team = json.loads(text_of(res))
    team_id, lead = team["team_id"], team["lead_run_id"]
    workers = [{"task": f"Part {i}", "model": "claude-sonnet-5-5"} for i in (1, 2)]
    res = await call(client, auth, "propose_workers", {"run_id": lead, "workers": workers})
    assert not res.get("isError"), res
    proposal = json.loads(text_of(res))["proposal_id"]
    r = await client.post(f"/teams/{team_id}/proposals/{proposal}/accept", headers={"X-Dev-User": OWNER})
    assert r.status_code == 200, r.text
    members = (await client.get(f"/v1/teams/{team_id}", headers=auth)).json()["members"]
    assert [m["label"] for m in members] == ["Lead", "W1", "W2"]
    w1 = next(m["run_id"] for m in members if m["label"] == "W1")
    team_runs = [m["run_id"] for m in members]

    await _host_reports(db, host, [by_mcp, by_v1, *team_runs], "running")
    assert await _statuses(db, user.id) == {"running"}

    # #team: the Lead posts, a worker reads it through its member connection, the owner sees it in the feed.
    res = await call(client, auth, "team_post", {"run_id": lead, "text": "hello team"})
    assert not res.get("isError"), res
    res = await call(client, {**auth, "X-ScrutifAI-Member": w1}, "read_messages", {})
    assert not res.get("isError"), res
    assert "hello team" in text_of(res)
    feed = (await client.get(f"/v1/teams/{team_id}", headers=auth)).json()
    assert any(m["from"] == "Lead" and m["text"] == "hello team" for m in feed["messages"])

    # Stop the MCP computer: the host saves its output and reports done; the owner downloads it by its link.
    res = await call(client, auth, "stop_computer", {"run_id": by_mcp})
    assert not res.get("isError"), res
    await _host_saves_output(client, by_mcp, "report.txt", b"done")
    await _host_reports(db, host, [by_mcp], "done")
    out = (await client.get(f"/v1/computers/{by_mcp}/outputs", headers=auth)).json()
    [saved] = out["outputs"]
    assert saved["path"] == "report.txt" and saved["size_bytes"] == 4
    got = await client.get(saved["url"].removeprefix(settings.web_url.rstrip("/")))  # the signed link is enough
    assert got.status_code == 200 and got.content == b"done"

    # Stop the rest: the /v1 computer and the team, then the host's done for each.
    assert (await client.post(f"/v1/computers/{by_v1}/stop", headers=auth)).status_code == 200
    r = await client.post(f"/v1/teams/{team_id}/stop", headers=auth)
    assert r.status_code == 200, r.text
    assert (await db.get(Team, uuid.UUID(team_id), populate_existing=True)).stopped_at is not None
    await db.commit()
    await _host_reports(db, host, [by_v1, *team_runs], "done")

    assert await _statuses(db, user.id) <= {"rating_pending", "done", "failed"}
    live = select(func.count()).select_from(Run).where(Run.user_id == user.id, Run.status.in_([s.value for s in LIVE]))
    assert await db.scalar(live) == 0
