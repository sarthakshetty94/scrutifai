"""User files API: uploads, replacements and races, the file and folder check, and deleting run outputs. The storage
quota is the hosted add-on's (hosted/tests/api/test_files_quota.py)."""

import asyncio
import uuid
from pathlib import Path

import httpx
import pytest
import pytest_asyncio
from sqlalchemy import select
from sqlalchemy.ext.asyncio import async_sessionmaker, create_async_engine

from core.settings import settings
from core.extensions import ext
from core.storage import get_storage, output_key, video_key
from core.storage.local import LocalStorage
from db.models import Run, RunFile, User, UserFile
from db.session import get_db

pytestmark = pytest.mark.no_auto_plan  # dev users are on the free allowance here

A = {"X-Dev-User": "a@example.com"}
B = {"X-Dev-User": "b@example.com"}


@pytest.fixture(autouse=True)
def _settings(monkeypatch, tmp_path):
    monkeypatch.setattr(settings, "dev_auth", True)
    monkeypatch.setattr(settings, "storage_dir", str(tmp_path / "storage"))


@pytest_asyncio.fixture
async def racing(db):
    """A client whose requests each get their own session, so two can be in flight at once."""
    from api.main import app

    engine = create_async_engine(settings.test_database_url)
    maker = async_sessionmaker(engine, expire_on_commit=False)

    async def _get_db():
        async with maker() as session:
            yield session

    app.dependency_overrides[get_db] = _get_db
    async with httpx.AsyncClient(transport=httpx.ASGITransport(app=app), base_url="http://test") as c:
        yield c
    app.dependency_overrides.clear()
    await engine.dispose()


async def _race(client, monkeypatch, held: tuple[str, bytes], other: tuple[str, bytes]):
    """Upload `held` and keep it inside storage `put`, its bytes written but not yet published, until `other` has
    finished. Returns both responses."""
    real = LocalStorage.put
    written, release = asyncio.Event(), asyncio.Event()

    async def put(self, key, data):
        n = await real(self, key, data)
        if not written.is_set():
            written.set()
            await release.wait()
        return n

    monkeypatch.setattr(LocalStorage, "put", put)
    first = asyncio.create_task(client.put(f"/files/{held[0]}", content=held[1], headers=A))
    await asyncio.wait_for(written.wait(), 5)
    try:
        second = await client.put(f"/files/{other[0]}", content=other[1], headers=A)
    finally:
        release.set()
    return await asyncio.wait_for(first, 5), second


async def _uid(client, db, headers=A) -> uuid.UUID:
    assert (await client.get("/files", headers=headers)).status_code == 200
    email = headers["X-Dev-User"]
    return (await db.execute(select(User.id).where(User.email == email))).scalar_one()


async def _rows(db) -> list[UserFile]:
    return (await db.execute(select(UserFile).execution_options(populate_existing=True))).scalars().all()


def _stored(tmp_path) -> list[str]:
    """Every stored object, in-flight temp files included."""
    root = Path(settings.storage_dir)
    return sorted(p.relative_to(root).as_posix() for p in root.rglob("*") if p.is_file()) if root.exists() else []


async def _gen(*chunks):
    for c in chunks:
        yield c


async def _ended_run_with_outputs(db, uid) -> str:
    run = Run(id=uuid.uuid4(), user_id=uid, status="done")
    db.add(run)
    await db.flush()
    rid = str(run.id)
    storage = get_storage()
    await storage.put(output_key(rid, "out/a.txt"), _gen(b"x" * 30))
    await storage.put(video_key(rid), _gen(b"v" * 500))
    db.add_all(
        [
            RunFile(run_id=run.id, kind="output", path="out/a.txt", size_bytes=30),
            RunFile(run_id=run.id, kind="video", path="video.mp4", size_bytes=500),
        ]
    )
    await db.commit()
    return rid


async def test_put_get_delete_roundtrip(client, db, tmp_path):
    r = await client.put("/files/docs/note.txt", content=b"hello", headers=A)
    assert r.status_code == 200, r.text
    assert r.json()["size_bytes"] == 5
    r = await client.get("/files/docs/note.txt", headers=A)
    assert r.status_code == 200 and r.content == b"hello"
    assert r.headers["content-disposition"].startswith("attachment")
    assert (await client.get("/files/docs/note.txt", headers=B)).status_code == 404

    # overwrite replaces the row, not adds one
    assert (await client.put("/files/docs/note.txt", content=b"hi", headers=A)).status_code == 200
    [row] = await _rows(db)
    assert row.size_bytes == 2

    for bad in ("docs/%2E%2E/x", "docs/", "a:b", "CON.txt"):
        assert (await client.put(f"/files/{bad}", content=b"x", headers=A)).status_code == 422, bad
    # a file cannot also be a folder
    assert (await client.put("/files/docs/note.txt/inner", content=b"x", headers=A)).status_code == 409
    assert (await client.put("/files/docs", content=b"x", headers=A)).status_code == 409

    assert (await client.delete("/files/docs/note.txt", headers=A)).status_code == 200
    assert (await client.get("/files/docs/note.txt", headers=A)).status_code == 404
    assert (await client.delete("/files/docs/note.txt", headers=A)).status_code == 404
    assert await _rows(db) == []
    assert _stored(tmp_path) == []


