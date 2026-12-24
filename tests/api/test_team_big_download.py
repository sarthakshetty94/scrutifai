"""A live file over the exec's cap downloads with one click (docs/superpowers/plans/ws-p-report.md): api/teams.py
download_file serves a current copy, or asks the keeping computer's host for a copy of that one file (SaveFile), waits
for it and serves it; an old host, a host error and the time limit are clear errors; a whole Save files now going at
the same time keeps its state; files sent between agents stay capped."""

import asyncio
import uuid
from datetime import datetime, timezone

import pytest
from fastapi import HTTPException
from sqlalchemy import func, insert, select, update
from sqlalchemy.ext.asyncio import create_async_engine

from api import teams as teams_mod
from core.hostproto import Reply, RunExec, SaveFile
from core.settings import settings
from core.storage import get_storage, live_copy_key
from db.models import Run, RunEvent, RunFile
from tests.api.test_mcp import _settings, hub  # noqa: F401  (fixtures)
from tests.api.test_team_save_now import _copy, _event, _ids
from tests.api.test_teams_v2 import H, _FilesHub, _feed, _new, _running, _teams_on, _use  # noqa: F401

pytestmark = pytest.mark.usefixtures("_teams_on")

BIG = "/home/agent/team/final/PREVIEW_first_cut_with_sound.mp4"
REL = "team/final/PREVIEW_first_cut_with_sound.mp4"
DATA = b"0123456789"


@pytest.fixture(autouse=True)
def _small(monkeypatch):
    monkeypatch.setattr(teams_mod, "DOWNLOAD_MAX", 5)
    monkeypatch.setattr(teams_mod, "COPY_POLL_S", 0.02)


async def _chunks(data):
    yield data


def _rel(path: str) -> str:
    return "team/" + path[len("/home/agent/team/"):] if path.startswith("/home/agent/team/") else path[len("/home/agent/output/"):]


class _CopyHub(_FilesHub):
    """A computer whose host copies one file when asked (SaveFile), as host_agent/supervisor.py save_file does: a moment
    later its live_copy row and file are in (the row's created_at the database's now, as api/hosts.py sets it), then a
    `file_saved` event. mode "copy"; "error" (file_saved with an error, no copy); "silent" (never answers); "old" (a
    host from before SaveFile: "bad message")."""

    def __init__(self, files, mode="copy", delay=0.1):
        super().__init__(files)
        self.mode = mode
        self.delay = delay
        self.tasks: list[asyncio.Task] = []

    async def command(self, host_name, msg, timeout=None):
        if not isinstance(msg, SaveFile):
            return await super().command(host_name, msg, timeout)
        self.commands.append(msg)
        if self.mode == "old":
            return Reply(req_id=msg.req_id, ok=False, error="bad message")
        if self.mode != "silent":
            self.tasks.append(asyncio.get_running_loop().create_task(self._host(msg)))
        return Reply(req_id=msg.req_id, ok=True)

    async def _host(self, msg):
        await asyncio.sleep(self.delay)
        rid, rel = uuid.UUID(msg.run_id), _rel(msg.path)
        engine = create_async_engine(settings.test_database_url)
        try:
            if self.mode == "copy":
                data = self.files[msg.path]
                await get_storage().put(live_copy_key(msg.run_id, rel), _chunks(data))
                payload = {"path": rel, "bytes": len(data)}
            else:
                payload = {"path": rel, "error": "the file is not there, or is not a plain file (a link or a folder)"}
            async with engine.begin() as conn:
                if self.mode == "copy":
                    where = (RunFile.run_id == rid, RunFile.kind == "live_copy", RunFile.path == rel)
                    if (await conn.execute(select(RunFile.id).where(*where))).scalar_one_or_none() is None:
                        await conn.execute(insert(RunFile).values(id=uuid.uuid4(), run_id=rid, kind="live_copy", path=rel, size_bytes=len(data)))
                    else:
                        await conn.execute(update(RunFile).where(*where).values(size_bytes=len(data), created_at=func.now()))
            async with engine.begin() as conn:  # after the upload, as the host sends it
                await conn.execute(insert(RunEvent).values(run_id=rid, kind="file_saved", payload=payload))
        finally:
            await engine.dispose()


async def _live(client, db, workers=0):
    team = await _new(client, db, workers=workers)
    await _running(db, team["id"])
    return team, _ids(team)


