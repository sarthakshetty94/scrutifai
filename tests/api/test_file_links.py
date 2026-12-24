"""Signed file links: a link downloads one file with no login until it expires, a bad link is a 401 that never
falls through to other sign-in, and ownership and row checks stay in the two download routes."""

import asyncio
import hashlib
import hmac
import socket
import time
import uuid
from urllib.parse import parse_qsl, quote, urlencode

import httpx
import pytest
import pytest_asyncio
import uvicorn
from sqlalchemy import select
from sqlalchemy.ext.asyncio import async_sessionmaker

from core.settings import settings
from core.storage import get_storage, output_key, video_key
from db.models import Run, RunFile, User
from db.session import get_db

A = {"X-Dev-User": "a@example.com"}
B = {"X-Dev-User": "b@example.com"}
SECRET = "test-file-link-secret"
NAMES = ["a b.txt", "a#b.txt", "100%.txt", "é.txt"]


@pytest.fixture(autouse=True)
def _settings(monkeypatch, tmp_path):
    monkeypatch.setattr(settings, "dev_auth", True)
    monkeypatch.setattr(settings, "storage_dir", str(tmp_path / "storage"))
    monkeypatch.setattr(settings, "file_link_secret", SECRET)


def sign(uid, path: str, exp, secret: str = SECRET) -> str:
    return hmac.new(secret.encode(), f"{uid}\n{path}\n{exp}".encode(), hashlib.sha256).hexdigest()


def link(uid, path: str, exp=None, secret: str = SECRET) -> str:
    """A link built from the documented format, independent of `signed_url`."""
    exp = int(time.time()) + 600 if exp is None else exp
    return f"{quote(path, safe='/')}?uid={uid}&exp={exp}&sig={sign(uid, path, exp, secret)}"


def changed(url: str, **params) -> str:
    base, _, query = url.partition("?")
    return f"{base}?{urlencode({**dict(parse_qsl(query)), **params})}"


async def _gen(data: bytes):
    yield data


async def uid_of(client, db, headers=A) -> uuid.UUID:
    await client.get("/files", headers=headers)
    return (await db.execute(select(User.id).where(User.email == headers["X-Dev-User"]))).scalar_one()


async def run_with_files(client, db, headers=A, outputs=("out/hello.txt",)) -> str:
    """An ended run whose outputs each hold their own name, plus a video."""
    uid = await uid_of(client, db, headers)
    run = Run(id=uuid.uuid4(), user_id=uid, status="done")
    db.add(run)
    await db.flush()
    rid = str(run.id)
    for path in outputs:
        await get_storage().put(output_key(rid, path), _gen(path.encode()))
        db.add(RunFile(run_id=run.id, kind="output", path=path, size_bytes=len(path.encode())))
    await get_storage().put(video_key(rid), _gen(b"video"))
    db.add(RunFile(run_id=run.id, kind="video", path="video.mp4", size_bytes=5))
    await db.commit()
    return rid


async def run_link(client, rid: str, kind: str, path: str, headers=A) -> str:
    r = await client.post(f"/runs/{rid}/files/links", json={"kind": kind, "path": path}, headers=headers)
    assert r.status_code == 200, r.text
    return r.json()["url"]


async def user_link(client, path: str, headers=A) -> str:
    r = await client.post("/files/links", json={"path": path}, headers=headers)
    assert r.status_code == 200, r.text
    return r.json()["url"]


async def upload(client, path: str, data: bytes = b"data", headers=A) -> None:
    assert (await client.put(f"/files/{quote(path, safe='/')}", content=data, headers=headers)).status_code == 200


# -- good links --------------------------------------------------------------------------------------


async def test_run_output_downloads_with_no_login(client, db):
    rid = await run_with_files(client, db)
    url = await run_link(client, rid, "output", "out/hello.txt")
    assert url.startswith(f"/runs/{rid}/files/output/out/hello.txt?uid=")
    r = await client.get(url)
    assert r.status_code == 200 and r.content == b"out/hello.txt"
    assert r.headers["content-disposition"].startswith("attachment")


async def test_run_video_downloads_with_no_login(client, db):
    rid = await run_with_files(client, db)
    r = await client.get(await run_link(client, rid, "video", "video.mp4"))
    assert r.status_code == 200 and r.content == b"video"
    assert r.headers["content-disposition"].startswith("inline")