async def test_concurrent_replacements_row_matches_bytes(racing, db, tmp_path, monkeypatch):
    assert (await racing.put("/files/a.txt", content=b"old", headers=A)).status_code == 200
    late, other = await _race(racing, monkeypatch, ("a.txt", b"l" * 5), ("a.txt", b"e" * 7))
    assert (late.status_code, other.status_code) == (200, 200)

    body = (await racing.get("/files/a.txt", headers=A)).content
    [row] = await _rows(db)
    assert row.size_bytes == len(body)
    assert body == b"l" * 5  # the last to publish wins
    assert _stored(tmp_path) == [row.object_key]


@pytest.mark.parametrize("held, other", [("a", "a/b"), ("a/b", "a")])
async def test_file_and_folder_race_one_conflicts(racing, db, tmp_path, monkeypatch, held, other):
    await _uid(racing, db)
    late, won = await _race(racing, monkeypatch, (held, b"late"), (other, b"won"))
    assert (late.status_code, won.status_code) == (409, 200)

    r = await racing.get(f"/files/{other}", headers=A)
    assert (r.status_code, r.content) == (200, b"won")
    [row] = await _rows(db)
    assert row.path == other
    assert _stored(tmp_path) == [row.object_key]


async def test_previous_object_deleted_after_replacement(client, db, tmp_path):
    assert (await client.put("/files/a.txt", content=b"old", headers=A)).status_code == 200
    [first] = _stored(tmp_path)
    assert (await client.put("/files/a.txt", content=b"new!", headers=A)).status_code == 200
    [row] = await _rows(db)
    assert _stored(tmp_path) == [row.object_key]
    assert row.object_key != first
    assert row.object_key.startswith(f"users/{row.user_id}/blobs/")


async def test_file_deleted_right_after_replacement_still_reports_what_was_stored(racing, db, tmp_path, monkeypatch):
    assert (await racing.put("/files/a.txt", content=b"old", headers=A)).status_code == 200
    real = LocalStorage.delete_prefix
    dropped, release = asyncio.Event(), asyncio.Event()

    async def delete_prefix(self, prefix):
        await real(self, prefix)
        if not dropped.is_set():
            dropped.set()
            await release.wait()

    monkeypatch.setattr(LocalStorage, "delete_prefix", delete_prefix)
    replacing = asyncio.create_task(racing.put("/files/a.txt", content=b"new!", headers=A))
    await asyncio.wait_for(dropped.wait(), 5)  # published, and held in the drop of the previous object
    try:
        assert (await racing.delete("/files/a.txt", headers=A)).status_code == 200
    finally:
        release.set()

    r = await asyncio.wait_for(replacing, 5)
    assert r.status_code == 200, r.text
    assert (r.json()["path"], r.json()["size_bytes"]) == ("a.txt", 4)
    assert await _rows(db) == [] and _stored(tmp_path) == []


async def test_failed_delete_of_previous_object_still_succeeds(client, db, tmp_path, monkeypatch):
    assert (await client.put("/files/a.txt", content=b"old", headers=A)).status_code == 200
    [first] = _stored(tmp_path)

    async def boom(self, prefix):
        raise OSError("storage is down")

    monkeypatch.setattr(LocalStorage, "delete_prefix", boom)
    r = await client.put("/files/a.txt", content=b"new!", headers=A)
    assert r.status_code == 200, r.text
    assert (await client.get("/files/a.txt", headers=A)).content == b"new!"
    [row] = await _rows(db)
    assert row.object_key != first


