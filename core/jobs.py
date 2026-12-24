"""Postgres-backed job queue. Claimers use FOR UPDATE SKIP LOCKED so two workers never get the same job."""

from datetime import datetime, timedelta, timezone

from sqlalchemy import case, select, update
from sqlalchemy.ext.asyncio import AsyncSession

from db.models import Job

MAX_ATTEMPTS = 5
BACKOFF_BASE_S = 30
STALE_AFTER = timedelta(minutes=10)


class Retry(Exception):
    """Raised by a handler to request a retry without logging an error."""


async def enqueue(db: AsyncSession, kind: str, payload: dict, *, delay_s: float = 0) -> int:
    """Add to the caller's transaction. Does not commit."""
    run_after = datetime.now(timezone.utc) + timedelta(seconds=delay_s)
    job = Job(kind=kind, payload=payload, status="queued", attempts=0, run_after=run_after)
    db.add(job)
    await db.flush()
    return job.id


async def claim(
    db: AsyncSession,
    now: datetime,
    *,
    kinds: tuple[str, ...] | None = None,
    exclude: tuple[str, ...] = (),
    first: str | None = None,
) -> Job | None:
    """The oldest due job, or with `first` the oldest due job of that kind before any other."""
    q = select(Job).where(Job.status == "queued", Job.run_after <= now)
    if kinds is not None:
        q = q.where(Job.kind.in_(kinds))
    if exclude:
        q = q.where(Job.kind.not_in(exclude))
    order = (case((Job.kind == first, 0), else_=1), Job.id) if first is not None else (Job.id,)
    job = (await db.execute(q.order_by(*order).with_for_update(skip_locked=True).limit(1))).scalar_one_or_none()
    if job is None:
        await db.rollback()
        return None
    job.status = "running"
    job.attempts += 1
    job.updated_at = now
    await db.commit()
    return job


async def complete(db: AsyncSession, job: Job) -> None:
    job.status = "done"
    job.updated_at = datetime.now(timezone.utc)
    await db.commit()


async def fail(db: AsyncSession, job: Job, error: str | None) -> None:
    """Schedule a retry or mark dead. error=None (Retry) leaves last_error untouched."""
    now = datetime.now(timezone.utc)
    if error is not None:
        job.last_error = error
    job.updated_at = now
    if job.attempts >= MAX_ATTEMPTS:
        job.status = "dead"
    else:
        job.status = "queued"
        job.run_after = now + timedelta(seconds=BACKOFF_BASE_S * 2 ** (job.attempts - 1))
    await db.commit()


async def requeue_stale(db: AsyncSession, now: datetime) -> int:
    """Jobs stuck in 'running' too long (10 minutes): dead if out of attempts, else back to 'queued'. Returns the
    number requeued."""
    stale = (Job.status == "running", Job.updated_at < now - STALE_AFTER)
    await db.execute(
        update(Job)
        .where(*stale, Job.attempts >= MAX_ATTEMPTS)
        .values(status="dead", last_error="worker lost while running this job", updated_at=now)
    )
    res = await db.execute(update(Job).where(*stale).values(status="queued", updated_at=now))
    await db.commit()
    return res.rowcount
