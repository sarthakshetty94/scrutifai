"""Host hub, compute pool, uploads and tunnels.

Websocket tests run the real app under uvicorn in the test's own event loop and dial it with the
`websockets` client the host agent uses. Starlette's TestClient would run the app on a second loop in a
thread, where the asyncpg connections of the test engine cannot be used.
"""

import asyncio
import contextlib
import socket
import uuid

import pytest
import pytest_asyncio
import uvicorn
from sqlalchemy import select
from sqlalchemy.ext.asyncio import async_sessionmaker
from websockets.asyncio.client import connect
from websockets.exceptions import ConnectionClosed, InvalidStatus

from api.events import broker
from api.hosts import HostNotConnected, HostCommandTimeout, hub
from core import registry
from core.compute.pool import pick_host
from core.hostproto import Hello, OpenTunnel, Reply, RunEventMsg, RunStatus, StopRun, parse
from core.settings import settings
from core.storage import get_storage, user_blob_key
from db.models import Host, Run, RunEvent, RunFile, User, UserFile
from db.session import get_db

TOKEN = "tok-h1"
CPU = registry.get("hardware", "cpu")
GPU = registry.get("hardware", "gpu")


@pytest.fixture(autouse=True)
def tokens(monkeypatch, tmp_path):
    monkeypatch.setattr(settings, "host_tokens", {"h1": TOKEN, "h2": "tok-h2"})
    monkeypatch.setattr(settings, "storage_dir", str(tmp_path / "storage"))


async def add_host(db, name="h1", total=2, gpu=1, online=True) -> Host:
    h = Host(name=name, token_hash="x", total_slots=total, gpu_slots=gpu, online=online)
    db.add(h)
    await db.commit()
    return h


async def add_run(db, host=None, status="running", hardware="cpu") -> Run:
    r = Run(status=status, config={"hardware": hardware}, host_id=host.id if host else None)
    db.add(r)
    await db.commit()
    return r


@pytest_asyncio.fixture
async def server(db):
    """The app under uvicorn on a free port, with a fresh DB session per unit of work."""
    from api.main import app

    maker = async_sessionmaker(db.bind, expire_on_commit=False)

    async def _get_db():
        async with maker() as s:
            yield s

    app.dependency_overrides[get_db] = _get_db
    sock = socket.socket()
    sock.bind(("127.0.0.1", 0))
    port = sock.getsockname()[1]
    srv = uvicorn.Server(uvicorn.Config(app, ws="wsproto", lifespan="off", log_level="warning", timeout_graceful_shutdown=2))
    task = asyncio.create_task(srv.serve(sockets=[sock]))
    while not srv.started:
        await asyncio.sleep(0.01)
    try:
        yield f"ws://127.0.0.1:{port}"
    finally:
        srv.should_exit = True
        await task
        app.dependency_overrides.clear()


async def wait_for(pred, timeout=5.0):
    deadline = asyncio.get_running_loop().time() + timeout
    while not await pred():
        if asyncio.get_running_loop().time() > deadline:
            raise AssertionError("condition not met in time")
        await asyncio.sleep(0.02)


async def next_event(sub, timeout=5.0) -> dict:
    return await asyncio.wait_for(sub.__anext__(), timeout)


async def fresh(db, model, id_):
    return (await db.execute(select(model).where(model.id == id_).execution_options(populate_existing=True))).scalar_one()


@contextlib.asynccontextmanager
async def host_ws(url, name="h1", token=TOKEN, active=(), total=2, gpu=1):
    async with connect(f"{url}/hosts/connect", proxy=None) as ws:
        await ws.send(Hello(host=name, token=token, total_slots=total, gpu_slots=gpu, active_runs=list(active)).model_dump_json())
        yield ws


# -- pool --------------------------------------------------------------------------------------------


async def test_pick_host_capacity(db):
    full = await add_host(db, "full", total=2, gpu=2)
    for _ in range(2):
        await add_run(db, full, "running")
    assert await pick_host(db, CPU) is None
    assert await pick_host(db, GPU) is None

    roomy = await add_host(db, "roomy", total=4, gpu=1)
    await add_run(db, roomy, "running", hardware="gpu")
    await add_run(db, roomy, "done", hardware="gpu")  # not LIVE: uses no slot
    # total slots remain on roomy (3 free), but its only GPU slot is taken
    assert (await pick_host(db, CPU)).name == "roomy"
    assert await pick_host(db, GPU) is None

    await add_host(db, "other", total=2, gpu=1)
    assert (await pick_host(db, CPU)).name == "roomy"  # most free total slots
    assert (await pick_host(db, GPU)).name == "other"
    for _ in range(2):
        await add_run(db, roomy, "user_control")
    assert (await pick_host(db, CPU)).name == "other"  # roomy 1 free, other 2 free