async def _get(client, team, path=BIG, label="Lead"):
    return await client.get(f"/teams/{team['id']}/files/download", params={"label": label, "path": path}, headers=H)


async def _events(db, kind):
    rows = (await db.execute(select(RunEvent).where(RunEvent.kind == kind))).scalars().all()
    await db.commit()
    return rows


async def test_a_big_live_file_with_no_copy_is_copied_on_the_way_and_served(client, db, hub):
    team, ids = await _live(client, db)
    fake = _use(_CopyHub({BIG: DATA}))
    r = await _get(client, team)
    assert r.status_code == 200, r.text
    assert r.content == DATA and r.headers["content-disposition"].startswith("attachment")
    [ask] = fake.sent(SaveFile)
    assert (ask.run_id, ask.path) == (str(ids["Lead"]), BIG)  # the Lead keeps the shared folder: one file asked for
    [row] = (await db.execute(select(RunFile).where(RunFile.kind == "live_copy"))).scalars().all()
    assert (row.run_id, row.path, row.size_bytes) == (ids["Lead"], REL, len(DATA))
    # A one-file copy is not a Save files now: the feed says nothing about a whole copy, and the owner can still press it.
    assert await _events(db, "files_saving") == [] and await _events(db, "files_saved") == []
    [lead] = (await _feed(client, team["id"]))["members"]
    assert lead["copy"] is None
    assert (await client.post(f"/teams/{team['id']}/save-now", headers=H)).status_code == 200


async def test_a_current_copy_is_reused(client, db, hub):
    team, ids = await _live(client, db)
    fake = _use(_CopyHub({BIG: DATA}))
    await _copy(db, ids["Lead"], REL, DATA)  # stored now, after the file's mtime (2025), and the same size
    r = await _get(client, team)
    assert r.status_code == 200 and r.content == DATA
    assert fake.sent(SaveFile) == []


async def test_a_stale_copy_is_refreshed(client, db, hub):
    team, ids = await _live(client, db)
    out = "/home/agent/output/clip.mp4"
    fake = _use(_CopyHub({BIG: DATA, out: b"abcdefghijkl"}))
    await _copy(db, ids["Lead"], REL, b"OLD-OLD-OL")  # the same size, but stored before the file last changed
    await db.execute(update(RunFile).where(RunFile.path == REL).values(created_at=datetime(2025, 1, 1, tzinfo=timezone.utc)))
    await _copy(db, ids["Lead"], "clip.mp4", b"short")  # stored after, but another size: the file has changed since
    await db.commit()
    r = await _get(client, team)
    assert r.status_code == 200 and r.content == DATA
    r = await _get(client, team, out)
    assert r.status_code == 200 and r.content == b"abcdefghijkl"
    assert [(m.run_id, m.path) for m in fake.sent(SaveFile)] == [(str(ids["Lead"]), BIG), (str(ids["Lead"]), out)]
    rows = {p: n for p, n in await db.execute(select(RunFile.path, RunFile.size_bytes).where(RunFile.kind == "live_copy"))}
    assert rows == {REL: len(DATA), "clip.mp4": 12}


async def test_a_workers_big_output_is_copied_by_that_workers_host(client, db, hub):
    team, ids = await _live(client, db, workers=1)
    out = "/home/agent/output/w1.bin"
    fake = _use(_CopyHub({out: DATA}))
    r = await _get(client, team, out, label="W1")
    assert r.status_code == 200 and r.content == DATA
    [ask] = fake.sent(SaveFile)
    assert (ask.run_id, ask.path) == (str(ids["W1"]), out)


async def test_an_old_host_says_it_needs_a_rebuild(client, db, hub):
    team, _ = await _live(client, db)
    _use(_CopyHub({BIG: DATA}, mode="old"))
    r = await _get(client, team)
    assert r.status_code == 502 and "rebuild" in r.json()["detail"]


async def test_a_host_error_is_said(client, db, hub):
    team, _ = await _live(client, db)
    _use(_CopyHub({BIG: DATA}, mode="error"))
    r = await _get(client, team)
    assert r.status_code == 502 and "not a plain file" in r.json()["detail"]


