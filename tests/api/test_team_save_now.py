"""Save files now and whole files while a team is live (docs/superpowers/plans/ws-j-report.md): the owner's
POST /teams/{id}/save-now asks each running computer's host for a `live_copy` of the files its stop would save; while
live, zips, a computer's files, results and big single files come from that copy; saved files have no size cap; the
stop drops the copies; and the note Claude Code gets once added files are in."""

import io
import uuid
import zipfile
from datetime import datetime, timedelta, timezone
from types import SimpleNamespace

import pytest
from sqlalchemy import select, update

from api import teams as teams_mod
from api.hosts import hub as host_hub
from api.routes.mcp import take_owner_messages
from core.hostproto import Reply, RunEventMsg, RunExec, SaveFiles
from core.settings import settings
from core.storage import get_storage, live_copy_key, output_key
from db.models import Host, Run, RunEvent, RunFile, Team
from tests.api.test_mcp import FakeHub, _settings, _token, hub  # noqa: F401  (fixtures)
from tests.api.test_teams_v2 import H, _FilesHub, _feed, _new, _running, _teams_on, _use  # noqa: F401

pytestmark = pytest.mark.usefixtures("_teams_on")


async def _chunks(data):
    yield data


def _ids(team):
    return {m["label"]: uuid.UUID(m["run_id"]) for m in team["members"]}


async def _copy(db, run_id, path, data: bytes):
    """What the host's Save now upload leaves: a live_copy row and its file."""
    db.add(RunFile(run_id=run_id, kind="live_copy", path=path, size_bytes=len(data)))
    await db.commit()
    await get_storage().put(live_copy_key(str(run_id), path), _chunks(data))


async def _output(db, run_id, path, data: bytes):
    db.add(RunFile(run_id=run_id, kind="output", path=path, size_bytes=len(data)))
    await db.commit()
    await get_storage().put(output_key(str(run_id), path), _chunks(data))


async def _event(db, run_id, kind, payload=None, ts=None):
    ev = RunEvent(run_id=run_id, kind=kind, payload=payload or {})
    if ts is not None:
        ev.ts = ts
    db.add(ev)
    await db.commit()


async def _link(client, team, body):
    return await client.post(f"/teams/{team['id']}/links", json=body, headers=H)


async def _zip(client, team, scope):
    r = await _link(client, team, {"kind": "zip", "scope": scope})
    assert r.status_code == 200, r.text
    r = await client.get(r.json()["url"])
    assert r.status_code == 200, r.text
    return zipfile.ZipFile(io.BytesIO(r.content))


# -- POST /teams/{id}/save-now ---------------------------------------------------------------------


async def test_save_now_asks_each_running_computer_and_the_feed_says_saving(client, db, hub):
    team = await _new(client, db, workers=1)
    await _running(db, team["id"])
    ids = _ids(team)
    r = await client.post(f"/teams/{team['id']}/save-now", headers=H)
    assert r.status_code == 200, r.text
    assert r.json() == {"saving": ["Lead", "W1"], "failed": {}}
    assert sorted(m.run_id for m in hub.sent(SaveFiles)) == sorted(str(i) for i in ids.values())
    by = {m["label"]: m for m in (await _feed(client, team["id"]))["members"]}
    assert by["Lead"]["copy"]["state"] == "saving" and by["W1"]["copy"]["state"] == "saving"
    r = await client.post(f"/teams/{team['id']}/save-now", headers=H)
    assert r.status_code == 409 and "still going" in r.json()["detail"]


async def test_save_now_is_the_signed_in_owner_only_and_live_only(client, db, hub):
    team = await _new(client, db)
    await _running(db, team["id"])
    _, auth = await _token(db, "a@example.com")
    assert (await client.post(f"/teams/{team['id']}/save-now", headers=auth)).status_code == 401  # an agent's token
    other = {"X-Dev-User": "b@example.com"}
    assert (await client.post(f"/teams/{team['id']}/save-now", headers=other)).status_code == 404
    await db.execute(update(Team).where(Team.id == uuid.UUID(team["id"])).values(stopped_at=datetime.now(timezone.utc)))
    await db.commit()
    r = await client.post(f"/teams/{team['id']}/save-now", headers=H)
    assert r.status_code == 409 and "stopped" in r.json()["detail"]
    assert hub.sent(SaveFiles) == []