async def test_pick_host_cpu_prefers_cpu_only_host(db):
    await add_host(db, "gpu1", total=8, gpu=2)
    await add_host(db, "cpu1", total=2, gpu=0)
    assert (await pick_host(db, CPU)).name == "cpu1"  # gpu1 has more free slots but is kept for GPU runs


async def test_pick_host_cpu_falls_back_to_gpu_host_when_cpu_hosts_full(db):
    gpu1 = await add_host(db, "gpu1", total=8, gpu=2)
    cpu1 = await add_host(db, "cpu1", total=2, gpu=0)
    for _ in range(2):
        await add_run(db, cpu1, "running")
    assert (await pick_host(db, CPU)).name == gpu1.name


async def test_pick_host_gpu_run_still_goes_to_gpu_host(db):
    await add_host(db, "cpu1", total=8, gpu=0)
    await add_host(db, "gpu1", total=2, gpu=2)
    assert (await pick_host(db, GPU)).name == "gpu1"


async def test_pick_host_caps_cpu_and_gpu_runs_across_hosts(db, monkeypatch):
    monkeypatch.setattr(settings, "max_cpu_runs", 2)
    monkeypatch.setattr(settings, "max_gpu_runs", 1)
    h1 = await add_host(db, "h1", total=10, gpu=10)
    h2 = await add_host(db, "h2", total=10, gpu=10)
    await add_run(db, None, "queued")  # waiting runs use no slot
    await add_run(db, h1, "running")
    await add_run(db, h2, "finishing")
    assert await pick_host(db, CPU) is None
    assert (await pick_host(db, GPU)) is not None
    await add_run(db, h2, "starting", hardware="gpu")
    assert await pick_host(db, GPU) is None
    h2.online = False  # a run on an offline host still counts until the reaper ends it
    await db.commit()
    assert await pick_host(db, GPU) is None


async def test_pick_host_none_when_offline(db):
    await add_host(db, "off", total=4, gpu=4, online=False)
    assert await pick_host(db, CPU) is None
    assert await pick_host(db, GPU) is None


# -- hello -------------------------------------------------------------------------------------------


async def test_hello_bad_token_closes(server, db):
    async with host_ws(server, token="wrong") as ws:
        with pytest.raises(ConnectionClosed) as exc:
            await asyncio.wait_for(ws.recv(), 5)
    assert exc.value.rcvd is not None and exc.value.rcvd.code == 1008
    assert not hub.connected("h1")
    assert (await db.execute(select(Host))).scalars().all() == []


async def test_hello_unknown_host_closes(server, db):
    async with host_ws(server, name="nobody", token=TOKEN) as ws:
        with pytest.raises(ConnectionClosed) as exc:
            await asyncio.wait_for(ws.recv(), 5)
    assert exc.value.rcvd.code == 1008


async def test_hello_fails_missing_runs(server, db):
    h = await add_host(db, "h1", total=3, gpu=0, online=False)
    kept = await add_run(db, h, "running")
    lost = await add_run(db, h, "user_control")
    ended = await add_run(db, h, "done")
    sub = broker.subscribe(lost.id)
    try:
        async with host_ws(server, active=[str(kept.id)], total=5, gpu=2):
            ev = await next_event(sub)
            assert ev["kind"] == "status"
            assert ev["payload"] == {"status": "failed", "reason": "host_lost"}
            await wait_for(lambda: _connected("h1"))
            host = await fresh(db, Host, h.id)
            assert host.online is True and host.total_slots == 5 and host.gpu_slots == 2
            assert (await fresh(db, Run, lost.id)).status == "failed"
            assert (await fresh(db, Run, lost.id)).end_reason == "host_lost"
            assert (await fresh(db, Run, kept.id)).status == "running"
            assert (await fresh(db, Run, ended.id)).status == "done"
        await wait_for(lambda: _offline(db, h.id))
        assert (await fresh(db, Host, h.id)).last_seen is not None
    finally:
        await sub.aclose()


async def test_hello_without_a_run_fails_it_as_host_lost(server, db):
    """F3 (D15): a host that comes back without a run fails it as host_lost."""
    h = await add_host(db, "h1", total=2, gpu=0, online=False)
    user = User(email=f"{uuid.uuid4().hex[:8]}@example.com")
    db.add(user)
    await db.flush()
    lost = Run(status="running", config={"hardware": "cpu"}, host_id=h.id, user_id=user.id)
    db.add(lost)
    await db.commit()
    async with host_ws(server, active=[]):
        await wait_for(lambda: _connected("h1"))
        await wait_for(lambda: _status(db, lost.id, "failed"))
    row = await fresh(db, Run, lost.id)
    assert row.end_reason == "host_lost"


