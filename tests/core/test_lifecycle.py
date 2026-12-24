from datetime import datetime, timedelta, timezone

import pytest

from core.sessions.lifecycle import LIVE, IllegalTransition, Status, transition
from db.models import Run


def make_run(status: Status = Status.queued) -> Run:
    return Run(status=status.value)


def test_legal_path():
    run = make_run()
    old = datetime.now(timezone.utc) - timedelta(hours=1)
    run.status_changed_at = old
    for to in [
        Status.starting,
        Status.running,
        Status.user_control,
        Status.running,
        Status.finishing,
        Status.rating_pending,
        Status.done,
    ]:
        transition(run, to)
        assert run.status == to
    assert run.started_at is not None
    assert run.ended_at is not None
    assert run.status_changed_at > old


def test_illegal_done_to_running():
    run = make_run(Status.done)
    with pytest.raises(IllegalTransition):
        transition(run, Status.running)


@pytest.mark.parametrize("live", sorted(LIVE, key=lambda s: s.value))
def test_fail_from_any_live(live):
    run = make_run(live)
    transition(run, Status.failed, reason="boom")
    assert run.status == Status.failed
    assert run.ended_at is not None


def test_failed_records_reason():
    run = make_run(Status.running)
    transition(run, Status.failed, reason="start_failed")
    assert run.end_reason == "start_failed"


def test_rating_pending_to_done_keeps_end_values():
    run = make_run(Status.finishing)
    transition(run, Status.rating_pending, reason="idle")
    ended = run.ended_at
    assert ended is not None and run.end_reason == "idle"
    transition(run, Status.done)
    assert run.ended_at == ended and run.end_reason == "idle"


def test_finishing_cannot_skip_rating():
    with pytest.raises(IllegalTransition):
        transition(make_run(Status.finishing), Status.done)


def test_credit_hold_transitions():
    run = make_run(Status.running)
    transition(run, Status.credit_hold, reason="out_of_credit")
    transition(run, Status.running)
    transition(run, Status.credit_hold)
    transition(run, Status.saving)
    transition(run, Status.finishing, reason="out_of_credit")
    assert run.status == Status.finishing


def test_size_limit_saves_straight_from_work():
    for status in (Status.running, Status.user_control):
        run = make_run(status)
        transition(run, Status.saving, reason="size_limit")
        assert run.status == Status.saving


def test_saving_to_finishing_ends_compute_at_pause():
    run = make_run(Status.saving)
    paused = datetime.now(timezone.utc) - timedelta(minutes=3)
    run.compute_paused_at = paused
    transition(run, Status.finishing, reason="out_of_credit")
    assert run.compute_end_at == paused


def test_hold_states_are_live():
    assert Status.credit_hold in LIVE and Status.saving in LIVE


def test_credit_hold_cannot_skip_to_rating():
    with pytest.raises(IllegalTransition):
        transition(make_run(Status.credit_hold), Status.rating_pending)


def test_user_control_to_credit_hold():
    transition(make_run(Status.user_control), Status.credit_hold)
