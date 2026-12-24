"""Runs `reap_once` every 30 s. In 1a it runs inside the API
process (lifespan task) because the hub lives there."""

import asyncio
import logging
from datetime import datetime, timezone

from worker.reaper import reap_once

log = logging.getLogger("worker.main")

INTERVAL_SECONDS = 30


async def reaper_loop(session_factory, hub, interval: float = INTERVAL_SECONDS) -> None:
    """Sweep forever with a fresh session per sweep. Survives exceptions, stops on cancellation."""
    while True:
        now = datetime.now(timezone.utc)
        try:
            async with session_factory() as db:
                done = await reap_once(db, hub, now)
            if done:
                log.info("reaped %d run(s): %s", len(done), done)
        except asyncio.CancelledError:
            raise
        except Exception:  # noqa: BLE001
            log.exception("reaper sweep failed")
        await asyncio.sleep(interval)

