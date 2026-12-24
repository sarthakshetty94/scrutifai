"""How a computer was started: the route a request came by, held for the length of one start."""

import contextlib
import contextvars

# `team`: POST /teams with a web sign-in (the prototype's team launcher).
WEB, MCP, CLI, API, TEAM = "web", "mcp", "cli", "api", "team"

# The web app's pages an MCP client or the CLI opens to sign in (api/oauth.py).
MCP_PAGE = "/authorize"
CLI_PAGE = "/device"

_route: contextvars.ContextVar[str | None] = contextvars.ContextVar("start_route", default=None)


@contextlib.contextmanager
def route(name: str):
    """Computers started inside this block came by `name`. An outer block wins: /v1 calls the MCP and team code."""
    if _route.get() is not None:
        yield
        return
    token = _route.set(name)
    try:
        yield
    finally:
        _route.reset(token)


def current() -> str:
    return _route.get() or WEB