async def test_save_now_with_nothing_running_is_409(client, db, hub):
    team = await _new(client, db)  # the Lead is still starting
    r = await client.post(f"/teams/{team['id']}/save-now", headers=H)
    assert r.status_code == 409


class _OldHub(FakeHub):
    """A host agent from before Save now: it cannot parse the message."""

    async def command(self, host_name, msg, timeout=None):
        if isinstance(msg, SaveFiles):
            self.commands.append(msg)
            return Reply(req_id=msg.req_id, ok=False, error="bad message")
        return await super().command(host_name, msg, timeout)


async def test_save_now_on_a_host_agent_too_old_says_it_needs_a_rebuild(client, db, hub):
    team = await _new(client, db)
    await _running(db, team["id"])
    _use(_OldHub())
    r = await client.post(f"/teams/{team['id']}/save-now", headers=H)
    assert r.status_code == 502 and "rebuild" in r.json()["detail"]
    [lead] = (await _feed(client, team["id"]))["members"]
    assert lead["copy"] is None


async def test_save_now_replaces_the_old_copy(client, db, hub):
    team = await _new(client, db)
    await _running(db, team["id"])
    lead = _ids(team)["Lead"]
    await _copy(db, lead, "old.txt", b"old")
    await _event(db, lead, "files_saved", {"files": 1, "bytes": 3, "skipped": 0, "stopped": False})
    r = await client.post(f"/teams/{team['id']}/save-now", headers=H)
    assert r.status_code == 200, r.text
    assert (await db.execute(select(RunFile).where(RunFile.run_id == lead, RunFile.kind == "live_copy"))).scalars().all() == []
    assert await get_storage().list(f"runs/{lead}/live-copy/") == []


async def test_copy_states_saved_failed_and_stale(client, db, hub):
    team = await _new(client, db, workers=1)
    await _running(db, team["id"])
    ids = _ids(team)
    await _event(db, ids["Lead"], "files_saving")
    await _event(db, ids["Lead"], "files_saved", {"files": 3, "bytes": 30, "skipped": 1, "stopped": False})
    old = datetime.now(timezone.utc) - timedelta(seconds=teams_mod.COPY_STALE_S + 60)
    await _event(db, ids["W1"], "files_saving", ts=old)
    by = {m["label"]: m for m in (await _feed(client, team["id"]))["members"]}
    assert by["Lead"]["copy"]["state"] == "saved"
    assert (by["Lead"]["copy"]["files"], by["Lead"]["copy"]["bytes"], by["Lead"]["copy"]["skipped"]) == (3, 30, 1)
    assert by["W1"]["copy"]["state"] == "failed"  # never answered: Save now works again
    assert (await client.post(f"/teams/{team['id']}/save-now", headers=H)).status_code == 200
    await _event(db, ids["W1"], "files_saved", {"files": 0, "bytes": 0, "skipped": 0, "stopped": False, "error": "boom"})
    by = {m["label"]: m for m in (await _feed(client, team["id"]))["members"]}
    assert by["W1"]["copy"]["state"] == "failed" and by["W1"]["copy"]["error"] == "boom"


async def test_host_uploads_the_copy_apart_from_the_outputs(client, db, hub, monkeypatch):
    monkeypatch.setattr(settings, "host_tokens", {"h1": "tok-h1"})
    team = await _new(client, db)
    await _running(db, team["id"])
    lead = _ids(team)["Lead"]
    r = await client.put(f"/hosts/runs/{lead}/files/live_copy/team/final/car.png", content=b"car", headers={"X-Host-Token": "tok-h1"})
    assert r.status_code == 201, r.text
    [row] = (await db.execute(select(RunFile).where(RunFile.run_id == lead))).scalars().all()
    assert (row.kind, row.path, row.size_bytes) == ("live_copy", "team/final/car.png", 3)
    assert await get_storage().list(output_key(str(lead), "")) == []
    assert await get_storage().list(f"runs/{lead}/live-copy/") == [(live_copy_key(str(lead), "team/final/car.png"), 3)]


# -- reading the copy while live -------------------------------------------------------------------


async def _copied_team(client, db):
    team = await _new(client, db, workers=1)
    await _running(db, team["id"])
    ids = _ids(team)
    await _copy(db, ids["Lead"], "team/final/car.png", b"car")
    await _copy(db, ids["Lead"], "team/renders/f1.png", b"png1")
    await _copy(db, ids["Lead"], "team/.~lock.x#", b"l")
    await _copy(db, ids["Lead"], "report.md", b"report")
    await _copy(db, ids["W1"], "w1.txt", b"w1")
    return team, ids


