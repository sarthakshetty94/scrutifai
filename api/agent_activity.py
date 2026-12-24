"""Whether a Claude Code computer's agent is busy, thinking, waiting or quiet, for the dots on the team page
(prototype, docs/superpowers/specs/2026-12-19-agent-team-design.md).

`waiting` while a wait_for_message call is open, else `busy` when the agent made a tool call in the last BUSY_SECONDS,
else `thinking` when the launcher saw the agent's log move in the last THINKING_SECONDS (it thinks between tool calls:
`POST /teams/{id}/agents` with `activity: "thinking"`), else `quiet`. The MCP endpoint (api/routes/mcp.py) notes the
calls. Kept in this process only, like api/desktop_activity.py: the one API process serves /mcp and the team page.
"""

import time
import uuid

BUSY_SECONDS = 60.0
THINKING_SECONDS = 60.0

_last_call: dict[str, float] = {}
_last_thinking: dict[str, float] = {}
_waits: dict[str, int] = {}


def _key(run_id) -> str:
    try:
        return str(uuid.UUID(str(run_id)))
    except ValueError:
        return str(run_id)


def note_call(run_id, now: float | None = None) -> None:
    _last_call[_key(run_id)] = time.monotonic() if now is None else now


def note_thinking(run_id, now: float | None = None) -> None:
    """The launcher saw the agent's log move (any event, thinking included)."""
    _last_thinking[_key(run_id)] = time.monotonic() if now is None else now


def begin_wait(run_id) -> None:
    k = _key(run_id)
    _waits[k] = _waits.get(k, 0) + 1


def end_wait(run_id) -> None:
    k = _key(run_id)
    left = _waits.get(k, 0) - 1
    if left > 0:
        _waits[k] = left
    else:
        _waits.pop(k, None)


def state(run_id, now: float | None = None) -> str:
    k = _key(run_id)
    if _waits.get(k, 0) > 0:
        return "waiting"
    t = time.monotonic() if now is None else now
    at = _last_call.get(k)
    if at is not None and t - at <= BUSY_SECONDS:
        return "busy"
    seen = _last_thinking.get(k)
    if seen is not None and t - seen <= THINKING_SECONDS:
        return "thinking"
    return "quiet"
