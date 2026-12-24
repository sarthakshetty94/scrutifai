"""The team tables (db/models.py, migration 0047): a team groups ordinary runs by label and role, team messages have one
receipt per receiving run, and pins belong to the team."""

import uuid

from sqlalchemy import select

from api import auth
from db.models import Run, Team, TeamMessage, TeamPin, TeamReceipt


async def test_team_rows_round_trip(db):
    user = await auth.user_for_email(db, "a@example.com")
    team = Team(id=uuid.uuid4(), user_id=user.id, name="Grants")
    db.add(team)
    await db.flush()
    lead = Run(id=uuid.uuid4(), user_id=user.id, config={"harness": "external"}, task_text="t",
               team_id=team.id, team_label="Lead", team_role="lead")
    w1 = Run(id=uuid.uuid4(), user_id=user.id, config={"harness": "external"}, task_text="t",
             team_id=team.id, team_label="W1", team_role="worker")
    db.add_all([lead, w1])
    await db.flush()
    msg = TeamMessage(team_id=team.id, sender="Lead", to_label="W1", text="take AARP", files=[], mentions=[])
    db.add(msg)
    await db.flush()
    db.add(TeamReceipt(message_id=msg.id, run_id=w1.id))
    db.add(TeamPin(team_id=team.id, text="Plan: 1. AARP"))
    await db.commit()

    runs = (await db.execute(select(Run).where(Run.team_id == team.id).order_by(Run.team_label))).scalars().all()
    assert [(r.team_label, r.team_role) for r in runs] == [("Lead", "lead"), ("W1", "worker")]
    got = (await db.execute(select(TeamMessage).where(TeamMessage.team_id == team.id))).scalar_one()
    assert got.to_label == "W1" and got.created_at is not None
    receipt = (await db.execute(select(TeamReceipt).where(TeamReceipt.run_id == w1.id))).scalar_one()
    assert receipt.delivered_at is None and receipt.message_id == got.id
    pin = (await db.execute(select(TeamPin).where(TeamPin.team_id == team.id))).scalar_one()
    assert pin.removed_at is None and pin.text.startswith("Plan")


async def test_team_v2_columns_and_proposals_round_trip(db):
    """Migration 0048: a team's task and models, a member's model, task and agent state, and proposals."""
    import importlib.util
    from pathlib import Path

    from db.models import TeamProposal

    path = Path(__file__).resolve().parents[2] / "db" / "alembic" / "versions" / "0048_team_v2.py"
    spec = importlib.util.spec_from_file_location("mig0048", path)
    mig = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(mig)
    assert (mig.revision, mig.down_revision) == ("0048", "0047")

    user = await auth.user_for_email(db, "a@example.com")
    team = Team(id=uuid.uuid4(), user_id=user.id, name="Grants", task="Find grants",
                models=[{"id": "claude-sonnet-5-5", "name": "Sonnet 5.5", "harness": "claude"}])
    db.add(team)
    await db.flush()
    w1 = Run(id=uuid.uuid4(), user_id=user.id, config={"harness": "external"}, task_text="t", team_id=team.id,
             team_label="W1", team_role="worker", team_model="claude-sonnet-5-5", team_task="AARP",
             team_agent_state="failed", team_agent_detail="codex is not installed")
    db.add(w1)
    p = TeamProposal(id=uuid.uuid4(), team_id=team.id, workers=[{"label": "W1", "task": "AARP", "model": "claude-sonnet-5-5"}])
    db.add(p)
    db.add(TeamMessage(team_id=team.id, sender="system", to_label=None, text="W1's agent could not start", files=[], mentions=[]))
    await db.commit()
    got = await db.get(Team, team.id, populate_existing=True)
    assert got.task == "Find grants" and got.models[0]["id"] == "claude-sonnet-5-5"
    run = await db.get(Run, w1.id, populate_existing=True)
    assert (run.team_model, run.team_task, run.team_agent_state) == ("claude-sonnet-5-5", "AARP", "failed")
    prop = await db.get(TeamProposal, p.id, populate_existing=True)
    assert (prop.status, prop.note, prop.decided_at) == ("pending", "", None) and prop.created_at is not None
    bare = Team(id=uuid.uuid4(), user_id=user.id)
    db.add(bare)
    await db.commit()
    assert (await db.get(Team, bare.id, populate_existing=True)).models == []
