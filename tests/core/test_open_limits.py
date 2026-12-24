"""The open edition has no limits of its own (owner 2026-12-22): a computer lives until its owner stops it, it is not
stopped for being idle, as many run at once as the machine has slots, and a GPU computer needs only a free GPU slot.
The hosted service sets its own values (deploy/cloud/install.sh, checked by hosted/production.py)."""

import uuid
from datetime import datetime, timedelta, timezone

import pydantic
import pytest
from fastapi import HTTPException

from core import caps, registry
from core.compute.pool import pick_host
from core.settings import Settings, settings
from db.models import Host, Run
from worker.reaper import _decide, reap_once

NOW = datetime(2026, 12, 22, 12, 0, tzinfo=timezone.utc)
CPU = registry.get("hardware", "cpu")
GPU = registry.get("hardware", "gpu")
LIMITS = ("SCRUTIFAI_EXTERNAL_MAX_RUN_MINUTES", "SCRUTIFAI_EXTERNAL_IDLE_STOP", "SCRUTIFAI_MAX_CPU_RUNS")
GPU_LIMITS = ("SCRUTIFAI_MAX_GPU_RUNS", "SCRUTIFAI_TEAM_MAX_GPU", "SCRUTIFAI_EXTERNAL_GPU")


def test_core_defaults_have_no_lifetime_no_idle_stop_and_no_extra_cpu_cap(monkeypatch):
    for name in LIMITS:
        monkeypatch.delenv(name, raising=False)
    fresh = Settings(_env_file=None)
    assert fresh.external_max_run_minutes == 0  # 0: no lifetime limit
    assert fresh.external_idle_stop is False
    assert fresh.max_cpu_runs == 0  # 0: only the hosts' own slots


def test_a_lifetime_of_zero_is_allowed_and_a_negative_one_is_not():
    assert Settings(_env_file=None, external_max_run_minutes=0).external_max_run_minutes == 0
    with pytest.raises(pydantic.ValidationError):
        Settings(_env_file=None, external_max_run_minutes=-1)


def _run(started: timedelta, **kw) -> Run:
    values = dict(
        id=uuid.uuid4(), status="running", config={"harness": "external", "hardware": "cpu"}, task_text="t",
        started_at=NOW - started, status_changed_at=NOW - started, last_activity_at=NOW - started, agent_busy=False,
        stuck_strikes=0,
    )
    values.update(kw)
    return Run(**values)


def test_no_lifetime_limit_never_ends_a_computer_for_its_age(monkeypatch):
    monkeypatch.setattr(settings, "external_max_run_minutes", 0)
    monkeypatch.setattr(settings, "external_idle_stop", False)
    assert _decide(_run(timedelta(days=400)), None, NOW) is None
    assert _decide(_run(timedelta(days=400), status="user_control"), None, NOW) is None


def test_a_run_with_its_own_time_limit_still_ends_at_it(monkeypatch):
    monkeypatch.setattr(settings, "external_max_run_minutes", 0)
    monkeypatch.setattr(settings, "external_idle_stop", False)
    assert _decide(_run(timedelta(minutes=31), max_minutes=30), None, NOW) == "max_duration"
    assert _decide(_run(timedelta(minutes=29), max_minutes=30), None, NOW) is None


def test_a_set_lifetime_still_ends_a_computer(monkeypatch):
    monkeypatch.setattr(settings, "external_max_run_minutes", 240)
    assert _decide(_run(timedelta(minutes=241)), None, NOW) == "max_duration"


async def test_the_reaper_leaves_an_old_quiet_computer_on_with_the_open_defaults(db, monkeypatch):
    monkeypatch.setattr(settings, "external_max_run_minutes", 0)
    monkeypatch.setattr(settings, "external_idle_stop", False)
    host = Host(name="pc", token_hash="x", total_slots=2, online=True, last_seen=NOW)
    db.add(host)
    await db.flush()
    run = _run(timedelta(days=3), host_id=host.id)
    db.add(run)
    await db.commit()
    rid = run.id

    assert await reap_once(db, None, NOW) == []
    assert (await db.get(Run, rid, populate_existing=True)).status == "running"


async def _host_with_runs(db, slots: int, runs: int, gpu_slots: int = 0, hardware: str = "cpu") -> Host:
    host = Host(
        name=f"h-{uuid.uuid4().hex[:6]}", token_hash="x", total_slots=slots, gpu_slots=gpu_slots, online=True, last_seen=NOW
    )
    db.add(host)
    await db.flush()
    for _ in range(runs):
        db.add(Run(id=uuid.uuid4(), status="running", host_id=host.id, config={"harness": "external", "hardware": hardware}))
    await db.commit()
    return host


