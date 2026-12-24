"""`external_idle_stop` (worker/reaper.py `_decide`): on (the hosted service), a quiet Claude Code computer is stopped as
idle like any run. Off (the default, the open edition), it stays on until the owner stops it or it reaches
external_max_run_minutes, when one is set. Other runs still stop when idle. No database: `_decide` reads the run row only."""

import uuid
from datetime import datetime, timedelta, timezone

from core.settings import settings
from db.models import Run
from worker.reaper import _decide

NOW = datetime(2026, 12, 18, 12, 0, tzinfo=timezone.utc)


def _run(harness: str, quiet_minutes: int, started_minutes: int = 30) -> Run:
    return Run(
        id=uuid.uuid4(), status="running", config={"harness": harness, "hardware": "cpu"}, task_text="t",
        started_at=NOW - timedelta(minutes=started_minutes), status_changed_at=NOW - timedelta(minutes=started_minutes),
        last_activity_at=NOW - timedelta(minutes=quiet_minutes), agent_busy=False, stuck_strikes=0,
    )


def test_idle_stop_on_stops_a_quiet_claude_code_computer(monkeypatch):
    monkeypatch.setattr(settings, "external_idle_stop", True)
    assert _decide(_run("external", settings.idle_minutes + 1), None, NOW) == "idle"


def test_idle_stop_off_keeps_claude_code_on(monkeypatch):
    monkeypatch.setattr(settings, "external_idle_stop", False)
    assert _decide(_run("external", settings.idle_minutes + 60), None, NOW) is None
    assert _decide(_run("opencode", settings.idle_minutes + 1), None, NOW) == "idle"


def test_idle_stop_off_still_ends_at_max_duration(monkeypatch):
    monkeypatch.setattr(settings, "external_idle_stop", False)
    monkeypatch.setattr(settings, "external_max_run_minutes", 240)
    old = _run("external", 0, started_minutes=settings.external_max_run_minutes + 1)
    assert _decide(old, None, NOW) == "max_duration"
