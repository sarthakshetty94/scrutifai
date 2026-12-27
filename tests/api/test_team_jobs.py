"""Job titles for team members (api/teams.py `clean_job`, `set_job`; migration 0058): a member keeps its label and
may also have a job such as "QA tester". The Lead gives one with each proposed worker, the owner sets or changes any
member's on the team page (PATCH /teams/{id}/members/{label}), and every list of members carries it."""

import importlib.util
import json
import uuid
from pathlib import Path

import pytest
import sqlalchemy as sa
from fastapi import HTTPException
from sqlalchemy import select, update

from api import teams as teams_mod
from api.routes import mcp as mcp_mod
from db.models import Run, RunEvent, Team, TeamMessage, TeamProposal
from tests.api.test_mcp import FakeHub, _settings, _token, hub, rpc, text_of  # noqa: F401  (fixtures)
from tests.api.test_team_tree import _big_limit, _bigger_host, _member_head, _propose_as  # noqa: F401  (fixtures)
from tests.api.test_teams_v2 import H, OPUS, SONNET, _feed, _new, _propose, _running, _teams_on, mcall  # noqa: F401

M = SONNET["id"]
ROOT = Path(__file__).resolve().parents[2]


async def _team(client, db, **body):
    await _bigger_host(db)
    team = await _new(client, db, models=[SONNET, OPUS], **body)
    await _running(db, team["id"])
    return team


async def _jobs(db, team_id) -> dict:
    rows = (await db.execute(select(Run.team_label, Run.team_job).where(Run.team_id == uuid.UUID(team_id)))).all()
    await db.commit()
    return {label: job for label, job in rows}


async def _lines(db, team_id) -> list[str]:
    rows = (
        await db.execute(
            select(TeamMessage.text).where(TeamMessage.team_id == uuid.UUID(team_id), TeamMessage.sender == "system")
            .order_by(TeamMessage.id)
        )
    ).scalars().all()
    await db.commit()
    return list(rows)


async def _set(client, team, label, job, headers=H):
    return await client.patch(f"/teams/{team['id']}/members/{label}", json={"job": job}, headers=headers)


# -- the rules (J2) --------------------------------------------------------------------------------


def test_a_job_is_trimmed_text_on_one_line_of_at_most_40_characters():
    assert teams_mod.JOB_MAX == 40
    assert teams_mod.clean_job("  QA tester ") == "QA tester"
    assert teams_mod.clean_job("x" * 40) == "x" * 40
    for none in (None, "", "   ", "\n"):
        assert teams_mod.clean_job(none) is None
    for bad, says in (("x" * 41, "40"), ("QA\ntester", "one line"), ("QA\rtester", "one line"), (5, "text"),
                      (["QA tester"], "text"), (True, "text"), ({"job": "x"}, "text")):
        with pytest.raises(HTTPException) as e:
            teams_mod.clean_job(bad)
        assert e.value.status_code == 422 and says in e.value.detail, (bad, e.value.detail)


async def test_a_proposal_keeps_each_workers_job(client, db, hub):
    team = await _team(client, db)
    pid, _, _ = await _propose(client, db, team, [
        {"task": "Write the code", "model": M, "job": "  Software engineer "}, {"task": "Test it", "model": M, "job": "QA tester"},
        {"task": "Anything else", "model": M},
    ])
    p = await db.get(TeamProposal, uuid.UUID(pid), populate_existing=True)
    assert [(w["label"], w["job"]) for w in p.workers] == [("W1", "Software engineer"), ("W2", "QA tester"), ("W3", None)]
    feed = await _feed(client, team["id"])
    assert [w["job"] for w in feed["proposal"]["workers"]] == ["Software engineer", "QA tester", None]
    assert await _jobs(db, team["id"]) == {"Lead": None}  # nothing starts, and the Lead has no job until the owner gives one