async def test_user_file_downloads_with_no_login(client, db):
    await upload(client, "docs/a.txt", b"hello")
    url = await user_link(client, "docs/a.txt")
    assert url.startswith("/files/docs/a.txt?uid=")
    r = await client.get(url)
    assert r.status_code == 200 and r.content == b"hello"


async def test_signed_url_format_and_lifetime(client, db):
    from api.file_links import FILE_LINK_TTL_SECONDS, signed_url

    assert FILE_LINK_TTL_SECONDS == 3600
    uid = uuid.uuid4()
    before = int(time.time())
    base, _, query = signed_url(uid, "/files/a b.txt").partition("?")
    params = dict(parse_qsl(query))
    assert base == "/files/a%20b.txt"
    assert list(params) == ["uid", "exp", "sig"]
    assert params["uid"] == str(uid)
    assert before + 3600 <= int(params["exp"]) <= int(time.time()) + 3600
    assert params["sig"] == sign(uid, "/files/a b.txt", params["exp"])


@pytest.mark.parametrize("name", NAMES)
async def test_names_round_trip_for_user_files(client, db, name):
    await upload(client, name, name.encode())
    r = await client.get(await user_link(client, name))
    assert r.status_code == 200 and r.content == name.encode()


@pytest.mark.parametrize("name", NAMES)
async def test_names_round_trip_for_run_outputs(client, db, name):
    rid = await run_with_files(client, db, outputs=(name,))
    r = await client.get(await run_link(client, rid, "output", name))
    assert r.status_code == 200 and r.content == name.encode()


@pytest_asyncio.fixture
async def served(db):
    """A client talking to the app under uvicorn, which decodes the path itself."""
    from api.main import app

    maker = async_sessionmaker(db.bind, expire_on_commit=False)

    async def _get_db():
        async with maker() as s:
            yield s

    app.dependency_overrides[get_db] = _get_db
    sock = socket.socket()
    sock.bind(("127.0.0.1", 0))
    port = sock.getsockname()[1]
    srv = uvicorn.Server(uvicorn.Config(app, lifespan="off", log_level="warning", timeout_graceful_shutdown=2))
    task = asyncio.create_task(srv.serve(sockets=[sock]))
    while not srv.started:
        await asyncio.sleep(0.01)
    try:
        async with httpx.AsyncClient(base_url=f"http://127.0.0.1:{port}", trust_env=False) as c:
            yield c
    finally:
        srv.should_exit = True
        await task
        app.dependency_overrides.clear()


@pytest.mark.parametrize("name", NAMES)
async def test_names_round_trip_under_uvicorn(served, name):
    await upload(served, name, name.encode())
    r = await served.get(await user_link(served, name))
    assert r.status_code == 200 and r.content == name.encode()


# -- bad links ---------------------------------------------------------------------------------------


async def test_expired_link_401(client, db):
    await upload(client, "a.txt")
    uid = await uid_of(client, db)
    assert (await client.get(link(uid, "/files/a.txt", exp=int(time.time()) - 1))).status_code == 401
    rid = await run_with_files(client, db)
    path = f"/runs/{rid}/files/output/out/hello.txt"
    assert (await client.get(link(uid, path, exp=int(time.time()) - 1))).status_code == 401


async def test_tampered_sig_401(client, db):
    await upload(client, "a.txt")
    url = await user_link(client, "a.txt")
    sig = dict(parse_qsl(url.partition("?")[2]))["sig"]
    flipped = sig[:-1] + ("0" if sig[-1] != "0" else "1")
    assert (await client.get(changed(url, sig=flipped))).status_code == 401


async def test_tampered_exp_401(client, db):
    await upload(client, "a.txt")
    url = await user_link(client, "a.txt")
    exp = int(dict(parse_qsl(url.partition("?")[2]))["exp"])
    assert (await client.get(changed(url, exp=str(exp + 1000)))).status_code == 401


