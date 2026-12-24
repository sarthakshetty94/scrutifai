"""SnapshotUploader: gzips a spooled tar, posts its manifest, puts the archive, and keeps what failed to send."""

import asyncio
import contextlib
import gzip
import hashlib
import io
import json
import tarfile

import httpx

from core.hostproto import OpenFile, SnapshotManifest, StopRun
from host_agent.main import HostAgent
from host_agent.snapshots import SnapshotUploader

BASE = "http://cp/hosts/runs"
RUN = "r1"


def _tar(path, data=b"hello " * 100) -> bytes:
    buf = io.BytesIO()
    with tarfile.open(fileobj=buf, mode="w") as tf:
        info = tarfile.TarInfo("./output/a.txt")
        info.size = len(data)
        tf.addfile(info, io.BytesIO(data))
    path.write_bytes(buf.getvalue())
    return buf.getvalue()


def _manifest(run_id=RUN) -> SnapshotManifest:
    return SnapshotManifest(
        run_id=run_id,
        sessions={"executor": "ses_1"},
        open_files=[OpenFile(app="gedit", path="output/a.txt", title="a.txt")],
        harness_version="1.0",
    )


def _uploader(tmp_path) -> SnapshotUploader:
    spool = tmp_path / "spool"
    spool.mkdir(exist_ok=True)
    return SnapshotUploader("ws://cp", "tok", spool)


@contextlib.asynccontextmanager
async def _running(up: SnapshotUploader, interval=60.0):
    task = asyncio.create_task(up.run_forever(interval))
    try:
        yield
    finally:
        task.cancel()
        with contextlib.suppress(asyncio.CancelledError):
            await task


async def _until(cond, timeout=5.0):
    deadline = asyncio.get_running_loop().time() + timeout
    while not cond():
        if asyncio.get_running_loop().time() > deadline:
            raise AssertionError("condition not met in time")
        await asyncio.sleep(0.01)


def _routes(respx_mock, post=200, put=201):
    p = respx_mock.post(f"{BASE}/{RUN}/snapshot").mock(return_value=httpx.Response(post))
    u = respx_mock.put(f"{BASE}/{RUN}/snapshot/archive").mock(return_value=httpx.Response(put))
    return p, u


async def test_uploader_gzips_and_sends(tmp_path, respx_mock):
    up = _uploader(tmp_path)
    tar = up.spool_dir / f"{RUN}.tar"
    raw = _tar(tar)
    post, put = _routes(respx_mock)
    up.accept(RUN, tar, _manifest(), 10**9)
    assert tar.exists() and not (up.spool_dir / f"{RUN}.tar.gz").exists()  # accept() only queues the work
    async with _running(up):
        await _until(lambda: put.called and not any(up.spool_dir.iterdir()))
    sent = json.loads(post.calls.last.request.content)["manifest"]
    archive = put.calls.last.request.content
    assert gzip.decompress(archive) == raw
    assert sent["sha256"] == hashlib.sha256(archive).hexdigest() and sent["size_bytes"] == len(archive)
    assert sent["sessions"] == {"executor": "ses_1"} and sent["open_files"][0]["path"] == "output/a.txt"
    headers = put.calls.last.request.headers
    assert headers["x-snapshot-sha256"] == sent["sha256"] and headers["x-host-token"] == "tok"
    assert post.calls.last.request.headers["x-host-token"] == "tok"
    assert up.pending() == []


async def test_uploader_keeps_spool_on_500(tmp_path, respx_mock):
    up = _uploader(tmp_path)
    tar = up.spool_dir / f"{RUN}.tar"
    _tar(tar)
    _post, put = _routes(respx_mock, put=500)
    up.accept(RUN, tar, _manifest(), 10**9)
    async with _running(up, interval=0.01):
        await _until(lambda: put.call_count >= 2)  # the first pass kept the files, the next one sent them again
    assert sorted(p.name for p in up.spool_dir.iterdir()) == [f"{RUN}.json", f"{RUN}.tar.gz"]
    assert up.pending() == [RUN]


