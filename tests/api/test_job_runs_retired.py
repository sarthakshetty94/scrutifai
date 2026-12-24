"""Job runs from the page are retired (D6): only computers for the user's own agent (harness `external`) start."""

import uuid
from datetime import datetime, timezone

import pytest
from fastapi import HTTPException

from api import auth
from api.routes import runs
from api.routes.runs import CreateRun
from core.hostproto import StartRun
from core.settings import settings
from db.models import Run
from tests.api.test_mcp import _token, call, text_of
from tests.api.test_runs import add_host, fresh, hub  # noqa: F401  (hub is a fixture)

DEV = {"X-Dev-User": "a@example.com"}
OLD_RUN_ID = uuid.UUID("00000000-0000-4000-8000-0000000000a1")


@pytest.fixture(autouse=True)
def _settings(monkeypatch, tmp_path):
    monkeypatch.setattr(settings, "dev_auth", True)
    monkeypatch.setattr(settings, "public_url", "http://cp.test:8000")
    monkeypatch.setattr(settings, "storage_dir", str(tmp_path / "storage"))


async def _old_job_run(db, user=None, status="running") -> uuid.UUID:
    """A run a job harness started before this edition: the row stays, nothing starts it any more."""
    if user is None:
        user = await auth.user_for_email(db, "a@example.com")
    db.add(
        Run(
            id=OLD_RUN_ID, user_id=user.id, status=status, task_text="old job",
            config={"harness": "opencode", "model": "claude-sonnet-5.5", "hardware": "cpu"},
            started_at=datetime.now(timezone.utc),
        )
    )
    await db.commit()
    return OLD_RUN_ID


async def test_post_runs_is_gone(client):
    r = await client.post("/runs", json={"task_text": "x"}, headers=DEV)
    assert r.status_code in (404, 405)


async def test_start_run_refuses_a_job_harness(db, hub):
    user = await auth.user_for_email(db, "a@example.com")
    with pytest.raises(HTTPException) as e:
        await runs.start_run(db, hub, user.id, CreateRun(task_text="t", config={"harness": "opencode"}))
    assert e.value.status_code == 422 and e.value.detail["field"] == "harness"


async def test_queued_job_run_from_before_is_failed_not_started(db, hub):
    await add_host(db, total=2)
    rid = await _old_job_run(db, status="queued")
    await runs.start_queued(db, hub)
    run = await fresh(db, Run, rid)
    assert (run.status, run.end_reason) == ("failed", "retired")
    assert not any(isinstance(m, StartRun) for _, m in hub.commands)


async def test_old_job_runs_are_not_computers(client, db, hub):
    user, headers = await _token(db)
    await _old_job_run(db, user=user, status="running")
    listed = text_of(await call(client, headers, "list_computers"))
    assert str(OLD_RUN_ID) not in listed
    got = (await client.get("/v1/computers", headers=headers)).json()["computers"]
    assert all(c["run_id"] != str(OLD_RUN_ID) for c in got)