async def test_link_for_another_path_401(client, db):
    await upload(client, "a.txt")
    await upload(client, "b.txt")
    query = (await user_link(client, "a.txt")).partition("?")[2]
    assert (await client.get(f"/files/b.txt?{query}")).status_code == 401
    rid = await run_with_files(client, db, outputs=("a.txt", "b.txt"))
    query = (await run_link(client, rid, "output", "a.txt")).partition("?")[2]
    assert (await client.get(f"/runs/{rid}/files/output/b.txt?{query}")).status_code == 401
    assert (await client.get(f"/runs/{rid}/files/video/a.txt?{query}")).status_code == 401


async def test_link_moved_to_another_user_401(client, db):
    await upload(client, "a.txt")
    other = await uid_of(client, db, B)
    assert (await client.get(changed(await user_link(client, "a.txt"), uid=str(other)))).status_code == 401


async def test_valid_link_of_another_user_finds_nothing(client, db):
    """A correct signature only names the user: the routes still check what that user owns."""
    await upload(client, "a.txt")
    rid = await run_with_files(client, db)
    other = await uid_of(client, db, B)
    assert (await client.get(link(other, "/files/a.txt"))).status_code == 404
    assert (await client.get(link(other, f"/runs/{rid}/files/output/out/hello.txt"))).status_code == 404


async def test_link_signed_with_another_secret_401(client, db):
    await upload(client, "a.txt")
    uid = await uid_of(client, db)
    assert (await client.get(link(uid, "/files/a.txt", secret="other"))).status_code == 401


@pytest.mark.parametrize(
    "query",
    [
        "sig=",
        "sig",
        "sig=%C3%A9",
        "sig=abc",
        "uid={uid}&exp={exp}&sig=",
        "uid={uid}&exp={exp}&sig=%C3%A9",
        "uid={uid}&sig={sig}",
        "exp={exp}&sig={sig}",
        "uid=not-a-uuid&exp={exp}&sig={sig}",
    ],
)
@pytest.mark.parametrize("target", ["user", "run"])
async def test_malformed_link_401_with_no_fall_through(client, db, query, target):
    await upload(client, "a.txt")
    rid = await run_with_files(client, db)
    uid = await uid_of(client, db)
    path = "/files/a.txt" if target == "user" else f"/runs/{rid}/files/output/out/hello.txt"
    exp = int(time.time()) + 600
    full = query.format(uid=uid, exp=exp, sig=sign(uid, path, exp))
    assert (await client.get(path, headers=A)).status_code == 200  # the header alone signs in
    assert (await client.get(f"{path}?{full}", headers=A)).status_code == 401


async def test_expired_link_does_not_fall_through_to_login(client, db):
    await upload(client, "a.txt")
    uid = await uid_of(client, db)
    url = link(uid, "/files/a.txt", exp=int(time.time()) - 1)
    assert (await client.get(url, headers=A)).status_code == 401
    assert (await client.get(f"{url}&dev_user=a@example.com")).status_code == 401


@pytest.mark.parametrize("uid,exp", [("not-a-uuid", None), (None, "soon")])
async def test_correctly_signed_nonsense_is_401_not_500(client, db, uid, exp):
    await upload(client, "a.txt")
    good = await uid_of(client, db)
    assert (await client.get(link(uid or good, "/files/a.txt", exp=exp))).status_code == 401


async def test_link_for_a_missing_user_401(client, db):
    await upload(client, "a.txt")
    assert (await client.get(link(uuid.uuid4(), "/files/a.txt"))).status_code == 401


async def test_deleted_user_file_behind_a_good_link_404(client, db):
    await upload(client, "a.txt")
    url = await user_link(client, "a.txt")
    assert (await client.delete("/files/a.txt", headers=A)).status_code == 200
    assert (await client.get(url)).status_code == 404


async def test_deleted_run_output_behind_a_good_link_404(client, db):
    rid = await run_with_files(client, db)
    url = await run_link(client, rid, "output", "out/hello.txt")
    assert (await client.delete(f"/runs/{rid}/outputs", headers=A)).status_code == 200
    assert (await client.get(url)).status_code == 404


async def test_unknown_kind_behind_a_good_link_404(client, db):
    rid = await run_with_files(client, db)
    uid = await uid_of(client, db)
    assert (await client.get(link(uid, f"/runs/{rid}/files/secret/out/hello.txt"))).status_code == 404


# -- link routes -------------------------------------------------------------------------------------


