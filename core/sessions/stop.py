import logging
import uuid

from core.hostproto import StopRun

log = logging.getLogger("core.sessions.stop")


async def send_stop(hub, host_name: str | None, run_id: uuid.UUID, reason: str) -> None:
    """Best-effort StopRun. Failures are logged; a missed stop is resent by the host's next Hello."""
    if host_name is None:
        log.warning("run %s: no host to stop (%s)", run_id, reason)
        return
    try:
        reply = await hub.command(host_name, StopRun(req_id=uuid.uuid4().hex, run_id=str(run_id), reason=reason))
    except Exception as e:  # noqa: BLE001
        log.warning("run %s: StopRun(%s) failed: %s", run_id, reason, e)
        return
    if not reply.ok:
        log.warning("run %s: StopRun(%s) refused: %s", run_id, reason, reply.error)
