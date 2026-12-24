import asyncio
from datetime import datetime, timedelta, timezone

from sqlalchemy import text
from sqlalchemy.ext.asyncio import async_sessionmaker, create_async_engine

from core.jobs import claim, complete, enqueue, fail, requeue_stale
from core.settings import settings
from db.models import Job


def _now():
    return datetime.now(timezone.utc)


async def test_enqueue_claim_complete(db):
    jid = await enqueue(db, "demo", {"a": 1})
    await db.commit()
    job = await claim(db, _now())
    assert job.id == jid and job.status == "running" and job.attempts == 1
    assert job.payload == {"a": 1}
    assert await claim(db, _now()) is None
    await complete(db, job)
    assert (await db.get(Job, jid)).status == "done"


async def test_claim_skips_future_run_after(db):
    await enqueue(db, "demo", {}, delay_s=3600)
    await db.commit()
    assert await claim(db, _now()) is None
    assert await claim(db, _now() + timedelta(hours=2)) is not None


async def test_fail_backoff_then_dead_after_5(db):
    await enqueue(db, "demo", {})
    await db.commit()
    for attempt in range(1, 6):
        job = await claim(db, _now() + timedelta(days=1))
        assert job.attempts == attempt
        before = _now()
        await fail(db, job, "boom")
        if attempt < 5:
            assert job.status == "queued"
            expected = before + timedelta(seconds=30 * 2 ** (attempt - 1))
            assert abs((job.run_after - expected).total_seconds()) < 5
    assert job.status == "dead" and job.last_error == "boom"
    assert await claim(db, _now() + timedelta(days=30)) is None


async def test_two_claimers_never_get_same_job(db):
    for _ in range(6):
        await enqueue(db, "demo", {})
    await db.commit()
    engine = create_async_engine(settings.test_database_url)
    maker = async_sessionmaker(engine, expire_on_commit=False)

    async def claimer():
        got = []
        async with maker() as s:
            while (j := await claim(s, _now())) is not None:
                got.append(j.id)
                await asyncio.sleep(0)
        return got

    a, b = await asyncio.gather(claimer(), claimer())
    await engine.dispose()
    assert len(a) + len(b) == 6
    assert not set(a) & set(b)


async def test_stale_running_requeued(db):
    old = await enqueue(db, "demo", {})
    fresh = await enqueue(db, "demo", {})
    await db.commit()
    await claim(db, _now())
    await claim(db, _now())
    await db.execute(text("UPDATE jobs SET updated_at = now() - interval '11 minutes' WHERE id = :i"), {"i": old})
    await db.commit()
    assert await requeue_stale(db, _now()) == 1
    db.expire_all()
    assert (await db.get(Job, old)).status == "queued"
    assert (await db.get(Job, fresh)).status == "running"


async def _run_one_with(db, kind, fn):
    from sqlalchemy.ext.asyncio import async_sessionmaker

    from core.jobs import enqueue
    from worker.__main__ import run_one
    from worker.jobs_registry import HANDLERS

    jid = await enqueue(db, kind, {})
    await db.commit()
    HANDLERS[kind] = fn
    try:
        maker = async_sessionmaker(db.bind, expire_on_commit=False)
        assert await run_one(maker) is True
    finally:
        HANDLERS.pop(kind, None)
    db.expire_all()
    return await db.get(Job, jid)


async def test_run_one_handler_exception_requeues_with_error(db):
    async def boom(_db, _payload):
        raise ValueError("bad")

    job = await _run_one_with(db, "boom", boom)
    assert job.status == "queued" and job.attempts == 1
    assert "bad" in job.last_error
    assert job.run_after > _now() + timedelta(seconds=20)


async def test_run_one_retry_requeues_without_error(db):
    from core.jobs import Retry

    async def again(_db, _payload):
        raise Retry()

    job = await _run_one_with(db, "again", again)
    assert job.status == "queued" and job.attempts == 1
    assert job.last_error is None
    assert job.run_after > _now() + timedelta(seconds=20)


async def test_handler_failing_during_flush_requeues_job(db):
    async def null_insert(session, _payload):
        session.add(Job(kind=None, payload={}, status="queued", attempts=0, run_after=_now()))
        await session.flush()  # NOT NULL violation

    from core.jobs import enqueue

    jid = await enqueue(db, "nullflush", {})
    await db.commit()
    from sqlalchemy.ext.asyncio import async_sessionmaker

    from worker.__main__ import run_one
    from worker.jobs_registry import HANDLERS

    HANDLERS["nullflush"] = null_insert
    try:
        maker = async_sessionmaker(db.bind, expire_on_commit=False)
        assert await run_one(maker) is True
    finally:
        HANDLERS.pop("nullflush", None)
    db.expire_all()
    job = await db.get(Job, jid)
    assert job.status == "queued" and job.last_error


async def _run_sweep_only(db, monkeypatch):
    import worker.__main__ as w
    from sqlalchemy.ext.asyncio import async_sessionmaker
    from worker.jobs.stale_jobs import sweep_stale_jobs

    monkeypatch.setattr(w, "PERIODIC", [(60, sweep_stale_jobs)])
    await w.run_periodic({}, async_sessionmaker(db.bind, expire_on_commit=False))
    db.expire_all()


async def _stuck_job(db, attempts):
    jid = await enqueue(db, "demo", {})
    await db.commit()
    await db.execute(
        text("UPDATE jobs SET status = 'running', attempts = :a, updated_at = now() - interval '11 minutes' WHERE id = :i"),
        {"a": attempts, "i": jid},
    )
    await db.commit()
    return jid


async def test_stuck_job_requeued_by_periodic_pass(db, monkeypatch):
    jid = await _stuck_job(db, 1)
    await _run_sweep_only(db, monkeypatch)
    assert (await db.get(Job, jid)).status == "queued"


async def test_stuck_job_at_attempt_limit_goes_dead(db, monkeypatch):
    from core.jobs import MAX_ATTEMPTS

    jid = await _stuck_job(db, MAX_ATTEMPTS)
    await _run_sweep_only(db, monkeypatch)
    job = await db.get(Job, jid)
    assert job.status == "dead" and "worker lost" in job.last_error


async def test_step_runs_periodic_with_queue_never_empty(db, monkeypatch):
    import worker.__main__ as w
    from sqlalchemy.ext.asyncio import async_sessionmaker

    from core.jobs import enqueue
    from worker.jobs_registry import HANDLERS

    async def again(session, _payload):
        await enqueue(session, "endless", {})

    ticks = []

    async def tick(_db, _now):
        ticks.append(1)

    await enqueue(db, "endless", {})
    await db.commit()
    monkeypatch.setattr(w, "PERIODIC", [(0, tick)])
    HANDLERS["endless"] = again
    try:
        maker = async_sessionmaker(db.bind, expire_on_commit=False)
        last_run: dict = {}
        for _ in range(3):
            assert await w.step(last_run, maker) is True
    finally:
        HANDLERS.pop("endless", None)
    assert len(ticks) == 3
