"""Who is using a Claude Code computer's desktop right now: shared control (prototype, owner 2026-12-19).

On a run driven by the user's own Claude Code (harness `external`) the run page's live view takes mouse and keyboard
all the time, with no takeover, so the owner and Claude Code share the desktop. The live relay (api/routes/runs.py
`live_ws`) passes the browser's bytes on unchanged through `WatchedBrowser`, which reads the RFB (VNC) client messages
and notes when one is a key press or a mouse button or wheel event. Moving the mouse alone does not count: noVNC sends a
pointer event for every move over the picture. The MCP endpoint (api/routes/mcp.py) then tells Claude Code that the owner
is using the desktop.

The times are kept in this process only, which is the one API process that serves both the relay and /mcp.
"""

import struct
import time
import uuid

from api.rfb_view_only import (
    KEY_EVENT,
    POINTER_EVENT,
    SECURITY_NONE,
    SECURITY_VNC,
    ViewOnlyViolation,
    _length,
)

ACTIVE_SECONDS = 10.0

_last_input: dict[str, float] = {}


def _key(run_id) -> str:
    try:
        return str(uuid.UUID(str(run_id)))
    except ValueError:
        return str(run_id)


def note_input(run_id, now: float | None = None) -> None:
    _last_input[_key(run_id)] = time.monotonic() if now is None else now


def owner_active(run_id, within: float = ACTIVE_SECONDS, now: float | None = None) -> bool:
    """Someone sent a key press or a mouse click, drag or wheel to this run's desktop in the last `within` seconds."""
    at = _last_input.get(_key(run_id))
    if at is None:
        return False
    return (time.monotonic() if now is None else now) - at <= within




class InputWatcher:
    """Reads the browser's side of an RFB stream and says whether a chunk held user input. Passes nothing and blocks
    nothing: on anything it cannot follow, it stops watching (and reports no input from then on)."""

    def __init__(self):
        self._buf = bytearray()
        self._stage = "version"  # version, security, vnc_auth, init, messages, lost

    def feed(self, data: bytes) -> bool:
        if self._stage == "lost":
            return False
        self._buf += data
        seen = False
        try:
            while True:
                step = self._next()
                if step is None:
                    return seen
                seen = seen or step
        except (ViewOnlyViolation, IndexError, struct.error):
            self._stage = "lost"
            self._buf.clear()
            return seen

    def _take(self, n: int) -> bytes | None:
        if len(self._buf) < n:
            return None
        chunk = bytes(self._buf[:n])
        del self._buf[:n]
        return chunk

    def _next(self) -> bool | None:
        """Consume one handshake step or message: True when it was user input, False when not, None for more bytes."""
        if not self._buf:
            return None
        if self._stage == "version":
            if self._take(12) is None:
                return None
            self._stage = "security"
            return False
        if self._stage == "security":
            kind = self._take(1)[0]
            if kind == SECURITY_NONE:
                self._stage = "init"
            elif kind == SECURITY_VNC:
                self._stage = "vnc_auth"
            else:
                raise ViewOnlyViolation(f"security type {kind}")
            return False
        if self._stage == "vnc_auth":
            if self._take(16) is None:
                return None
            self._stage = "init"
            return False
        if self._stage == "init":
            self._take(1)
            self._stage = "messages"
            return False
        n = _length(self._buf)
        if n is None:
            return None
        msg = self._take(n)
        if msg is None:
            return None
        if msg[0] == KEY_EVENT:
            return True
        if msg[0] == POINTER_EVENT:
            return msg[1] != 0  # a button or the wheel; a bare move is not use
        return False


class WatchedBrowser:
    """The browser websocket as `HostTunnel.pipe` sees it: every frame goes on unchanged, and user input marks the run
    as being used by its owner."""

    def __init__(self, ws, run_id: str):
        self._ws = ws
        self._run_id = str(run_id)
        self._watcher = InputWatcher()

    async def send_bytes(self, data: bytes) -> None:
        await self._ws.send_bytes(data)

    async def receive(self) -> dict:
        m = await self._ws.receive()
        if m["type"] != "websocket.disconnect" and self._watcher.feed(m.get("bytes") or (m.get("text") or "").encode()):
            note_input(self._run_id)
        return m