async def _status(db, run_id, status):
    return (await fresh(db, Run, run_id)).status == status


async def _connected(name):
    return hub.connected(name)


async def _offline(db, host_id):
    return not hub.connected("h1") and (await fresh(db, Host, host_id)).online is False


async def test_hello_creates_host(server, db):
    async with host_ws(server, total=3, gpu=1):
        await wait_for(lambda: _connected("h1"))
        host = (await db.execute(select(Host).where(Host.name == "h1"))).scalar_one()
        assert host.online and host.total_slots == 3 and host.token_hash != TOKEN


# -- run status and events ---------------------------------------------------------------------------


async def test_run_status_applies_transition_and_publishes(server, db):
    h = await add_host(db)
    run = await add_run(db, h, "starting")
    sub = broker.subscribe(run.id)
    try:
        async with host_ws(server, active=[str(run.id)]) as ws:
            await ws.send(RunStatus(run_id=str(run.id), status="running").model_dump_json())
            ev = await next_event(sub)
            assert ev["kind"] == "status" and ev["payload"] == {"status": "running", "reason": None}
            row = await fresh(db, Run, run.id)
            assert row.status == "running" and row.started_at is not None
            stored = (await db.execute(select(RunEvent).where(RunEvent.run_id == run.id))).scalars().all()
            assert [(e.kind, e.payload) for e in stored] == [("status", {"status": "running", "reason": None})]
            assert ev["id"] == stored[0].id

            await ws.send(RunEventMsg(run_id=str(run.id), kind="busy").model_dump_json())
            assert (await next_event(sub))["kind"] == "busy"
            row = await fresh(db, Run, run.id)
            assert row.agent_busy is True and row.last_activity_at is not None
            first_activity = row.last_activity_at

            await ws.send(RunEventMsg(run_id=str(run.id), kind="text", payload={"text": "hi"}).model_dump_json())
            ev = await next_event(sub)
            assert ev["kind"] == "text" and ev["payload"] == {"text": "hi"}

            await ws.send(RunEventMsg(run_id=str(run.id), kind="idle").model_dump_json())
            assert (await next_event(sub))["kind"] == "idle"
            row = await fresh(db, Run, run.id)
            assert row.agent_busy is False and row.last_activity_at >= first_activity

            # a resent `running` does not end a takeover
            row.status = "user_control"
            await db.commit()
            await ws.send(RunStatus(run_id=str(run.id), status="running").model_dump_json())
            await ws.send(RunEventMsg(run_id=str(run.id), kind="text", payload={}).model_dump_json())
            assert (await next_event(sub))["kind"] == "text"
            assert (await fresh(db, Run, run.id)).status == "user_control"

            # a failure from the host fails a LIVE run with the given reason
            await ws.send(RunStatus(run_id=str(run.id), status="failed", reason="harness_error").model_dump_json())
            ev = await next_event(sub)
            assert ev["payload"] == {"status": "failed", "reason": "harness_error"}
            row = await fresh(db, Run, run.id)
            assert row.status == "failed" and row.end_reason == "harness_error"
    finally:
        await sub.aclose()


async def test_done_from_finishing_and_illegal_ignored(server, db):
    h = await add_host(db)
    run = await add_run(db, h, "finishing")
    sub = broker.subscribe(run.id)
    try:
        async with host_ws(server, active=[str(run.id)]) as ws:
            # illegal (finishing -> running) is ignored, the next message still applies
            await ws.send(RunStatus(run_id=str(run.id), status="running").model_dump_json())
            await ws.send(RunStatus(run_id=str(run.id), status="done", reason="user").model_dump_json())
            ev = await next_event(sub)
            assert ev["payload"] == {"status": "rating_pending", "reason": "user"}
            row = await fresh(db, Run, run.id)
            assert row.status == "rating_pending" and row.end_reason == "user"
            # a failed status after the run ended changes nothing
            await ws.send(RunStatus(run_id=str(run.id), status="failed", reason="late").model_dump_json())
            await ws.send(RunEventMsg(run_id=str(run.id), kind="text", payload={"text": "after"}).model_dump_json())
            ev = await next_event(sub)
            assert ev["kind"] == "text"
            assert (await fresh(db, Run, run.id)).status == "rating_pending"
    finally:
        await sub.aclose()


