"""Periodic sweep: reset jobs stuck in 'running' by a lost worker."""

import logging

from core.jobs import requeue_stale
from worker.jobs_registry import periodic

log = logging.getLogger("worker.stale_jobs")


@periodic(60)
async def sweep_stale_jobs(db, now) -> None:
    n = await requeue_stale(db, now)
    if n:
        log.info("requeued %d stale job(s)", n)