async def test_zips_wait_for_a_copy_while_live(client, db, hub):
    team = await _new(client, db)
    await _running(db, team["id"])
    for scope in ("all", "Lead", "results"):
        r = await _link(client, team, {"kind": "zip", "scope": scope})
        assert r.status_code == 409 and "Save files now" in r.json()["detail"], scope


async def test_live_zips_come_from_the_copy(client, db, hub):
    team, ids = await _copied_team(client, db)
    z = await _zip(client, team, "all")
    assert sorted(z.namelist()) == ["Lead/report.md", "Lead/team/final/car.png", "Lead/team/renders/f1.png", "W1/w1.txt"]
    assert z.read("W1/w1.txt") == b"w1"
    assert (await _zip(client, team, "W1")).namelist() == ["w1.txt"]
    assert (await _zip(client, team, "Lead/team/renders")).namelist() == ["f1.png"]
    z = await _zip(client, team, "results")  # nothing delivered: the Lead's team/final/
    assert z.namelist() == ["car.png"] and z.read("car.png") == b"car"


async def test_a_member_zip_needs_that_members_copy(client, db, hub):
    team = await _new(client, db, workers=1)
    await _running(db, team["id"])
    await _copy(db, _ids(team)["Lead"], "a.txt", b"a")
    assert (await _link(client, team, {"kind": "zip", "scope": "Lead"})).status_code == 200
    r = await _link(client, team, {"kind": "zip", "scope": "W1"})
    assert r.status_code == 409 and "W1" in r.json()["detail"]


async def test_live_outputs_and_file_links_come_from_the_copy(client, db, hub):
    team, ids = await _copied_team(client, db)
    body = (await client.get(f"/teams/{team['id']}/outputs", params={"label": "Lead"}, headers=H)).json()
    assert body["copy"] is True and body["saving"] is False
    assert sorted(f["path"] for f in body["files"]) == ["report.md", "team/.~lock.x#", "team/final/car.png", "team/renders/f1.png"]
    r = await _link(client, team, {"kind": "file", "label": "Lead", "rel": "team/renders/f1.png"})
    assert r.status_code == 200, r.text
    url = r.json()["url"]
    assert f"/teams/{team['id']}/copy/Lead/team/renders/f1.png" in url
    r = await client.get(url)  # signed: no sign-in header
    assert r.status_code == 200 and r.content == b"png1" and r.headers["content-disposition"].startswith("attachment")
    assert (await client.get(url.replace("sig=", "sig=0"))).status_code == 401
    assert (await client.get(f"/teams/{team['id']}/copy/Lead/team/renders/f1.png")).status_code == 401
    other = {"X-Dev-User": "b@example.com"}
    assert (await client.get(f"/teams/{team['id']}/copy/Lead/team/renders/f1.png", headers=other)).status_code == 404
    assert (await client.get(f"/teams/{team['id']}/copy/Lead/nope.txt", headers=H)).status_code == 404


async def test_feed_counts_the_copy_while_live(client, db, hub):
    team, ids = await _copied_team(client, db)
    by = {m["label"]: m for m in (await _feed(client, team["id"]))["members"]}
    assert by["Lead"]["files"] == {"count": 3, "bytes": 13}  # the lock file is not counted
    assert by["W1"]["files"] == {"count": 1, "bytes": 2}


async def test_live_results_offer_the_zip_once_the_copy_holds_a_result(client, db, hub):
    team = await _new(client, db)
    await _running(db, team["id"])
    tid = uuid.UUID(team["id"])
    await db.execute(update(Team).where(Team.id == tid).values(deliverables=[
        {"label": "Lead", "path": "/home/agent/team/final/car.png", "note": "Car", "size": 3, "ts": "2026-12-20T10:00:00+00:00"},
    ]))
    await db.commit()
    body = (await client.get(f"/teams/{team['id']}/results", headers=H)).json()
    assert body["source"] == "live" and body["zip_url"] is None
    await _copy(db, _ids(team)["Lead"], "team/final/car.png", b"car")
    body = (await client.get(f"/teams/{team['id']}/results", headers=H)).json()
    assert body["zip_url"]
    r = await client.get(body["zip_url"])
    assert r.status_code == 200 and zipfile.ZipFile(io.BytesIO(r.content)).read("car.png") == b"car"


