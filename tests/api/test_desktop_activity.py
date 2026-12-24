"""Shared control of a Claude Code computer (api/desktop_activity.py, api/routes/mcp.py): the live relay notes the
owner's key presses and mouse clicks, and Claude Code's next tool results say the owner is using the desktop."""

import struct

import pytest

from api import desktop_activity as da
from api.routes import mcp as mcp_mod
from tests.api.test_mcp import _run, _settings, _token, call, hub, rpc, text_of  # noqa: F401  (fixtures)

HANDSHAKE = b"RFB 003.008\n" + bytes([1]) + b"\x01"  # version, security None, shared ClientInit


def key(down=1, sym=0x61) -> bytes:
    return struct.pack(">BBxxI", da.KEY_EVENT, down, sym)


def pointer(mask: int, x=10, y=20) -> bytes:
    return struct.pack(">BBHH", da.POINTER_EVENT, mask, x, y)


UPDATE = struct.pack(">BBHHHH", 3, 1, 0, 0, 1280, 800)
ENCODINGS = struct.pack(">BxH", 2, 2) + struct.pack(">ii", 0, -223)


@pytest.fixture(autouse=True)
def _clean():
    da._last_input.clear()
    yield
    da._last_input.clear()


# -- reading the browser's RFB stream ------------------------------------------------------------


def test_handshake_and_picture_requests_are_not_input():
    w = da.InputWatcher()
    assert w.feed(HANDSHAKE + ENCODINGS + UPDATE) is False
    assert w.feed(pointer(0)) is False  # moving the mouse over the picture


def test_keys_clicks_and_wheel_are_input():
    w = da.InputWatcher()
    w.feed(HANDSHAKE)
    assert w.feed(key()) is True
    assert w.feed(UPDATE + pointer(1)) is True  # left button
    assert w.feed(pointer(8)) is True  # wheel
    assert w.feed(pointer(0)) is False


def test_messages_split_across_frames():
    w = da.InputWatcher()
    stream = HANDSHAKE + UPDATE + key()
    seen = [w.feed(stream[i : i + 3]) for i in range(0, len(stream), 3)]
    assert seen.count(True) == 1 and seen[-1] is True


def test_vnc_auth_handshake():
    w = da.InputWatcher()
    assert w.feed(b"RFB 003.008\n" + bytes([2]) + b"x" * 16 + b"\x01" + key()) is True


def test_unknown_stream_stops_watching_and_never_raises():
    w = da.InputWatcher()
    w.feed(HANDSHAKE)
    assert w.feed(bytes([99, 0, 0])) is False
    assert w.feed(key()) is False


def test_owner_active_window():
    run_id = "6f1c7d1e-2a7b-4c49-9a43-6b1d8a1f0e11"
    assert not da.owner_active(run_id)
    da.note_input(run_id, now=100.0)
    assert da.owner_active(run_id.upper(), now=105.0)  # the same run however its id is written
    assert da.owner_active(run_id, now=100.0 + da.ACTIVE_SECONDS)
    assert not da.owner_active(run_id, now=100.0 + da.ACTIVE_SECONDS + 0.1)


class FakeWs:
    def __init__(self, frames):
        self.frames = list(frames)
        self.sent = []

    async def receive(self):
        if not self.frames:
            return {"type": "websocket.disconnect"}
        return {"type": "websocket.receive", "bytes": self.frames.pop(0)}

    async def send_bytes(self, data):
        self.sent.append(data)


async def test_watched_browser_passes_bytes_unchanged_and_notes_input():
    run_id = "0b9e0d55-55b4-4d0e-9b8b-3d1cc1b10c3a"
    ws = FakeWs([HANDSHAKE, UPDATE + pointer(0), key()])
    b = da.WatchedBrowser(ws, run_id)
    got = [await b.receive() for _ in range(3)]
    assert [m["bytes"] for m in got] == [HANDSHAKE, UPDATE + pointer(0), key()]
    assert da.owner_active(run_id)
    assert (await b.receive())["type"] == "websocket.disconnect"
    await b.send_bytes(b"picture")
    assert ws.sent == [b"picture"]


async def test_no_input_no_note():
    run_id = "8d0e3a40-3a77-4b44-8f0a-2c1f8c7b6c55"
    b = da.WatchedBrowser(FakeWs([HANDSHAKE, UPDATE, pointer(0)]), run_id)
    for _ in range(3):
        await b.receive()
    assert not da.owner_active(run_id)


# -- what Claude Code hears ----------------------------------------------------------------------


async def test_tool_results_say_the_owner_is_using_the_desktop(client, db, hub):
    user, headers = await _token(db)
    run = await _run(db, user)
    res = await call(client, headers, "run_command", {"run_id": str(run.id), "command": "ls"})
    assert mcp_mod.OWNER_ACTIVE not in text_of(res)
    da.note_input(str(run.id))
    res = await call(client, headers, "run_command", {"run_id": str(run.id), "command": "ls"})
    assert res["content"][0]["text"] == mcp_mod.OWNER_ACTIVE
    assert "exit code 0" in res["content"][1]["text"]


async def test_owner_messages_stay_first(client, db, hub):
    user, headers = await _token(db)
    run = await _run(db, user)
    await client.post(f"/runs/{run.id}/messages", json={"text": "I am fixing the header"}, headers={"X-Dev-User": "a@example.com"})
    da.note_input(str(run.id))
    image = {"type": "image", "data": "QQ==", "mimeType": "image/jpeg"}
    hub.data = {"result": {"content": [image]}}
    res = await call(client, headers, "screenshot", {"run_id": str(run.id)})
    assert res["content"][0]["text"].startswith(mcp_mod.OWNER_HEAD)
    assert res["content"][1]["text"] == mcp_mod.OWNER_ACTIVE
    assert res["content"][2] == image


async def test_calls_keep_working_while_the_owner_uses_it(client, db, hub):
    user, headers = await _token(db)
    run = await _run(db, user)
    da.note_input(str(run.id))
    hub.data = {"result": {"content": [{"type": "text", "text": "clicked"}]}}
    res = await call(client, headers, "click", {"run_id": str(run.id), "x": 1, "y": 2})
    assert not res.get("isError"), res
    assert text_of(res).endswith("clicked")


async def test_instructions_name_the_shared_desktop(client, db, hub):
    _, headers = await _token(db)
    text = (await client.post("/mcp", json=rpc("initialize", {}), headers=headers)).json()["result"]["instructions"]
    assert "use the desktop at the same time" in text and "do not fight over the mouse" in text