async def test_uploader_sends_spool_left_from_before(tmp_path, respx_mock):
    up = _uploader(tmp_path)
    archive = gzip.compress(b"tar")
    manifest = _manifest().model_copy(update={"size_bytes": len(archive), "sha256": hashlib.sha256(archive).hexdigest()})
    (up.spool_dir / f"{RUN}.tar.gz").write_bytes(archive)
    (up.spool_dir / f"{RUN}.json").write_text(json.dumps({"manifest": manifest.model_dump()}))
    (up.spool_dir / "r9.tar").write_bytes(b"a tar whose manifest was lost")
    assert up.pending() == [RUN]
    post, put = _routes(respx_mock)
    lost = respx_mock.post(f"{BASE}/r9/snapshot").mock(return_value=httpx.Response(200))
    async with _running(up):
        await _until(lambda: put.called and lost.called and not any(up.spool_dir.iterdir()))
    assert json.loads(lost.calls.last.request.content) == {"failed": "lost"}
    assert json.loads(post.calls.last.request.content)["manifest"]["sha256"] == manifest.sha256
    assert put.calls.last.request.content == archive


def _spool_tar(up: SnapshotUploader, run_id=RUN, max_bytes=10**9) -> bytes:
    """A tar and its manifest as the supervisor leaves them in the spool before the destroy."""
    raw = _tar(up.spool_dir / f"{run_id}.tar")
    body = {"manifest": _manifest(run_id).model_dump(), "max_bytes": max_bytes}
    (up.spool_dir / f"{run_id}.manifest").write_text(json.dumps(body))
    return raw


async def test_uploader_packs_a_tar_left_with_its_manifest(tmp_path, respx_mock):
    """F2: after a restart, a spooled tar whose manifest is on disk is gzipped and sent, not deleted."""
    up = _uploader(tmp_path)
    raw = _spool_tar(up)
    post, put = _routes(respx_mock)
    async with _running(up):
        await _until(lambda: put.called and not any(up.spool_dir.iterdir()))
    sent = json.loads(post.calls.last.request.content)["manifest"]
    archive = put.calls.last.request.content
    assert gzip.decompress(archive) == raw
    assert sent["sessions"] == {"executor": "ses_1"} and sent["sha256"] == hashlib.sha256(archive).hexdigest()


async def test_uploader_left_tar_keeps_its_size_limit(tmp_path, respx_mock):
    up = _uploader(tmp_path)
    _spool_tar(up, max_bytes=10)
    post = respx_mock.post(f"{BASE}/{RUN}/snapshot").mock(return_value=httpx.Response(200))
    async with _running(up):
        await _until(lambda: post.called and not any(up.spool_dir.iterdir()))
    assert json.loads(post.calls.last.request.content) == {"failed": "too_large"}


async def test_uploader_left_manifest_without_tar_posts_lost(tmp_path, respx_mock):
    up = _uploader(tmp_path)
    _spool_tar(up)
    (up.spool_dir / f"{RUN}.tar").unlink()
    post = respx_mock.post(f"{BASE}/{RUN}/snapshot").mock(return_value=httpx.Response(200))
    async with _running(up):
        await _until(lambda: post.called and not any(up.spool_dir.iterdir()))
    assert json.loads(post.calls.last.request.content) == {"failed": "lost"}


async def test_uploader_left_tar_already_packed_is_not_packed_again(tmp_path, respx_mock):
    """A restart between writing the POST body and deleting the tar: the body is sent, the tar and manifest go."""
    up = _uploader(tmp_path)
    _spool_tar(up)
    (up.spool_dir / f"{RUN}.json").write_text(json.dumps({"failed": "too_large"}))
    post = respx_mock.post(f"{BASE}/{RUN}/snapshot").mock(return_value=httpx.Response(200))
    async with _running(up):
        await _until(lambda: post.called and not any(up.spool_dir.iterdir()))
    assert post.call_count == 1 and json.loads(post.calls.last.request.content) == {"failed": "too_large"}


async def test_uploader_gzip_error_posts_failed(tmp_path, respx_mock, monkeypatch):
    """F2: a pack that gives up tells the control plane before it drops the spool."""
    up = _uploader(tmp_path)
    _spool_tar(up)
    post = respx_mock.post(f"{BASE}/{RUN}/snapshot").mock(return_value=httpx.Response(200))

    def boom(*a, **kw):
        raise OSError("No space left on device")

    monkeypatch.setattr("host_agent.snapshots.shutil.copyfileobj", boom)
    up.accept(RUN, up.spool_dir / f"{RUN}.tar", _manifest(), 10**9)
    async with _running(up):
        await _until(lambda: post.called and not any(up.spool_dir.iterdir()))
    assert json.loads(post.calls.last.request.content) == {"failed": "pack_failed"}


async def test_uploader_unreadable_spool_posts_failed(tmp_path, respx_mock):
    up = _uploader(tmp_path)
    (up.spool_dir / f"{RUN}.json").write_text(json.dumps({"manifest": {"sha256": "ab"}}))  # its .tar.gz is gone
    post = respx_mock.post(f"{BASE}/{RUN}/snapshot").mock(return_value=httpx.Response(200))
    async with _running(up):
        await _until(lambda: post.called and not any(up.spool_dir.iterdir()))
    assert json.loads(post.calls.last.request.content) == {"failed": "unreadable"}