async def test_messages_for_other_hosts_runs_ignored(server, db):
    h1 = await add_host(db, "h1")
    h2 = await add_host(db, "h2")
    theirs = await add_run(db, h2, "starting")
    mine = await add_run(db, h1, "starting")
    sub = broker.subscribe(theirs.id)
    mine_sub = broker.subscribe(mine.id)
    try:
        async with host_ws(server, active=[str(mine.id)]) as ws:
            await ws.send(RunStatus(run_id=str(theirs.id), status="running").model_dump_json())
            await ws.send(RunEventMsg(run_id=str(theirs.id), kind="busy").model_dump_json())
            await ws.send(RunStatus(run_id="not-a-uuid", status="running").model_dump_json())
            await ws.send(RunStatus(run_id=str(mine.id), status="running").model_dump_json())
            await next_event(mine_sub)  # processed in order, so the earlier ones are done
        assert (await fresh(db, Run, theirs.id)).status == "starting"
        assert (await fresh(db, Run, theirs.id)).agent_busy is False
        assert (await db.execute(select(RunEvent).where(RunEvent.run_id == theirs.id))).scalars().all() == []
        with pytest.raises(TimeoutError):
            await next_event(sub, timeout=0.2)
    finally:
        await sub.aclose()
        await mine_sub.aclose()


# -- commands ----------------------------------------------------------------------------------------


async def test_command_returns_reply_and_fails_cleanly(server, db, monkeypatch):
    with pytest.raises(HostNotConnected):
        await hub.command("h1", StopRun(req_id="r0", run_id="x", reason="user"))
    async with host_ws(server) as ws:
        await wait_for(lambda: _connected("h1"))

        async def answer():
            msg = parse(await ws.recv())
            await ws.send(Reply(req_id=msg.req_id, ok=False, error="unknown run").model_dump_json())
            return msg

        answering = asyncio.create_task(answer())
        reply = await hub.command("h1", StopRun(req_id="r1", run_id="x", reason="user"))
        assert (await answering).type == "stop_run"
        assert reply == Reply(req_id="r1", ok=False, error="unknown run")

        monkeypatch.setattr(hub, "command_timeout", 0.2)
        with pytest.raises(HostCommandTimeout):
            await hub.command("h1", StopRun(req_id="r2", run_id="x", reason="user"))

        pending = asyncio.create_task(hub.command("h1", StopRun(req_id="r3", run_id="x", reason="user")))
        monkeypatch.setattr(hub, "command_timeout", 10)
        await asyncio.sleep(0.05)
    # the host went away while a command waited
    with pytest.raises(HostNotConnected):
        await asyncio.wait_for(pending, 5)
    await wait_for(lambda: _not_connected("h1"))


async def _not_connected(name):
    return not hub.connected(name)


# -- tunnel ------------------------------------------------------------------------------------------


async def test_tunnel_pairs_host_socket(server, db):
    h = await add_host(db)
    run = await add_run(db, h, "running")
    async with host_ws(server, active=[str(run.id)]) as ws:
        await wait_for(lambda: _connected("h1"))
        opening = asyncio.create_task(hub.open_tunnel(run))
        msg = parse(await asyncio.wait_for(ws.recv(), 5))
        assert isinstance(msg, OpenTunnel) and msg.run_id == str(run.id)
        tunnel_url = f"{server}/hosts/tunnel/{msg.tunnel_id}"

        # a wrong token is refused, and so is the right token of another host
        for bad in ({"X-Host-Token": "nope"}, {"X-Host-Token": "tok-h2"}, {}):
            with pytest.raises(InvalidStatus):
                async with connect(tunnel_url, additional_headers=bad, proxy=None):
                    pass

        await ws.send(Reply(req_id=msg.req_id, ok=True).model_dump_json())
        async with connect(tunnel_url, additional_headers={"X-Host-Token": TOKEN}, proxy=None) as t:
            tunnel = await asyncio.wait_for(opening, 5)
            await t.send(b"RFB 003.008\n")
            assert await asyncio.wait_for(tunnel.receive_bytes(), 5) == b"RFB 003.008\n"
            await tunnel.send_bytes(b"\x01\x02")
            assert await asyncio.wait_for(t.recv(), 5) == b"\x01\x02"
            await tunnel.close()
            with pytest.raises(ConnectionClosed):
                await asyncio.wait_for(t.recv(), 5)

        # a tunnel id is single use
        with pytest.raises(InvalidStatus):
            async with connect(tunnel_url, additional_headers={"X-Host-Token": TOKEN}, proxy=None):
                pass


async def test_tunnel_refused_by_host(server, db):
    h = await add_host(db)
    run = await add_run(db, h, "running")
    async with host_ws(server, active=[str(run.id)]) as ws:
        await wait_for(lambda: _connected("h1"))
        opening = asyncio.create_task(hub.open_tunnel(run))
        msg = parse(await asyncio.wait_for(ws.recv(), 5))
        await ws.send(Reply(req_id=msg.req_id, ok=False, error="vnc unreachable").model_dump_json())
        with pytest.raises(Exception, match="vnc unreachable"):
            await asyncio.wait_for(opening, 5)