async def test_a_proposal_made_before_jobs_shows_no_job(client, db, hub):
    team = await _team(client, db)
    db.add(TeamProposal(id=uuid.uuid4(), team_id=uuid.UUID(team["id"]), workers=[{"label": "W1", "task": "t", "model": M}]))
    await db.commit()
    feed = await _feed(client, team["id"])
    assert feed["proposal"]["workers"][0]["job"] is None


async def test_a_bad_job_refuses_the_proposal_in_plain_words(client, db, hub):
    team = await _team(client, db)
    lead = await _member_head(db, team["id"], "Lead")
    for job, says in (("x" * 41, "at most 40 characters"), ("QA\ntester", "one line"), (7, "a job is text"), (["QA"], "a job is text")):
        res = await _propose_as(client, lead, [{"task": "Test it", "model": M, "job": job}])
        assert res.get("isError") and says in text_of(res), (job, text_of(res))
    assert (await db.execute(select(TeamProposal))).scalars().all() == []
    sub = await _propose_as(client, lead, [{"task": "Lead the tests", "model": M, "role": "lead", "job": "x" * 41}])
    assert sub.get("isError") and "at most 40 characters" in text_of(sub)  # a sub-Lead's job has the same rules


# -- the job reaches the run when the workers start (J2) ----------------------------------------------


async def test_start_workers_writes_each_job_to_its_run(client, db, hub):
    team = await _team(client, db)
    pid, _, _ = await _propose(client, db, team, [
        {"task": "Write the code", "model": M, "job": "Software engineer"}, {"task": "Lead the tests", "model": M, "role": "lead", "job": "QA lead"},
        {"task": "Anything else", "model": M},
    ])
    r = await client.post(f"/teams/{team['id']}/proposals/{pid}/accept", headers=H)
    assert r.status_code == 200, r.text
    assert {m["label"]: m["job"] for m in r.json()["members"]} == {"W1": "Software engineer", "L1": "QA lead", "W2": None}
    assert await _jobs(db, team["id"]) == {"Lead": None, "W1": "Software engineer", "L1": "QA lead", "W2": None}
    again = await client.post(f"/teams/{team['id']}/proposals/{pid}/accept", headers=H)  # a second press: the same members
    assert {m["label"]: m["job"] for m in again.json()["members"]} == {"W1": "Software engineer", "L1": "QA lead", "W2": None}
    feed = await _feed(client, team["id"])
    assert {m["label"]: m["job"] for m in feed["members"]} == {"Lead": None, "W1": "Software engineer", "L1": "QA lead", "W2": None}
    assert [w["job"] for w in feed["proposal"]["workers"]] == ["Software engineer", "QA lead", None]


async def test_auto_start_writes_each_job_to_its_run(client, db, hub):
    team = await _team(client, db, layout={"sub_leads": 0, "workers_each": 0, "lead_workers": 2, "gpu": False})
    lead = await _member_head(db, team["id"], "Lead")
    res = await _propose_as(client, lead, [{"task": "Write the code", "model": M, "job": "Software engineer"}, {"task": "Test it", "model": M, "job": "QA tester"}])
    assert not res.get("isError"), res
    assert json.loads(text_of(res))["started"] == ["W1", "W2"]
    assert await _jobs(db, team["id"]) == {"Lead": None, "W1": "Software engineer", "W2": "QA tester"}


# -- the owner names a member (J3) --------------------------------------------------------------------


