"""A view-only filter for the browser's side of a live desktop (RFB, the VNC protocol).

An admin watching another user's run gets the picture but must never move the mouse, type, paste or resize that
desktop. The relay feeds every browser frame through `ViewOnlyFilter.feed`, which returns only the bytes the
desktop may see: the handshake, picture format and update requests. Key, pointer and clipboard messages are
dropped, as are resize and power (XVP) requests. ClientInit always asks for a shared session, so the admin can
never disconnect the user's own viewer. Anything it cannot parse (RFB 3.3, an unknown security type or message)
raises `ViewOnlyViolation` and the relay ends the connection: it fails closed.

Message layouts are from RFC 6143 and the community extensions noVNC sends.
"""

import struct


class ViewOnlyViolation(Exception):
    pass


SET_PIXEL_FORMAT = 0
SET_ENCODINGS = 2
UPDATE_REQUEST = 3
KEY_EVENT = 4
POINTER_EVENT = 5
CLIENT_CUT_TEXT = 6
ENABLE_CONTINUOUS_UPDATES = 150
XVP = 250
SET_DESKTOP_SIZE = 251
CLIENT_FENCE = 248
QEMU = 255

# Messages the desktop may see.
ALLOWED = {SET_PIXEL_FORMAT, SET_ENCODINGS, UPDATE_REQUEST, ENABLE_CONTINUOUS_UPDATES, CLIENT_FENCE}
SECURITY_NONE = 1
SECURITY_VNC = 2


def _length(buf: bytearray) -> int | None:
    """The full length of the message at the start of `buf`, or None until enough of it has arrived."""
    kind = buf[0]
    if kind == SET_PIXEL_FORMAT:
        return 20
    if kind == SET_ENCODINGS:
        return None if len(buf) < 4 else 4 + 4 * struct.unpack_from(">H", buf, 2)[0]
    if kind in (UPDATE_REQUEST, ENABLE_CONTINUOUS_UPDATES):
        return 10
    if kind == KEY_EVENT:
        return 8
    if kind == POINTER_EVENT:
        return 6
    if kind == CLIENT_CUT_TEXT:
        if len(buf) < 8:
            return None
        n = struct.unpack_from(">i", buf, 4)[0]  # negative: extended clipboard, its size is -n
        return 8 + abs(n)
    if kind == XVP:
        return 4
    if kind == SET_DESKTOP_SIZE:
        return None if len(buf) < 8 else 8 + 16 * buf[6]
    if kind == CLIENT_FENCE:
        return None if len(buf) < 9 else 9 + buf[8]
    raise ViewOnlyViolation(f"unknown RFB client message {kind}")


class ViewOnlyFilter:
    def __init__(self):
        self._buf = bytearray()
        self._stage = "version"  # version, security, vnc_auth, init, messages

    def feed(self, data: bytes) -> bytes:
        """Take the next bytes from the browser, return what may go on to the desktop."""
        self._buf += data
        out = bytearray()
        while True:
            chunk = self._next()
            if chunk is None:
                return bytes(out)
            out += chunk

    def _take(self, n: int) -> bytes | None:
        if len(self._buf) < n:
            return None
        chunk = bytes(self._buf[:n])
        del self._buf[:n]
        return chunk

    def _next(self) -> bytes | None:
        """One handshake step or message from the buffer: its bytes to send (b"" when dropped), or None when
        more input is needed."""
        if not self._buf:
            return None
        if self._stage == "version":
            chunk = self._take(12)
            if chunk is None:
                return None
            if chunk not in (b"RFB 003.007\n", b"RFB 003.008\n"):
                raise ViewOnlyViolation(f"unsupported RFB version {chunk!r}")
            self._stage = "security"
            return chunk
        if self._stage == "security":
            chunk = self._take(1)
            if chunk[0] == SECURITY_NONE:
                self._stage = "init"
            elif chunk[0] == SECURITY_VNC:
                self._stage = "vnc_auth"
            else:
                raise ViewOnlyViolation(f"unsupported RFB security type {chunk[0]}")
            return chunk
        if self._stage == "vnc_auth":
            chunk = self._take(16)
            if chunk is None:
                return None
            self._stage = "init"
            return chunk
        if self._stage == "init":
            self._take(1)
            self._stage = "messages"
            return b"\x01"  # shared: never disconnect the user's own viewer
        n = _length(self._buf)
        if n is None:
            return None
        chunk = self._take(n)
        if chunk is None:
            return None
        return chunk if chunk[0] in ALLOWED else b""


class ViewOnlyBrowser:
    """The browser websocket as `HostTunnel.pipe` sees it, with everything it sends passed through the filter.
    A frame the filter refuses ends the relay like a disconnect."""

    def __init__(self, ws):
        self._ws = ws
        self._filter = ViewOnlyFilter()

    async def send_bytes(self, data: bytes) -> None:
        await self._ws.send_bytes(data)

    async def receive(self) -> dict:
        while True:
            m = await self._ws.receive()
            if m["type"] == "websocket.disconnect":
                return m
            try:
                out = self._filter.feed(m.get("bytes") or (m.get("text") or "").encode())
            except ViewOnlyViolation:
                return {"type": "websocket.disconnect", "code": 1008}
            if out:
                return {"type": "websocket.receive", "bytes": out}