# -- uploads -----------------------------------------------------------------------------------------


def _put(client, run_id, kind, path, token, body=b"hello\n"):
    headers = {} if token is None else {"X-Host-Token": token}
    return client.put(f"/hosts/runs/{run_id}/files/{kind}/{path}", content=body, headers=headers)


async def test_file_upload_requires_host_token(client, db):
    h1 = await add_host(db, "h1")
    await add_host(db, "h2")
    run = await add_run(db, h1, "finishing")
    assert (await _put(client, run.id, "output", "hello.txt", None)).status_code == 401
    assert (await _put(client, run.id, "output", "hello.txt", "wrong")).status_code == 401
    assert (await _put(client, run.id, "output", "hello.txt", "tok-h2")).status_code == 403  # not its run
    assert (await _put(client, uuid.uuid4(), "output", "hello.txt", TOKEN)).status_code == 404
    assert (await _put(client, run.id, "logs", "hello.txt", TOKEN)).status_code == 400
    assert (await db.execute(select(RunFile))).scalars().all() == []

    r = await _put(client, run.id, "output", "sub/hello.txt", TOKEN)
    assert r.status_code == 201, r.text
    r = await _put(client, run.id, "video", "video.mp4", TOKEN, body=b"\x00" * 3000)
    assert r.status_code == 201, r.text
    # a second upload of the same file replaces it
    r = await _put(client, run.id, "output", "sub/hello.txt", TOKEN, body=b"hi")
    assert r.status_code == 201, r.text

    rows = (await db.execute(select(RunFile).where(RunFile.run_id == run.id))).scalars().all()
    assert sorted((f.kind, f.path, f.size_bytes) for f in rows) == [("output", "sub/hello.txt", 2), ("video", "video.mp4", 3000)]
    from core.storage import get_storage, output_key, video_key

    store = get_storage()
    assert await store.list(output_key(str(run.id), "")) == [(output_key(str(run.id), "sub/hello.txt"), 2)]
    assert await store.list(video_key(str(run.id))) == [(video_key(str(run.id)), 3000)]


async def test_file_upload_rejects_bad_path(client, db):
    h1 = await add_host(db, "h1")
    run = await add_run(db, h1, "finishing")
    r = await _put(client, run.id, "output", "a/%2E%2E/b.txt", TOKEN)
    assert r.status_code == 400
    assert (await db.execute(select(RunFile))).scalars().all() == []


async def _chunks(*parts):
    for p in parts:
        yield p


async def _user_with_files(db, files: dict[str, bytes]) -> User:
    user = User(email=f"{uuid.uuid4().hex[:8]}@example.com")
    db.add(user)
    await db.flush()
    for path, data in files.items():
        key = user_blob_key(str(user.id))
        await get_storage().put(key, _chunks(data))
        db.add(UserFile(user_id=user.id, path=path, object_key=key, size_bytes=len(data)))
    await db.commit()
    return user


async def _user_run(db, host, user, inputs=(), status="running") -> Run:
    r = Run(status=status, config={"hardware": "cpu"}, host_id=host.id, user_id=user.id, input_files=list(inputs))
    db.add(r)
    await db.commit()
    return r


def _user_file_url(run_id, path):
    return f"/hosts/runs/{run_id}/user-files/{path}"


async def test_user_file_endpoint_only_listed_inputs(client, db):
    h1 = await add_host(db, "h1")
    await add_host(db, "h2")
    user = await _user_with_files(db, {"a.txt": b"alpha", "d/b.csv": b"1,2\n", "secret.txt": b"no"})
    other = await _user_with_files(db, {"a.txt": b"OTHER"})
    run = await _user_run(db, h1, user, inputs=["a.txt", "d/b.csv", "gone.txt"])
    ok = {"X-Host-Token": TOKEN}

    r = await client.get(_user_file_url(run.id, "a.txt"), headers=ok)
    assert (r.status_code, r.content) == (200, b"alpha")
    r = await client.get(_user_file_url(run.id, "d/b.csv"), headers=ok)
    assert (r.status_code, r.content) == (200, b"1,2\n")
    assert (await client.get(_user_file_url(run.id, "secret.txt"), headers=ok)).status_code == 404  # not an input
    assert (await client.get(_user_file_url(run.id, "gone.txt"), headers=ok)).status_code == 404  # listed, no file
    assert (await client.get(_user_file_url(run.id, "a.txt"))).status_code == 401
    assert (await client.get(_user_file_url(run.id, "a.txt"), headers={"X-Host-Token": "tok-h2"})).status_code == 403
    assert (await client.get(_user_file_url(uuid.uuid4(), "a.txt"), headers=ok)).status_code == 404
    other_run = await _user_run(db, h1, other, inputs=[])
    assert (await client.get(_user_file_url(other_run.id, "a.txt"), headers=ok)).status_code == 404


