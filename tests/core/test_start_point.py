"""The start point (core/extensions.py `StartPolicy`): in open mode a computer is limited by the machine's slots alone,
a team by `settings.team_max_seats`, and a policy's refusal reaches the caller."""

import pytest
from fastapi import HTTPException

from api import auth, teams
from api.routes import runs
from api.routes.runs import CreateRun
from core.extensions import ext
from core.settings import settings
from db.models import Team
from tests.api.test_mcp import hub  # noqa: F401  (fixture)
from tests.api.test_runs import add_host

CONFIG = {"harness": "external"}


class RefuseAll:
    async def check_computer(self, db, user, config, now):
        raise HTTPException(429, "too many computers today")

    async def check_team(self, db, user_id, now):
        raise HTTPException(429, "too many teams this hour")

    async def live_limit(self, db, user):
        return None


async def test_open_mode_starts_as_many_computers_as_the_machine_has_slots(db, hub, monkeypatch):
    monkeypatch.setattr(settings, "max_cpu_runs", 3)
    await add_host(db, total=3)
    user = await auth.user_for_email(db, "a@example.com")
    for _ in range(3):
        out = await runs.start_run(db, hub, user.id, CreateRun(task_text="t", config=CONFIG))
        await db.commit()
        assert out["status"] == "starting"
    fourth = await runs.start_run(db, hub, user.id, CreateRun(task_text="t", config=CONFIG))
    await db.commit()
    assert fourth["status"] == "queued"


async def test_open_mode_team_seats_are_the_machine_cap(db, monkeypatch):
    user = await auth.user_for_email(db, "a@example.com")
    team = Team(user_id=user.id, name="T", models=[])
    db.add(team)
    await db.commit()
    assert await teams.seats_max(db, team) == settings.team_max_seats


async def test_start_policy_refusal_reaches_the_caller(db, hub, monkeypatch):
    monkeypatch.setattr(ext, "starts", RefuseAll())
    user = await auth.user_for_email(db, "a@example.com")
    with pytest.raises(HTTPException) as e:
        await runs.start_run(db, hub, user.id, CreateRun(task_text="t", config=CONFIG))
    assert e.value.status_code == 429
