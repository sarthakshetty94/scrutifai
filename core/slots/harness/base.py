from collections.abc import AsyncIterator, Awaitable, Callable
from dataclasses import dataclass, field
from typing import Literal, Protocol

from core.run_config import RunConfig

# `cut_off`: the agent's last reply hit the output limit and its turn ended (it comes right before that `idle`).
EventKind = Literal["text", "tool", "busy", "idle", "error", "cut_off"]


@dataclass(frozen=True)
class AgentEvent:
    kind: EventKind
    data: dict = field(default_factory=dict)


class Harness(Protocol):
    """One agent harness running inside a run container.

    The supervisor writes `config_files` into the container, runs `serve_command` in /home/agent,
    then calls `start`. `start` subscribes to the harness's events before returning, so nothing
    sent afterwards is missed. `events` ends after an `error` with reason `stream_closed`.
    `file_writer` is set by the supervisor and writes files (absolute path to bytes) into the run's container.
    """

    name: str
    version: str  # what a session snapshot records, so a resume can tell which harness saved its sessions
    file_writer: Callable[[dict[str, bytes]], Awaitable[None]] | None = None

    def config_files(self, cfg: RunConfig, gateway_url: str, token: str) -> dict[str, bytes]: ...

    def serve_command(self) -> list[str]: ...

    async def start(self, base_url: str, resume: dict[str, str] | None = None) -> bool:
        """`resume` holds saved session ids (as `session_ids` returns them). They are used when the harness still
        has every one of them, and the result is True. Otherwise new sessions are made and the result is False."""
        ...

    async def send(self, text: str) -> None: ...

    async def interrupt(self) -> None: ...

    def clear_retry(self) -> None:
        """Forget that a retry error was reported, so the next one is reported again."""
        ...

    def session_ids(self) -> dict[str, str]:
        """The harness's session ids once `start` has run: "executor", plus "orchestrator" with two models."""
        ...

    def events(self) -> AsyncIterator[AgentEvent]: ...
