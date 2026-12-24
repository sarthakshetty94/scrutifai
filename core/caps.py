"""What a machine allows a computer for a connected agent (the `external` harness), whoever the user is.

- `limits()`: the per-computer caps the host agent applies (core.hostproto.StartRun): CPUs, memory, processes.
- `check_hardware(config)`: a CPU computer only while `settings.external_gpu` is off (the hosted service). With it on
  (the default), a GPU computer needs a host with a free GPU slot, which core/compute/pool.py decides.
- `BUSY`: the answer when no host has a free slot and `settings.external_when_full` is `refuse`. /v1 maps it to 503.

Refusals go to the `scrutifai.caps` log as one `caps refused {json}` line: ids and reasons only.
"""

import json
import logging

from fastapi import HTTPException

from core.settings import settings

log = logging.getLogger("scrutifai.caps")

BUSY = "all computers are busy right now: try again in a few minutes"


def note_refused(**fields) -> None:
    """One line in the log. Never pass a token, a command, a file's content or a message."""
    log.info("caps refused %s", json.dumps(fields, default=str, sort_keys=True))


def limits() -> dict:
    """The per-computer caps the host agent applies (core.hostproto.StartRun)."""
    return {"cpus": settings.external_cpus, "memory": settings.external_memory, "pids_limit": settings.external_pids}


def check_hardware(config: dict, user_id=None) -> None:
    """HTTPException 422 for a GPU computer while `settings.external_gpu` is off."""
    if config.get("hardware", "cpu") != "cpu" and not settings.external_gpu:
        note_refused(user=user_id, reason="gpu")
        raise HTTPException(
            422,
            {"field": "computers", "code": "gpu",
             "message": "computers for your agent are CPU computers: leave hardware out or use cpu"},
        )