async def test_a_big_live_file_downloads_from_its_copy(client, db, hub, monkeypatch):
    """A current copy (stored after the file's last change, same size) is served as it is. Making one when there is
    none: tests/api/test_team_big_download.py."""
    monkeypatch.setattr(teams_mod, "DOWNLOAD_MAX", 5)
    team = await _new(client, db)
    await _running(db, team["id"])
    fake = _use(_FilesHub({"/home/agent/team/big.bin": b"0123456789", "/home/agent/output/big.out": b"abcdefghij"}))
    params = {"label": "Lead", "path": "/home/agent/team/big.bin"}
    lead = _ids(team)["Lead"]
    await _copy(db, lead, "team/big.bin", b"0123456789")
    await _copy(db, lead, "big.out", b"abcdefghij")
    r = await client.get(f"/teams/{team['id']}/files/download", params=params, headers=H)
    assert r.status_code == 200 and r.content == b"0123456789"
    r = await client.get(f"/teams/{team['id']}/files/download", params={"label": "Lead", "path": "/home/agent/output/big.out"}, headers=H)
    assert r.status_code == 200 and r.content == b"abcdefghij"
    assert fake.sent(teams_mod.SaveFile) == []  # the copies were current: no new one asked for
    listing = (await client.get(f"/teams/{team['id']}/files", headers=H)).json()["shared"]
    assert {e["path"]: e.get("copy", False) for e in listing} == {"/home/agent/team/a": False, "/home/agent/team/big.bin": True}


async def test_saved_files_have_no_size_cap(client, db, hub, monkeypatch):
    monkeypatch.setattr(teams_mod, "DOWNLOAD_MAX", 5)
    team = await _new(client, db)
    lead = _ids(team)["Lead"]
    await db.execute(update(Run).where(Run.id == lead).values(status="done"))
    await db.execute(update(Team).where(Team.id == uuid.UUID(team["id"])).values(stopped_at=datetime.now(timezone.utc)))
    await db.commit()
    await _output(db, lead, "team/big.bin", b"0123456789")
    r = await client.get(f"/teams/{team['id']}/files/download", params={"label": "Lead", "path": "/home/agent/team/big.bin"}, headers=H)
    assert r.status_code == 200 and r.content == b"0123456789"
    assert hub.sent(RunExec) == []  # from storage, never through the computer


# -- the stop --------------------------------------------------------------------------------------


async def test_stop_drops_the_copies_and_zips_use_the_outputs(client, db, hub):
    team, ids = await _copied_team(client, db)
    r = await client.post(f"/teams/{team['id']}/stop", headers=H)
    assert r.status_code == 200, r.text
    assert (await db.execute(select(RunFile).where(RunFile.kind == "live_copy"))).scalars().all() == []
    assert await get_storage().list(f"runs/{ids['Lead']}/live-copy/") == []
    await db.execute(update(Run).where(Run.team_id == uuid.UUID(team["id"])).values(status="done"))
    await db.commit()
    await _output(db, ids["Lead"], "team/final/car.png", b"final car")
    z = await _zip(client, team, "all")
    assert z.namelist() == ["Lead/team/final/car.png"] and z.read("Lead/team/final/car.png") == b"final car"


# -- the note once added files are in --------------------------------------------------------------


async def test_files_in_reaches_claude_code_as_a_system_line(client, db, hub):
    team = await _new(client, db)
    await _running(db, team["id"])
    lead = _ids(team)["Lead"]
    host = (await db.execute(select(Host).where(Host.name == "h1"))).scalar_one()
    conn = SimpleNamespace(name="h1", host_id=host.id)
    await host_hub._apply(db, conn, RunEventMsg(run_id=str(lead), kind="files_in", payload={"paths": ["teams/ab12cd34/a.zip"]}))
    [msg] = await take_owner_messages(db, lead)
    assert msg["text"] == "The files the owner added are now in /home/agent/files: teams/ab12cd34/a.zip."
    feed = await _feed(client, team["id"])
    [line] = [m for m in feed["messages"] if "now in /home/agent/files" in m["text"]]
    assert line["system"] is True and line["to"] == "Lead"