async def test_no_cpu_cap_fills_every_slot_of_the_machine(db, monkeypatch):
    monkeypatch.setattr(settings, "max_cpu_runs", 0)
    host = await _host_with_runs(db, slots=13, runs=12)  # a 13-seat team on a 13-slot machine
    assert (await pick_host(db, CPU)).id == host.id
    db.add(Run(id=uuid.uuid4(), status="running", host_id=host.id, config={"harness": "external", "hardware": "cpu"}))
    await db.commit()
    assert await pick_host(db, CPU) is None  # the machine's own slots are the limit


async def test_a_set_cpu_cap_still_holds_below_the_slots(db, monkeypatch):
    monkeypatch.setattr(settings, "max_cpu_runs", 9)
    await _host_with_runs(db, slots=13, runs=9)
    assert await pick_host(db, CPU) is None


# -- GPU computers ---------------------------------------------------------------------------------


def test_core_defaults_have_no_gpu_cap_and_allow_a_gpu_computer(monkeypatch):
    for name in GPU_LIMITS:
        monkeypatch.delenv(name, raising=False)
    fresh = Settings(_env_file=None)
    assert fresh.max_gpu_runs == 0  # 0: only the hosts' own GPU slots
    assert fresh.team_max_gpu == 0  # 0: a team may have as many as there are free GPU slots
    assert fresh.external_gpu is True  # a machine with no GPU slot refuses one by itself (core/compute/pool.py)


def test_a_gpu_computer_is_allowed_unless_it_is_switched_off(monkeypatch):
    monkeypatch.setattr(settings, "external_gpu", True)
    caps.check_hardware({"hardware": "gpu"})
    monkeypatch.setattr(settings, "external_gpu", False)
    with pytest.raises(HTTPException) as e:
        caps.check_hardware({"hardware": "gpu"})
    assert e.value.status_code == 422
    caps.check_hardware({"hardware": "cpu"})


async def test_no_gpu_cap_fills_every_gpu_slot_of_the_machine(db, monkeypatch):
    monkeypatch.setattr(settings, "max_gpu_runs", 0)
    host = await _host_with_runs(db, slots=8, runs=5, gpu_slots=6, hardware="gpu")  # more than the hosted cap of 4
    assert (await pick_host(db, GPU)).id == host.id
    db.add(Run(id=uuid.uuid4(), status="running", host_id=host.id, config={"harness": "external", "hardware": "gpu"}))
    await db.commit()
    assert await pick_host(db, GPU) is None  # the machine's own GPU slots are the limit
    assert (await pick_host(db, CPU)).id == host.id


async def test_a_set_gpu_cap_still_holds_below_the_gpu_slots(db, monkeypatch):
    monkeypatch.setattr(settings, "max_gpu_runs", 4)
    host = await _host_with_runs(db, slots=8, runs=3, gpu_slots=6, hardware="gpu")
    assert (await pick_host(db, GPU)).id == host.id
    db.add(Run(id=uuid.uuid4(), status="running", host_id=host.id, config={"harness": "external", "hardware": "gpu"}))
    await db.commit()
    assert await pick_host(db, GPU) is None


async def test_a_machine_with_no_gpu_has_no_host_for_a_gpu_computer(db, monkeypatch):
    monkeypatch.setattr(settings, "max_gpu_runs", 0)
    await _host_with_runs(db, slots=4, runs=0, gpu_slots=0)
    assert await pick_host(db, GPU) is None


# -- saved outputs and a team's calls --------------------------------------------------------------


def test_core_defaults_have_no_saved_output_cap_and_no_team_call_limit(monkeypatch):
    for name in ("SCRUTIFAI_MAX_OUTPUT_BYTES", "SCRUTIFAI_TEAM_CALLS_PER_MINUTE"):
        monkeypatch.delenv(name, raising=False)
    fresh = Settings(_env_file=None)
    assert fresh.max_output_bytes == 0  # 0: a computer's saved files have no size limit
    assert fresh.team_calls_per_minute == 0  # 0: the members of one team share no call limit
    with pytest.raises(pydantic.ValidationError):
        Settings(_env_file=None, max_output_bytes=-1)
    with pytest.raises(pydantic.ValidationError):
        Settings(_env_file=None, team_calls_per_minute=-1)


def test_no_team_call_limit_lets_every_call_through(monkeypatch):
    from api.routes import mcp

    monkeypatch.setattr(settings, "team_calls_per_minute", 0)
    mcp._calls.clear()
    assert all(mcp._team_rate_ok("token", 0.0) for _ in range(2000))
    assert not mcp._calls  # nothing is counted either
    mcp._calls.clear()


def test_a_set_team_call_limit_still_holds(monkeypatch):
    from api.routes import mcp

    monkeypatch.setattr(settings, "team_calls_per_minute", 480)
    mcp._calls.clear()
    assert all(mcp._team_rate_ok("token", 0.0) for _ in range(480))
    assert not mcp._team_rate_ok("token", 1.0)
    assert mcp._team_rate_ok("other token", 1.0)
    assert mcp._team_rate_ok("token", 61.0)  # a minute later
    mcp._calls.clear()
