"""The model-free harness: a ScrutifAI desktop with no ScrutifAI model, driven only by the user's own Claude Code through
the MCP endpoint (api/routes/mcp.py, docs/claude-code-connector.md).

Nothing runs inside the container for it: no config files, `true` as the serve command, and `send` and `interrupt`
go nowhere. `events` stays open until the supervisor cancels it at the stop. The run never gets a gateway token
(api/routes/runs.py), and the reaper's model checks skip it (`is_external`), so ScrutifAI pays for no model call.
"""

import asyncio
from collections.abc import AsyncIterator

from core.registry import register
from core.run_config import RunConfig
from core.slots.harness.base import AgentEvent

NAME = "external"


def is_external(config: dict | None) -> bool:
    """A run config whose harness is this one."""
    return (config or {}).get("harness") == NAME


class ExternalHarness:
    name = NAME
    label = "Claude Code"
    description = "Your own Claude Code drives the desktop. ScrutifAI runs no model."
    features: set[str] = set()
    version = "external-1"
    model_free = True  # the supervisor's takeover does not wait for a first `busy`

    def __init__(self, cfg: RunConfig):
        self.cfg = cfg
        self.file_writer = None
        self.max_minutes: int | None = None
        self._closed = asyncio.Event()

    def config_files(self, cfg: RunConfig, gateway_url: str, token: str) -> dict[str, bytes]:
        return {}

    def serve_command(self) -> list[str]:
        return ["true"]

    async def start(self, base_url: str, resume: dict[str, str] | None = None) -> bool:
        return False

    async def send(self, text: str) -> None:
        return None

    async def interrupt(self) -> None:
        return None

    def clear_retry(self) -> None:
        return None

    def session_ids(self) -> dict[str, str]:
        return {}

    async def events(self) -> AsyncIterator[AgentEvent]:
        await self._closed.wait()  # never set: the supervisor cancels this at the stop
        return
        yield  # an async generator


register("harness", NAME)(ExternalHarness)