async def test_link_routes_need_a_login(client, db):
    await upload(client, "a.txt")
    rid = await run_with_files(client, db)
    assert (await client.post("/files/links", json={"path": "a.txt"})).status_code == 401
    body = {"kind": "output", "path": "out/hello.txt"}
    assert (await client.post(f"/runs/{rid}/files/links", json=body)).status_code == 401


async def test_link_routes_refuse_a_signed_link_as_login(client, db):
    await upload(client, "a.txt")
    query = (await user_link(client, "a.txt")).partition("?")[2]
    assert (await client.post(f"/files/links?{query}", json={"path": "a.txt"})).status_code == 401


async def test_run_link_for_another_users_run_404(client, db):
    rid = await run_with_files(client, db)
    body = {"kind": "output", "path": "out/hello.txt"}
    assert (await client.post(f"/runs/{rid}/files/links", json=body, headers=B)).status_code == 404


@pytest.mark.parametrize(
    "body",
    [
        {"kind": "output", "path": "missing.txt"},
        {"kind": "video", "path": "out/hello.txt"},
        {"kind": "secret", "path": "out/hello.txt"},
        {"kind": "output", "path": "a\x00b.txt"},
    ],
)
async def test_run_link_with_no_row_404(client, db, body):
    rid = await run_with_files(client, db)
    assert (await client.post(f"/runs/{rid}/files/links", json=body, headers=A)).status_code == 404


async def test_user_link_with_no_row_404(client, db):
    await upload(client, "a.txt", headers=B)
    assert (await client.post("/files/links", json={"path": "missing.txt"}, headers=A)).status_code == 404
    assert (await client.post("/files/links", json={"path": "a.txt"}, headers=A)).status_code == 404


async def test_user_link_with_invalid_path_422(client, db):
    assert (await client.post("/files/links", json={"path": "a\x00b.txt"}, headers=A)).status_code == 422


async def test_user_link_with_lone_surrogate_422(client, db):
    # Raw bytes: the client may refuse to encode a lone surrogate before sending.
    headers = {**A, "Content-Type": "application/json"}
    r = await client.post("/files/links", content=b'{"path":"a\\ud800.txt"}', headers=headers)
    assert r.status_code == 422


async def test_run_link_with_lone_surrogate_404(client, db):
    rid = await run_with_files(client, db)
    headers = {**A, "Content-Type": "application/json"}
    body = b'{"kind":"output","path":"a\\ud800.txt"}'
    assert (await client.post(f"/runs/{rid}/files/links", content=body, headers=headers)).status_code == 404


@pytest.mark.parametrize("secret", [None, ""])
async def test_no_secret_means_no_links(client, db, monkeypatch, secret):
    await upload(client, "a.txt")
    rid = await run_with_files(client, db)
    uid = await uid_of(client, db)
    monkeypatch.setattr(settings, "file_link_secret", secret)
    assert (await client.post("/files/links", json={"path": "a.txt"}, headers=A)).status_code == 503
    body = {"kind": "output", "path": "out/hello.txt"}
    assert (await client.post(f"/runs/{rid}/files/links", json=body, headers=A)).status_code == 503
    # Signed with the old secret, and with the empty secret an unset value must not fall back to.
    for key in (SECRET, ""):
        assert (await client.get(link(uid, "/files/a.txt", secret=key), headers=A)).status_code == 401
    assert (await client.get("/files/a.txt", headers=A)).status_code == 200


async def test_file_named_links_still_downloads(client, db):
    await upload(client, "links", b"not a route")
    assert (await client.get("/files/links", headers=A)).content == b"not a route"
    r = await client.get(await user_link(client, "links"))
    assert r.status_code == 200 and r.content == b"not a route"


async def test_run_output_named_links_still_downloads(client, db):
    rid = await run_with_files(client, db, outputs=("links",))
    assert (await client.get(f"/runs/{rid}/files/output/links", headers=A)).content == b"links"
    assert (await client.get(await run_link(client, rid, "output", "links"))).content == b"links"


# -- what a link cannot do ---------------------------------------------------------------------------


async def test_put_and_delete_refuse_a_link(client, db):
    await upload(client, "a.txt", b"kept")
    url = await user_link(client, "a.txt")
    assert (await client.put(url, content=b"changed")).status_code == 401
    assert (await client.delete(url)).status_code == 401
    assert (await client.get("/files/a.txt", headers=A)).content == b"kept"