async def test_uploader_manifest_refused_with_422_posts_failed(tmp_path, respx_mock):
    up = _uploader(tmp_path)
    tar = up.spool_dir / f"{RUN}.tar"
    _tar(tar)
    post = respx_mock.post(f"{BASE}/{RUN}/snapshot").mock(side_effect=[httpx.Response(422), httpx.Response(200)])
    up.accept(RUN, tar, _manifest(), 10**9)
    async with _running(up):
        await _until(lambda: post.call_count == 2 and not any(up.spool_dir.iterdir()))
    assert json.loads(post.calls.last.request.content) == {"failed": "rejected"}


async def test_uploader_failure_post_is_best_effort(tmp_path, respx_mock):
    """A failure POST that does not get through still drops the spool, and the uploader keeps going."""
    up = _uploader(tmp_path)
    (up.spool_dir / "r9.tar").write_bytes(b"a tar whose manifest was lost")
    lost = respx_mock.post(f"{BASE}/r9/snapshot").mock(side_effect=httpx.ConnectError("down"))
    tar = up.spool_dir / f"{RUN}.tar"
    _tar(tar)
    _post, put = _routes(respx_mock)
    up.accept(RUN, tar, _manifest(), 10**9)
    async with _running(up):
        await _until(lambda: lost.called and put.called and not any(up.spool_dir.iterdir()))


async def test_uploader_survives_a_failed_spool_cleanup(tmp_path, respx_mock, monkeypatch):
    """F5: an error in the startup cleanup is logged and the uploads still run."""
    up = _uploader(tmp_path)
    tar = up.spool_dir / f"{RUN}.tar"
    _tar(tar)
    _post, put = _routes(respx_mock)

    def boom(queued):
        raise PermissionError("spool not writable")

    monkeypatch.setattr(up, "_clean_spool", boom)
    up.accept(RUN, tar, _manifest(), 10**9)
    async with _running(up):
        await _until(lambda: put.called and not any(up.spool_dir.iterdir()))


async def test_uploader_drops_on_404(tmp_path, respx_mock):
    up = _uploader(tmp_path)
    tar = up.spool_dir / f"{RUN}.tar"
    _tar(tar)
    post, put = _routes(respx_mock, post=404)
    respx_mock.assert_all_called = False
    up.accept(RUN, tar, _manifest(), 10**9)
    async with _running(up):
        await _until(lambda: post.called and not any(up.spool_dir.iterdir()))
    assert not put.called


async def test_uploader_drops_on_422(tmp_path, respx_mock):
    up = _uploader(tmp_path)
    tar = up.spool_dir / f"{RUN}.tar"
    _tar(tar)
    _post, put = _routes(respx_mock, put=422)  # the server saw a checksum mismatch and failed the snapshot
    up.accept(RUN, tar, _manifest(), 10**9)
    async with _running(up):
        await _until(lambda: put.called and not any(up.spool_dir.iterdir()))


async def test_uploader_too_large_posts_failed(tmp_path, respx_mock):
    up = _uploader(tmp_path)
    tar = up.spool_dir / f"{RUN}.tar"
    _tar(tar)
    post = respx_mock.post(f"{BASE}/{RUN}/snapshot").mock(return_value=httpx.Response(200))
    up.accept(RUN, tar, _manifest(), 10)
    async with _running(up):
        await _until(lambda: post.called and not any(up.spool_dir.iterdir()))
    assert json.loads(post.calls.last.request.content) == {"failed": "too_large"}


async def test_agent_gives_runs_the_uploader(tmp_path):
    from tests.host_agent.test_supervisor import FakeHarness, FakeRunner, Uploads, _start_msg

    log: list = []
    harness = FakeHarness(log)
    up = _uploader(tmp_path)
    agent = HostAgent(
        "h", "tok", "ws://cp", 2, 0, FakeRunner(log), harness_factory=lambda cfg: harness, uploader=Uploads(log),
        snapshots=up,
    )
    assert (await agent.handle(_start_msg().model_dump_json())).ok
    sup = agent.runs["r1"].sup
    assert sup.spool_dir == up.spool_dir and sup.snapshot_sink == up.accept
    await _until(lambda: harness.started)
    await agent.handle(StopRun(req_id="q2", run_id="r1", reason="user").model_dump_json())
    await _until(lambda: sup.finished)

