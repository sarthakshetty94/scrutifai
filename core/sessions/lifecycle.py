from datetime import datetime, timezone
from enum import Enum

from db.models import Run


class Status(str, Enum):
    queued = "queued"
    starting = "starting"
    running = "running"
    user_control = "user_control"
    credit_hold = "credit_hold"
    saving = "saving"
    finishing = "finishing"
    rating_pending = "rating_pending"
    done = "done"
    failed = "failed"


LIVE = {Status.queued, Status.starting, Status.running, Status.user_control, Status.credit_hold, Status.finishing, Status.saving}

TRANSITIONS: dict[Status, set[Status]] = {
    Status.queued: {Status.starting},
    Status.starting: {Status.running},
    # saving: the job reached its size limit, so the agent gets its save turn at once (core/wallet/credit_hold.py)
    Status.running: {Status.user_control, Status.credit_hold, Status.saving, Status.finishing},
    Status.user_control: {Status.running, Status.credit_hold, Status.saving, Status.finishing},
    Status.credit_hold: {Status.running, Status.saving, Status.finishing},  # finishing: the user stops it
    Status.saving: {Status.finishing},
    Status.finishing: {Status.rating_pending},
    Status.rating_pending: {Status.done},
    Status.done: set(),
    Status.failed: set(),
}
for _live in LIVE:
    TRANSITIONS[_live] = TRANSITIONS[_live] | {Status.failed}


class IllegalTransition(Exception):
    pass


def transition(run: Run, to: Status, *, reason: str | None = None) -> None:
    current = Status(run.status)
    if to not in TRANSITIONS[current]:
        raise IllegalTransition(f"{current.value} -> {to.value}")
    now = datetime.now(timezone.utc)
    if current in (Status.running, Status.user_control, Status.credit_hold, Status.saving) and to in (Status.finishing, Status.failed):
        if run.compute_end_at is None:
            # Compute is billed up to here; finishing time is not charged, and neither is a model pause.
            run.compute_end_at = run.compute_paused_at or now
    run.status = to.value
    run.status_changed_at = now
    if to == Status.running and run.started_at is None:
        run.started_at = now
    if to in (Status.rating_pending, Status.done, Status.failed) and run.ended_at is None:
        # First entry into an end state. rating_pending -> done keeps these values.
        run.ended_at = now
        run.end_reason = reason