async def test_other_get_routes_refuse_a_link(client, db):
    rid = await run_with_files(client, db)
    uid = await uid_of(client, db)
    assert (await client.get(link(uid, "/files"))).status_code == 401
    assert (await client.get(link(uid, f"/runs/{rid}/files"))).status_code == 401
    assert (await client.get(link(uid, f"/runs/{rid}"))).status_code == 401


# -- range requests (videos only) --------------------------------------------------------------------


async def video_run(client, db, data: bytes = b"0123456789") -> str:
    uid = await uid_of(client, db)
    run = Run(id=uuid.uuid4(), user_id=uid, status="done")
    db.add(run)
    await db.flush()
    rid = str(run.id)
    await get_storage().put(video_key(rid), _gen(data))
    db.add(RunFile(run_id=run.id, kind="video", path="video.mp4", size_bytes=len(data)))
    db.add(RunFile(run_id=run.id, kind="output", path="o.txt", size_bytes=10))
    await get_storage().put(output_key(rid, "o.txt"), _gen(b"0123456789"))
    await db.commit()
    return rid


async def ranged(client, rid, rng, kind="video", path="video.mp4"):
    url = await run_link(client, rid, kind, path)
    return await client.get(url, headers={"Range": rng} if rng is not None else {})


@pytest.mark.parametrize(
    "rng,body,content_range",
    [
        ("bytes=2-5", b"2345", "bytes 2-5/10"),
        ("bytes=2-", b"23456789", "bytes 2-9/10"),
        ("bytes=-3", b"789", "bytes 7-9/10"),
        ("bytes=2-999", b"23456789", "bytes 2-9/10"),
    ],
)
async def test_video_range_answers_206(client, db, rng, body, content_range):
    rid = await video_run(client, db)
    r = await ranged(client, rid, rng)
    assert r.status_code == 206, r.text
    assert r.content == body
    assert r.headers["content-range"] == content_range
    assert r.headers["content-length"] == str(len(body))
    assert r.headers["accept-ranges"] == "bytes"


@pytest.mark.parametrize("rng", ["bytes=10-", "bytes=5-2", "bytes=abc", "bytes=-0", "bytes=-"])
async def test_video_bad_range_is_416(client, db, rng):
    rid = await video_run(client, db)
    r = await ranged(client, rid, rng)
    assert r.status_code == 416
    assert r.headers["content-range"] == "bytes */10"


async def test_video_without_range_is_200_with_accept_ranges(client, db):
    rid = await video_run(client, db)
    r = await ranged(client, rid, None)
    assert r.status_code == 200
    assert r.content == b"0123456789"
    assert r.headers["accept-ranges"] == "bytes"
    assert r.headers["content-length"] == "10"


@pytest.mark.parametrize("rng", ["bytes=0-1,3-4", "items=0-1"])
async def test_video_multi_range_and_other_unit_are_ignored(client, db, rng):
    rid = await video_run(client, db)
    r = await ranged(client, rid, rng)
    assert r.status_code == 200
    assert r.content == b"0123456789"


async def test_empty_video_range_is_416_and_no_header_is_200(client, db):
    rid = await video_run(client, db, b"")
    r = await ranged(client, rid, "bytes=0-")
    assert r.status_code == 416
    assert r.headers["content-range"] == "bytes */0"
    r = await ranged(client, rid, None)
    assert r.status_code == 200
    assert r.content == b""


async def test_output_ignores_range(client, db):
    rid = await video_run(client, db)
    r = await ranged(client, rid, "bytes=2-5", kind="output", path="o.txt")
    assert r.status_code == 200
    assert r.content == b"0123456789"
    assert "accept-ranges" not in r.headers


@pytest.mark.parametrize("rng", ["bytes=" + "9" * 5000 + "-", "bytes=0-" + "9" * 5000, "bytes=-" + "9" * 5000])
async def test_video_huge_digit_range_is_416(client, db, rng):
    rid = await video_run(client, db)
    r = await ranged(client, rid, rng)
    assert r.status_code == 416
    assert r.headers["content-range"] == "bytes */10"
