"""Registry of job handlers and periodic functions for `python -m worker`."""

from collections.abc import Awaitable, Callable
from contextvars import ContextVar

HANDLERS: dict[str, Callable[..., Awaitable[None]]] = {}
PERIODIC: list[tuple[int, Callable[..., Awaitable[None]]]] = []
# The running job's attempt number (1 for the first), set by the worker around each handler call. A handler that
# must not repeat a paid call reads it; handlers keep their (db, payload) signature.
job_attempts: ContextVar[int] = ContextVar("job_attempts", default=1)


def handler(kind: str):
    """Register `async fn(db, payload: dict) -> None` for a job kind."""

    def deco(fn):
        HANDLERS[kind] = fn
        return fn

    return deco


def periodic(every_s: int):
    """Register `async fn(db, now) -> None` to run every `every_s` seconds."""

    def deco(fn):
        PERIODIC.append((every_s, fn))
        return fn

    return deco