class FakeBrowser:
    """Stands in for the browser websocket that Task 11's `/runs/{id}/live` passes to `pipe`."""

    def __init__(self):
        self.inbox: asyncio.Queue = asyncio.Queue()
        self.sent: asyncio.Queue = asyncio.Queue()

    async def receive(self):
        return await self.inbox.get()

    async def send_bytes(self, data):
        await self.sent.put(data)


async def test_tunnel_pipe_relays_until_browser_leaves(server, db):
    h = await add_host(db)
    run = await add_run(db, h, "running")
    async with host_ws(server, active=[str(run.id)]) as ws:
        await wait_for(lambda: _connected("h1"))
        opening = asyncio.create_task(hub.open_tunnel(run))
        msg = parse(await asyncio.wait_for(ws.recv(), 5))
        await ws.send(Reply(req_id=msg.req_id, ok=True).model_dump_json())
        url = f"{server}/hosts/tunnel/{msg.tunnel_id}"
        async with connect(url, additional_headers={"X-Host-Token": TOKEN}, proxy=None) as t:
            tunnel = await asyncio.wait_for(opening, 5)
            browser = FakeBrowser()
            piping = asyncio.create_task(tunnel.pipe(browser))
            await t.send(b"from-vnc")
            assert await asyncio.wait_for(browser.sent.get(), 5) == b"from-vnc"
            await browser.inbox.put({"type": "websocket.receive", "bytes": b"from-browser"})
            assert await asyncio.wait_for(t.recv(), 5) == b"from-browser"
            await browser.inbox.put({"type": "websocket.disconnect", "code": 1000})
            await asyncio.wait_for(piping, 5)
            with pytest.raises(ConnectionClosed):
                await asyncio.wait_for(t.recv(), 5)


# -- reconnects and hello edge cases -----------------------------------------------------------------


async def test_reconnect_race_keeps_host_online(server, db, monkeypatch):
    """The old socket dies after the new Hello wrote online=true but before the new socket registered."""
    h = await add_host(db, "h1", online=False)
    async with contextlib.AsyncExitStack() as stack:
        old = await stack.enter_async_context(host_ws(server))
        await wait_for(lambda: _connected("h1"))

        real_apply, real_offline = hub._apply_hello, hub._mark_offline
        offline_done = asyncio.Event()

        async def mark_offline(*a, **kw):
            try:
                await real_offline(*a, **kw)
            finally:
                offline_done.set()

        async def apply_then_old_dies(db_, hello):
            host_id = await real_apply(db_, hello)
            await old.close()
            await asyncio.wait_for(offline_done.wait(), 5)  # the old connection's clean-up has finished
            return host_id

        monkeypatch.setattr(hub, "_mark_offline", mark_offline)
        monkeypatch.setattr(hub, "_apply_hello", apply_then_old_dies)
        await stack.enter_async_context(host_ws(server))
        await wait_for(lambda: _connected("h1"))
        await asyncio.wait_for(offline_done.wait(), 5)
        assert (await fresh(db, Host, h.id)).online is True
        monkeypatch.setattr(hub, "_apply_hello", real_apply)
    # the newest connection going away still marks the host offline
    await wait_for(lambda: _offline(db, h.id))


async def test_hello_failure_marks_offline_and_closes(server, db, monkeypatch):
    h = await add_host(db, "h1", online=False)
    await add_run(db, h, "running")  # not in active_runs, so the sweep touches it

    async def boom(*a, **kw):
        raise RuntimeError("db down")

    monkeypatch.setattr("api.hosts._locked_run", boom)
    async with host_ws(server) as ws:
        with pytest.raises(ConnectionClosed):
            await asyncio.wait_for(ws.recv(), 5)
    assert not hub.connected("h1")
    await wait_for(lambda: _offline(db, h.id))