async def test_the_wait_has_a_time_limit(client, db, hub, monkeypatch):
    monkeypatch.setattr(teams_mod, "COPY_WAIT_S", 0.3)
    team, _ = await _live(client, db)
    fake = _use(_CopyHub({BIG: DATA}, mode="silent"))
    r = await _get(client, team)
    assert r.status_code == 504 and "too long" in r.json()["detail"]
    assert len(fake.sent(SaveFile)) == 1


def test_the_time_limit_grows_with_the_size():
    assert teams_mod.copy_wait_s(0) == teams_mod.COPY_WAIT_S
    assert teams_mod.copy_wait_s(33 * 1024 * 1024) == teams_mod.COPY_WAIT_S + 33
    assert teams_mod.copy_wait_s(10**13) == teams_mod.COPY_STALE_S


async def test_the_wait_stops_when_the_client_goes(client, db, hub):
    team, ids = await _live(client, db)
    fake = _use(_CopyHub({BIG: DATA}, mode="silent"))
    lead = await db.get(Run, ids["Lead"])
    await db.commit()

    class _Gone:
        async def is_disconnected(self):
            return True

    with pytest.raises(HTTPException) as e:
        await teams_mod.fresh_copy(_Gone(), db, fake, lead, BIG, REL, len(DATA), 1766145600.5)
    assert e.value.status_code == 499
    assert len(fake.sent(SaveFile)) == 1


async def test_a_whole_save_going_keeps_its_state(client, db, hub):
    team, ids = await _live(client, db)
    fake = _use(_CopyHub({BIG: DATA}))
    await _event(db, ids["Lead"], "files_saving")  # the owner pressed Save files now: the Lead's copy is going
    r = await _get(client, team)
    assert r.status_code == 200 and r.content == DATA
    assert len(fake.sent(SaveFile)) == 1
    [lead] = (await _feed(client, team["id"]))["members"]
    assert lead["copy"]["state"] == "saving"  # not "saved": the one file is not the whole copy
    assert len(await _events(db, "files_saving")) == 1 and await _events(db, "files_saved") == []
    r = await client.post(f"/teams/{team['id']}/save-now", headers=H)
    assert r.status_code == 409 and "still going" in r.json()["detail"]


async def test_big_files_sent_between_agents_stay_capped_with_a_true_message(client, db, hub):
    team, _ = await _live(client, db)
    sent = "/home/agent/files/from-W1/big.bin"
    fake = _use(_CopyHub({sent: DATA}))
    r = await _get(client, team, sent)
    assert r.status_code == 413
    assert "/home/agent/files" in r.json()["detail"] and "Save files now" not in r.json()["detail"]
    assert fake.sent(SaveFile) == []


async def test_small_live_files_keep_the_exec_path(client, db, hub):
    team, _ = await _live(client, db)
    fake = _use(_CopyHub({"/home/agent/team/a.txt": b"abc"}))
    r = await _get(client, team, "/home/agent/team/a.txt")
    assert r.status_code == 200 and r.content == b"abc"
    assert fake.sent(SaveFile) == [] and any("dd if=" in m.command for m in fake.sent(RunExec))


async def test_a_second_upload_of_a_copy_restamps_it(client, db, hub, monkeypatch):
    monkeypatch.setattr(settings, "host_tokens", {"h1": "tok-h1"})
    team, ids = await _live(client, db)
    url = f"/hosts/runs/{ids['Lead']}/files/live_copy/{REL}"
    assert (await client.put(url, content=b"one", headers={"X-Host-Token": "tok-h1"})).status_code == 201
    first = (await db.execute(select(RunFile.created_at).where(RunFile.path == REL))).scalar_one()
    await db.commit()
    await asyncio.sleep(0.01)
    assert (await client.put(url, content=b"two!", headers={"X-Host-Token": "tok-h1"})).status_code == 201
    row = (await db.execute(select(RunFile).where(RunFile.path == REL))).scalar_one()
    assert row.size_bytes == 4 and row.created_at > first  # a later copy counts as stored after the file's change


def test_the_big_answer_carries_size_and_mtime():
    assert teams_mod._big("BIG 32961879 1766145600.5") == (32961879, 1766145600.5)
    assert teams_mod._big("BIG 32961879") == (32961879, None)
    cmd = teams_mod._stat_command(BIG, "/tmp/x")
    assert "find \"$f\" -maxdepth 0 -printf %T@" in cmd and "exit 5" in cmd