async def test_the_owner_sets_changes_and_removes_a_job(client, db, hub):
    team = await _new(client, db, models=[SONNET], workers=1)
    await _running(db, team["id"])
    r = await _set(client, team, "W1", "  QA tester ")
    assert r.status_code == 200, r.text
    assert (r.json()["label"], r.json()["job"], r.json()["role"]) == ("W1", "QA tester", "worker")
    assert (await _set(client, team, "Lead", "Project lead")).status_code == 200  # the Lead too
    assert await _jobs(db, team["id"]) == {"Lead": "Project lead", "W1": "QA tester"}
    assert (await _set(client, team, "w1", "Tester")).json()["job"] == "Tester"  # the label as a person types it
    assert (await _set(client, team, "W1", "Tester")).status_code == 200  # the same again: no new line
    assert (await _set(client, team, "W1", None)).json()["job"] is None
    assert (await _set(client, team, "Lead", "  ")).json()["job"] is None  # empty removes it too
    assert await _jobs(db, team["id"]) == {"Lead": None, "W1": None}
    assert await _lines(db, team["id"]) == [
        "W1 is now: QA tester", "Lead is now: Project lead", "W1 is now: Tester", "W1 has no job title now",
        "Lead has no job title now",
    ]
    feed = await _feed(client, team["id"])
    shown = [m for m in feed["messages"] if m["text"] == "W1 is now: QA tester"]
    assert [(m["from"], m["to"], m["system"]) for m in shown] == [("system", "#team", True)]


async def test_a_job_on_a_member_of_a_sub_leads_group(client, db, hub):
    team = await _team(client, db)
    pid, _, _ = await _propose(client, db, team, [{"task": "Lead the tests", "model": M, "role": "lead"}])
    await client.post(f"/teams/{team['id']}/proposals/{pid}/accept", headers=H)
    await _running(db, team["id"])
    l1 = await _member_head(db, team["id"], "L1")
    assert not (await _propose_as(client, l1, [{"task": "Test the sign-in", "model": M}])).get("isError")
    pid = (await db.execute(select(TeamProposal.id).where(TeamProposal.status == "pending"))).scalar_one()
    await client.post(f"/teams/{team['id']}/proposals/{pid}/accept", headers=H)
    r = await _set(client, team, "L1·W1", "QA tester")
    assert r.status_code == 200 and r.json()["label"] == "L1·W1", r.text
    assert (await _jobs(db, team["id"]))["L1·W1"] == "QA tester"
    assert "L1·W1 is now: QA tester" in await _lines(db, team["id"])


async def test_the_owners_job_follows_the_same_rules(client, db, hub):
    team = await _new(client, db, models=[SONNET], workers=1)
    await _running(db, team["id"])
    for job, says in (("x" * 41, "at most 40 characters"), ("QA\ntester", "one line"), (7, "a job is text"), (["QA"], "a job is text")):
        r = await _set(client, team, "W1", job)
        assert r.status_code == 422 and says in r.json()["detail"], (job, r.text)
    r = await client.patch(f"/teams/{team['id']}/members/W1", json={}, headers=H)
    assert r.status_code == 422  # nothing to set
    assert await _jobs(db, team["id"]) == {"Lead": None, "W1": None}
    assert await _lines(db, team["id"]) == []


async def test_only_the_signed_in_owner_names_a_member(client, db, hub):
    team = await _new(client, db, models=[SONNET], workers=1)
    await _running(db, team["id"])
    _, auth = await _token(db, "a@example.com")
    assert (await _set(client, team, "W1", "QA tester", headers=auth)).status_code == 401  # an agent holds this token
    assert (await _set(client, team, "W1", "QA tester", headers={"X-Dev-User": "b@example.com"})).status_code == 404
    assert (await _set(client, team, "W1", "QA tester", headers={})).status_code == 401
    r = await _set(client, team, "W9", "QA tester")
    assert r.status_code == 404 and "W9" in r.json()["detail"]
    assert (await client.patch(f"/teams/{uuid.uuid4()}/members/W1", json={"job": "QA tester"}, headers=H)).status_code == 404
    assert await _jobs(db, team["id"]) == {"Lead": None, "W1": None}
    assert await _lines(db, team["id"]) == []


async def test_a_stopped_team_takes_no_new_job(client, db, hub):
    team = await _new(client, db, models=[SONNET], workers=1)
    await _running(db, team["id"])
    assert (await _set(client, team, "W1", "QA tester")).status_code == 200
    assert (await client.post(f"/teams/{team['id']}/stop", headers=H)).status_code == 200
    r = await _set(client, team, "W1", "Tester")
    assert r.status_code == 409 and "stopped" in r.json()["detail"]
    assert (await _jobs(db, team["id"]))["W1"] == "QA tester"  # the job it had stays
    feed = await _feed(client, team["id"])
    assert next(m for m in feed["members"] if m["label"] == "W1")["job"] == "QA tester"