async def test_error_under_lock_keeps_old_file_and_drops_new_object(client, db, tmp_path, monkeypatch):
    assert (await client.put("/files/a.txt", content=b"old", headers=A)).status_code == 200
    real = ext.storage.remaining
    calls = []

    async def fake(db_, user_id, **kw):
        calls.append(kw)
        if len(calls) == 2:
            raise RuntimeError("database went away")
        return await real(db_, user_id, **kw)

    monkeypatch.setattr(ext.storage, "remaining", fake)
    with pytest.raises(RuntimeError):
        await client.put("/files/a.txt", content=b"new!", headers=A)

    assert (await client.get("/files/a.txt", headers=A)).content == b"old"
    [row] = await _rows(db)
    assert row.size_bytes == 3
    assert _stored(tmp_path) == [row.object_key]


async def test_file_from_before_migration_works(client, db, tmp_path):
    uid = await _uid(client, db)
    legacy = f"users/{uid}/files/old.txt"
    await get_storage().put(legacy, _gen(b"legacy"))
    db.add(UserFile(user_id=uid, path="old.txt", object_key=legacy, size_bytes=6))
    await db.commit()

    r = await client.get("/files/old.txt", headers=A)
    assert (r.status_code, r.content) == (200, b"legacy")

    assert (await client.put("/files/old.txt", content=b"newer", headers=A)).status_code == 200
    assert (await client.get("/files/old.txt", headers=A)).content == b"newer"
    [row] = await _rows(db)
    assert row.object_key != legacy
    assert _stored(tmp_path) == [row.object_key]

    assert (await client.delete("/files/old.txt", headers=A)).status_code == 200
    assert _stored(tmp_path) == []

    # a legacy file deleted without being replaced loses its object too
    await get_storage().put(legacy, _gen(b"legacy"))
    db.add(UserFile(user_id=uid, path="old.txt", object_key=legacy, size_bytes=6))
    await db.commit()
    assert (await client.delete("/files/old.txt", headers=A)).status_code == 200
    assert await _rows(db) == [] and _stored(tmp_path) == []


async def test_missing_length_411(client, db, tmp_path):
    r = await client.put("/files/chunked.bin", content=_gen(b"abc"), headers=A)
    assert "content-length" not in r.request.headers
    assert r.status_code == 411
    assert await _rows(db) == [] and _stored(tmp_path) == []


async def test_non_ascii_content_length_400(client, db, tmp_path):
    # headers arrive latin-1 decoded: b"\xb2" is "²" (superscript two), which str.isdigit() accepts but int() refuses
    r = await client.put("/files/x.bin", content=b"abc", headers={**A, "Content-Length": b"\xb2"})
    assert r.request.headers.get_list("content-length") == ["\xb2"]
    assert r.status_code == 400, r.text
    assert await _rows(db) == [] and _stored(tmp_path) == []


async def test_storage_plan_routes_are_gone(client, db):
    await _uid(client, db)
    assert (await client.post("/storage/plan", json={"units": 1, "start_now": True}, headers=A)).status_code in (404, 405)


async def test_previews_do_not_use_quota_and_go_with_the_outputs(client, db, tmp_path):
    from core.storage import preview_key

    uid = await _uid(client, db)
    rid = await _ended_run_with_outputs(db, uid)
    await get_storage().put(preview_key(rid, "out/a.txt/thumb.png"), _gen(b"p" * 70))
    db.add(RunFile(run_id=uuid.UUID(rid), kind="preview", path="out/a.txt/thumb.png", size_bytes=70))
    await db.commit()
    assert (await client.get("/files", headers=A)).json()["used"] == 30

    assert (await client.delete(f"/runs/{rid}/outputs", headers=A)).status_code == 200
    kinds = (await db.execute(select(RunFile.kind).where(RunFile.run_id == uuid.UUID(rid)))).scalars().all()
    assert kinds == ["video"]
    assert _stored(tmp_path) == [f"runs/{rid}/video.mp4"]


async def test_delete_outputs_frees_quota(client, db, tmp_path):
    uid = await _uid(client, db)
    rid = await _ended_run_with_outputs(db, uid)
    assert (await client.get("/files", headers=A)).json()["used"] == 30
    assert (await client.delete(f"/runs/{rid}/outputs", headers=B)).status_code == 404

    r = await client.delete(f"/runs/{rid}/outputs", headers=A)
    assert r.status_code == 200, r.text
    assert (await client.get("/files", headers=A)).json()["used"] == 0
    kinds = (await db.execute(select(RunFile.kind).where(RunFile.run_id == uuid.UUID(rid)))).scalars().all()
    assert kinds == ["video"]
    assert _stored(tmp_path) == [f"runs/{rid}/video.mp4"]

    # a live run keeps its outputs
    live = Run(id=uuid.uuid4(), user_id=uid, status="running")
    db.add(live)
    await db.commit()
    assert (await client.delete(f"/runs/{live.id}/outputs", headers=A)).status_code == 409