async def test_hello_stops_orphan_runs(server, db):
    h1 = await add_host(db, "h1")
    h2 = await add_host(db, "h2")
    kept = await add_run(db, h1, "running")
    ended = await add_run(db, h1, "done")
    theirs = await add_run(db, h2, "running")
    unknown = str(uuid.uuid4())
    active = [str(kept.id), str(ended.id), str(theirs.id), unknown]
    async with host_ws(server, active=active) as ws:
        stopped = []
        for _ in range(3):
            msg = parse(await asyncio.wait_for(ws.recv(), 5))
            assert isinstance(msg, StopRun) and msg.reason == "orphan"
            stopped.append(msg.run_id)
            await ws.send(Reply(req_id=msg.req_id, ok=True).model_dump_json())
        assert sorted(stopped) == sorted([str(ended.id), str(theirs.id), unknown])
        with pytest.raises(TimeoutError):
            await asyncio.wait_for(ws.recv(), 0.3)
    assert (await fresh(db, Run, kept.id)).status == "running"
    assert (await fresh(db, Run, theirs.id)).status == "running"


async def test_video_row_uses_fixed_path(client, db):
    h1 = await add_host(db, "h1")
    run = await add_run(db, h1, "finishing")
    assert (await _put(client, run.id, "video", "screen.mp4", TOKEN)).status_code == 201
    assert (await _put(client, run.id, "video", "video.mp4", TOKEN, body=b"abc")).status_code == 201
    rows = (await db.execute(select(RunFile).where(RunFile.run_id == run.id))).scalars().all()
    assert [(f.kind, f.path, f.size_bytes) for f in rows] == [("video", "video.mp4", 3)]


async def _add_status_event(db, run, status, reason):
    db.add(RunEvent(run_id=run.id, kind="status", payload={"status": status, "reason": reason}))
    await db.commit()


async def test_hello_resends_stop_for_finishing_runs(server, db):
    """M3: a stop that failed while the host was away is resent on reconnect, with its reason."""
    h1 = await add_host(db, "h1")
    fin = await add_run(db, h1, "finishing")
    await _add_status_event(db, fin, "running", None)
    await _add_status_event(db, fin, "finishing", "idle")
    kept = await add_run(db, h1, "running")
    async with host_ws(server, active=[str(fin.id), str(kept.id)]) as ws:
        msg = parse(await asyncio.wait_for(ws.recv(), 5))
        assert isinstance(msg, StopRun) and msg.run_id == str(fin.id) and msg.reason == "idle"
        await ws.send(Reply(req_id=msg.req_id, ok=True).model_dump_json())
        with pytest.raises(TimeoutError):
            await asyncio.wait_for(ws.recv(), 0.3)
        # the host's done is then legal
        await ws.send(RunStatus(run_id=str(fin.id), status="done", reason="idle").model_dump_json())
        await wait_for(lambda: _status_is(db, fin.id, "rating_pending"))
    assert (await fresh(db, Run, kept.id)).status == "running"


async def _status_is(db, run_id, status):
    return (await fresh(db, Run, run_id)).status == status


async def test_hello_finishing_without_reason_event_uses_user(server, db):
    h1 = await add_host(db, "h1")
    fin = await add_run(db, h1, "finishing")
    async with host_ws(server, active=[str(fin.id)]) as ws:
        msg = parse(await asyncio.wait_for(ws.recv(), 5))
        assert isinstance(msg, StopRun) and msg.run_id == str(fin.id) and msg.reason == "user"
        await ws.send(Reply(req_id=msg.req_id, ok=True).model_dump_json())


async def test_startup_marks_every_host_offline(db, monkeypatch):
    """M1: after a crash the DB still says online; startup resets it so host_lost can fire."""
    from datetime import datetime, timedelta, timezone

    import api.main as main

    old = datetime.now(timezone.utc) - timedelta(days=1)
    a = Host(name="h1", token_hash="x", total_slots=1, gpu_slots=0, online=True, last_seen=old)
    b = Host(name="h2", token_hash="x", total_slots=1, gpu_slots=0, online=True, last_seen=None)
    db.add_all([a, b])
    await db.commit()
    monkeypatch.setattr(main, "SessionLocal", async_sessionmaker(db.bind, expire_on_commit=False))
    monkeypatch.setattr(settings, "reaper_enabled", False)
    before = datetime.now(timezone.utc)
    async with main.lifespan(main.app):
        for h in (a, b):
            row = await fresh(db, Host, h.id)
            assert row.online is False
            assert row.last_seen is not None and row.last_seen >= before - timedelta(seconds=5)


async def test_preview_upload_is_stored_under_preview(client, db):
    from core.storage import get_storage, preview_key

    h1 = await add_host(db, "h1")
    run = await add_run(db, h1, "finishing")
    r = await _put(client, run.id, "preview", "plans/a.odt/thumb.png", TOKEN, body=b"PNG")
    assert r.status_code == 201, r.text
    rows = (await db.execute(select(RunFile).where(RunFile.run_id == run.id))).scalars().all()
    assert [(f.kind, f.path, f.size_bytes) for f in rows] == [("preview", "plans/a.odt/thumb.png", 3)]
    assert await get_storage().list(preview_key(str(run.id), "")) == [(preview_key(str(run.id), "plans/a.odt/thumb.png"), 3)]