async def test_a_stopped_member_of_a_live_team_can_still_be_named(client, db, hub):
    team = await _new(client, db, models=[SONNET], workers=1)
    await _running(db, team["id"])
    await db.execute(update(Run).where(Run.team_id == uuid.UUID(team["id"]), Run.team_label == "W1").values(status="done"))
    await db.commit()
    assert (await _set(client, team, "W1", "QA tester")).status_code == 200
    notes = (await db.execute(select(RunEvent).where(RunEvent.kind == "user_message"))).scalars().all()
    assert notes == []  # a computer that has stopped reads no note


async def test_the_member_is_told_its_new_job_and_no_one_else_is(client, db, hub):
    team = await _new(client, db, models=[SONNET], workers=2)
    await _running(db, team["id"])
    _, auth = await _token(db, "a@example.com")
    heads = {m["label"]: {**auth, "X-ScrutifAI-Member": m["run_id"]} for m in team["members"]}
    assert (await _set(client, team, "W1", "QA tester")).status_code == 200
    got = text_of(await mcall(client, heads["W1"], "read_messages"))
    assert "QA tester" in got and "job" in got
    for label in ("Lead", "W2"):
        assert "QA tester" not in text_of(await mcall(client, heads[label], "read_messages")), label
    [note] = (await db.execute(select(RunEvent).where(RunEvent.kind == "user_message"))).scalars().all()
    assert note.payload["system"] is True and str(note.run_id) == team["members"][1]["run_id"]
    assert (await _set(client, team, "W1", None)).status_code == 200
    assert "no job title" in text_of(await mcall(client, heads["W1"], "read_messages"))


# -- every list of members carries the job (J4) -------------------------------------------------------


async def test_member_lists_carry_the_job(client, db, hub):
    team = await _new(client, db, models=[SONNET], workers=1)
    assert [m["job"] for m in team["members"]] == [None, None]  # POST /teams
    await _running(db, team["id"])
    await _set(client, team, "W1", "QA tester")
    feed = await _feed(client, team["id"])
    assert {m["label"]: m["job"] for m in feed["members"]} == {"Lead": None, "W1": "QA tester"}
    lead = await _member_head(db, team["id"], "Lead")
    status = json.loads(text_of(await mcall(client, lead, "team_status")))
    assert {m["label"]: m["job"] for m in status["members"]} == {"Lead": None, "W1": "QA tester"}
    in_channel = json.loads(text_of(await mcall(client, lead, "team_status", {"channel": "#team"})))
    assert {m["label"]: m["job"] for m in in_channel["members"]} == {"Lead": None, "W1": "QA tester"}
    assert any("W1 is now: QA tester" in line for line in in_channel["messages"])  # the agents can read the change
    run = (await db.execute(select(Run).where(Run.team_label == "W1").execution_options(populate_existing=True))).scalar_one()
    assert teams_mod.member_dict(run)["job"] == "QA tester"


# -- the agents know it (J5) --------------------------------------------------------------------------


