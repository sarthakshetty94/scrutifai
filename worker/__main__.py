"""Separate worker process: `python -m worker`. Runs queued jobs and periodic functions."""

import asyncio
import importlib.util
import logging
import signal
from datetime import datetime, timezone

from core.extensions import load_addon
from core.jobs import Retry, claim, complete, fail
from db.session import SessionLocal
from core.settings import settings
from worker.jobs_registry import HANDLERS, PERIODIC, job_attempts

load_addon(settings.addon)

if importlib.util.find_spec("worker.jobs") is not None:
    import worker.jobs  # noqa: F401  (registers handlers; real import errors propagate)

log = logging.getLogger("worker")
SLEEP_S = 2


async def _run_job(db, job) -> None:
    """Run the handler for a claimed job, then complete, retry or fail it."""
    job_id, kind = job.id, job.kind
    fn = HANDLERS.get(kind)
    try:
        if fn is None:
            raise RuntimeError(f"no handler for kind {kind!r}")
        token = job_attempts.set(job.attempts)
        try:
            await fn(db, job.payload)
        finally:
            job_attempts.reset(token)
        await complete(db, job)
    except Retry:
        await db.rollback()
        await db.refresh(job)  # rollback expires the instance
        await fail(db, job, None)
    except Exception as e:  # noqa: BLE001
        await db.rollback()
        log.exception("job %s (%s) failed", job_id, kind)
        await db.refresh(job)
        await fail(db, job, repr(e))


async def run_one(session_factory=SessionLocal, *, kinds=None, exclude=None) -> bool:
    """Claim and run one job. Returns False when none was available."""
    async with session_factory() as db:
        job = await claim(db, datetime.now(timezone.utc), kinds=kinds, exclude=exclude or ())
        if job is None:
            return False
        await _run_job(db, job)
        return True


async def run_pending(session_factory=SessionLocal, *, kinds=None, exclude=None) -> int:
    """Run jobs until none are left. Returns how many ran."""
    n = 0
    while await run_one(session_factory, kinds=kinds, exclude=exclude):
        n += 1
    return n


async def run_periodic(last_run: dict, session_factory=SessionLocal) -> None:
    now = datetime.now(timezone.utc)
    for i, (every_s, fn) in enumerate(PERIODIC):
        prev = last_run.get(i)
        if prev is not None and (now - prev).total_seconds() < every_s:
            continue
        last_run[i] = now
        try:
            async with session_factory() as db:
                await fn(db, now)
        except Exception:  # noqa: BLE001
            log.exception("periodic %s failed", fn.__name__)


async def step(last_run: dict, session_factory=SessionLocal) -> bool:
    """Run one job, then the periodic pass. Returns whether a job ran."""
    ran = await run_one(session_factory)
    await run_periodic(last_run, session_factory)
    return ran


async def main() -> None:
    stop = asyncio.Event()
    loop = asyncio.get_running_loop()
    for sig in (signal.SIGINT, signal.SIGTERM):
        try:
            loop.add_signal_handler(sig, stop.set)
        except NotImplementedError:  # Windows
            signal.signal(sig, lambda *_: loop.call_soon_threadsafe(stop.set))

    last_run: dict = {}
    while not stop.is_set():
        ran = False
        try:
            ran = await step(last_run)
        except Exception:  # noqa: BLE001
            log.exception("worker loop error")
        if not ran:
            try:
                await asyncio.wait_for(stop.wait(), timeout=SLEEP_S)
            except asyncio.TimeoutError:
                pass


if __name__ == "__main__":
    logging.basicConfig(level=logging.INFO)
    asyncio.run(main())