# -- ws-l: a database blip while host messages arrive ------------------------------------------------


async def test_work_retries_a_message_while_the_database_is_unreachable(monkeypatch):
    """A status that fails because the database is briefly down is written once it is back, before the next message."""
    import sqlalchemy.exc as sa_exc

    from api import hosts as hosts_mod

    hub_ = hosts_mod.HostHub()
    conn = hosts_mod._Conn("h1", uuid.uuid4(), None, 1)
    applied, tries = [], {"n": 0}

    async def fake_apply(db, c, msg):
        if msg.run_id == "r1" and tries["n"] < 2:
            tries["n"] += 1
            raise sa_exc.OperationalError("SELECT 1", {}, ConnectionRefusedError("connection refused"))
        applied.append(msg.run_id)

    @contextlib.asynccontextmanager
    async def sessions():
        yield None

    sleeps = []

    async def no_sleep(s):
        sleeps.append(s)

    monkeypatch.setattr(hub_, "_apply", fake_apply)
    monkeypatch.setattr(hosts_mod.asyncio, "sleep", no_sleep)
    for run_id in ("r1", "r2"):
        conn.inbox.put_nowait(RunStatus(run_id=run_id, status="done"))
    conn.inbox.put_nowait(None)
    await hub_._work(conn, sessions)
    assert applied == ["r1", "r2"]  # retried, and in order
    assert sleeps == [0.5, 1.0]  # backoff


async def test_work_gives_up_on_a_bad_message_at_once_and_on_a_long_outage(monkeypatch):
    import sqlalchemy.exc as sa_exc

    from api import hosts as hosts_mod

    hub_ = hosts_mod.HostHub()
    conn = hosts_mod._Conn("h1", uuid.uuid4(), None, 1)
    calls = []

    async def fake_apply(db, c, msg):
        calls.append(msg.run_id)
        if msg.run_id == "bad":
            raise ValueError("a bug, not an outage")
        raise sa_exc.InterfaceError("SELECT 1", {}, Exception("connection is closed"))

    @contextlib.asynccontextmanager
    async def sessions():
        yield None

    monkeypatch.setattr(hub_, "_apply", fake_apply)
    monkeypatch.setattr(hosts_mod, "APPLY_RETRY_SECONDS", 3.0)  # tries at 0, 0.5 and 1.5 s; the next wait passes 3 s
    for run_id in ("bad", "down"):
        conn.inbox.put_nowait(RunStatus(run_id=run_id, status="done"))
    conn.inbox.put_nowait(None)
    await hub_._work(conn, sessions)
    assert calls.count("bad") == 1
    assert calls.count("down") == 3
    assert hosts_mod.db_unreachable(OSError("down")) and not hosts_mod.db_unreachable(ValueError("x"))


async def test_host_agent_reconnects_after_a_drop_and_keeps_its_live_run(server, db, monkeypatch):
    """ws-l end to end: the real host agent loses its socket, dials again, re-announces its live run in the Hello, and
    the run stays running (no host_lost, no orphan stop)."""
    from types import SimpleNamespace

    from host_agent import main as host_main

    monkeypatch.setattr(host_main, "BACKOFF_MIN", 0.05)
    h = await add_host(db, "h1", online=False)
    run = await add_run(db, h, "running")

    class Runner:
        def remove_orphans(self, keep):
            return None

    agent = host_main.HostAgent("h1", TOKEN, server, 2, 0, Runner())
    live = SimpleNamespace(sup=SimpleNamespace(reported=False, finished=False, msg=None), idle_and_finished=lambda: False)
    agent.runs[str(run.id)] = live
    stops = []
    real_handle = agent.handle

    async def handle(raw):
        msg = parse(raw)
        if isinstance(msg, StopRun):
            stops.append(msg.run_id)
            return Reply(req_id=msg.req_id, ok=True)
        return await real_handle(raw)

    monkeypatch.setattr(agent, "handle", handle)
    task = asyncio.create_task(agent.run_forever())
    try:
        await wait_for(lambda: _connected("h1"))
        first = hub._gen["h1"]
        await hub._conns["h1"].ws.close()  # the link drops
        await wait_for(lambda: _gen_after("h1", first))
        await wait_for(lambda: _connected("h1"))
        assert (await fresh(db, Run, run.id)).status == "running"
        assert (await fresh(db, Host, h.id)).online is True
        assert stops == []
    finally:
        task.cancel()
        with contextlib.suppress(asyncio.CancelledError):
            await task


async def _gen_after(name, gen):
    return hub._gen.get(name, 0) > gen