async def test_the_propose_tool_explains_the_job(client, db, hub):
    team = await _team(client, db)
    lead = await _member_head(db, team["id"], "Lead")
    tools = (await client.post("/mcp", json=rpc("tools/list"), headers=lead)).json()["result"]["tools"]
    propose = next(t for t in tools if t["name"] == "propose_workers")
    job = propose["inputSchema"]["properties"]["workers"]["items"]["properties"]["job"]
    assert job["type"] == "string" and job["maxLength"] == 40
    assert "QA tester" in job["description"] and "Software engineer" in job["description"]
    assert "job" not in propose["inputSchema"]["properties"]["workers"]["items"]["required"]
    assert "job" in propose["description"]
    status = next(t for t in tools if t["name"] == "team_status")
    assert "job" in status["description"]
    assert mcp_mod.PROPOSE_TOOL["inputSchema"]["properties"]["workers"]["items"]["properties"]["job"]["maxLength"] == 40
    # No new tool: the team tools are the ones there were.
    assert [t["name"] for t in mcp_mod.TEAM_TOOLS] == [
        "team_post", "team_send", "team_pin", "team_unpin", "team_pins", "team_status", "worker_messages",
    ]
    assert {t["name"] for t in tools} >= {"propose_workers", "deliver"} and not {t["name"] for t in tools} & {"set_job", "team_job"}


async def test_instructions_ask_a_lead_for_jobs_and_tell_a_member_its_own(client, db, hub):
    team = await _team(client, db)
    lead = await _member_head(db, team["id"], "Lead")

    async def init(head):
        return (await client.post("/mcp", json=rpc("initialize", {}), headers=head)).json()["result"]["instructions"]

    text = await init(lead)
    assert "Give each worker a job" in text and "QA tester" in text
    assert "Your job" not in text  # it has none itself
    pid, _, _ = await _propose(client, db, team, [
        {"task": "Test it", "model": M, "job": "QA tester"}, {"task": "Anything else", "model": M},
        {"task": "Lead the docs", "model": M, "role": "lead", "job": "Documentation lead"},
    ])
    await client.post(f"/teams/{team['id']}/proposals/{pid}/accept", headers=H)
    w1 = await init(await _member_head(db, team["id"], "W1"))
    assert "You are W1 of a team" in w1 and "Your job in this team is QA tester." in w1
    w2 = await init(await _member_head(db, team["id"], "W2"))
    assert "You are W2 of a team" in w2 and "Your job" not in w2  # no job: the words are as they were
    l1 = await init(await _member_head(db, team["id"], "L1"))
    assert "Your job in this team is Documentation lead." in l1 and "Give each worker a job" in l1
    await _set(client, team, "Lead", "Project lead")
    assert "Your job in this team is Project lead." in await init(lead)


# -- the migration (J1) -------------------------------------------------------------------------------


def _migration():
    path = ROOT / "db" / "alembic" / "versions" / "0058_run_team_job.py"
    spec = importlib.util.spec_from_file_location("mig0058", path)
    mig = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(mig)
    return mig


def test_migration_0058_comes_after_0057():
    mig = _migration()
    assert (mig.revision, mig.down_revision) == ("0058_run_team_job", "0057_join_cpu_flag_and_local")


async def test_migration_0058_adds_the_column_and_its_downgrade_drops_it(db):
    from alembic.migration import MigrationContext
    from alembic.operations import Operations

    mig = _migration()

    def columns(conn) -> dict:
        return {c["name"]: c for c in sa.inspect(conn).get_columns("runs")}

    def down_then_up(conn) -> tuple[dict, dict]:
        with Operations.context(MigrationContext.configure(conn)):
            mig.downgrade()
            gone = columns(conn)
            mig.upgrade()
            return gone, columns(conn)

    await db.commit()
    async with db.bind.begin() as conn:
        gone, back = await conn.run_sync(down_then_up)
    assert "team_job" not in gone and "team_label" in gone
    assert back["team_job"]["nullable"] is True and isinstance(back["team_job"]["type"], sa.String)
    # The model and the migration agree: a row keeps its job.
    from api import auth

    user = await auth.user_for_email(db, "a@example.com")
    team = Team(id=uuid.uuid4(), user_id=user.id, name="Jobs")
    db.add(team)
    await db.flush()
    run = Run(id=uuid.uuid4(), user_id=user.id, config={"harness": "external"}, task_text="t", team_id=team.id,
              team_label="W1", team_role="worker", team_job="QA tester")
    db.add(run)
    await db.commit()
    assert (await db.get(Run, run.id, populate_existing=True)).team_job == "QA tester"
