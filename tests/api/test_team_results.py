"""The team page after a team stops (docs/superpowers/plans/ws-g-report.md): the feed carries counts, not file lists;
each computer says while it is still saving; the Lead marks deliverables with `deliver`; Results, a computer's files
(lazily), signed links, streamed zips and small thumbnails."""

import io
import re
import shlex
import uuid
import zipfile
from datetime import datetime, timezone

import pytest
from PIL import Image
from sqlalchemy import update

from api import team_results
from core.hostproto import Reply, RunExec
from core.storage import get_storage, output_key, preview_key
from db.models import Run, RunFile, Team
from tests.api.test_mcp import FakeHub, _settings, _token, hub, text_of  # noqa: F401  (fixtures)
from tests.api.test_teams_v2 import H, _feed, _new, _running, _teams_on, _use, mcall  # noqa: F401

pytestmark = pytest.mark.usefixtures("_teams_on")


def _png(w=1200, h=800) -> bytes:
    buf = io.BytesIO()
    Image.new("RGB", (w, h), (200, 30, 30)).save(buf, "PNG")
    return buf.getvalue()


async def _chunks(data):
    yield data


async def _save(db, run_id, path, data: bytes, kind="output"):
    db.add(RunFile(run_id=run_id, kind=kind, path=path, size_bytes=len(data)))
    await db.commit()
    key = output_key if kind == "output" else preview_key
    await get_storage().put(key(str(run_id), path), _chunks(data))


async def _stopped(db, team, statuses=None):
    tid = uuid.UUID(team["id"])
    await db.execute(update(Run).where(Run.team_id == tid).values(status="done"))
    for label, status in (statuses or {}).items():
        rid = next(uuid.UUID(m["run_id"]) for m in team["members"] if m["label"] == label)
        await db.execute(update(Run).where(Run.id == rid).values(status=status))
    await db.execute(update(Team).where(Team.id == tid).values(stopped_at=datetime.now(timezone.utc)))
    await db.commit()


def _ids(team):
    return {m["label"]: uuid.UUID(m["run_id"]) for m in team["members"]}


class _DeskHub(FakeHub):
    """A Lead computer with some files: answers deliver's check."""

    def __init__(self, files: dict[str, int]):
        super().__init__()
        self.files = files

    async def command(self, host_name, msg, timeout=None):
        if not (isinstance(msg, RunExec) and msg.kind == "shell"):
            return await super().command(host_name, msg, timeout)
        self.commands.append(msg)
        lines = []
        listed = re.match(r"for f in (.*?); do", msg.command)
        for path in shlex.split(listed.group(1)) if listed else []:
            size = self.files.get(path)
            lines.append(f"OK {size}\t{path}" if size is not None else f"NO\t{path}")
        return Reply(req_id=msg.req_id, ok=True, data={"exit_code": 0, "output": "\n".join(lines) + "\n", "timed_out": False})


async def _heads(db, team):
    _, auth = await _token(db, "a@example.com")
    return {m["label"]: {**auth, "X-ScrutifAI-Member": m["run_id"]} for m in team["members"]}


# -- the feed ----------------------------------------------------------------------------------------


async def test_feed_has_counts_not_lists_and_says_which_computer_is_still_saving(client, db, hub):
    team = await _new(client, db, workers=1)
    ids = _ids(team)
    await _stopped(db, team, {"Lead": "finishing"})
    await _save(db, ids["W1"], "a.txt", b"12345")
    await _save(db, ids["W1"], "b/c.png", b"123")
    await _save(db, ids["W1"], ".~lock.x.ods#", b"1")
    feed = await _feed(client, team["id"])
    by = {m["label"]: m for m in feed["members"]}
    assert "outputs" not in by["W1"]
    assert by["W1"]["files"] == {"count": 2, "bytes": 8}  # the lock file is not counted
    assert by["W1"]["saving"] is False
    assert by["Lead"]["saving"] is True and by["Lead"]["files"] == {"count": 0, "bytes": 0}


async def test_feed_says_nothing_is_saving_while_the_team_runs(client, db, hub):
    team = await _new(client, db)
    await _running(db, team["id"])
    [lead] = (await _feed(client, team["id"]))["members"]
    assert lead["saving"] is False


# -- deliver ---------------------------------------------------------------------------------------


async def test_lead_delivers_files_and_results_lists_them_live(client, db, hub):
    team = await _new(client, db, workers=1)
    await _running(db, team["id"])
    heads = await _heads(db, team)
    _use(_DeskHub({"/home/agent/team/final/car.png": 2048, "/home/agent/output/README.md": 10}))
    res = await mcall(client, heads["Lead"], "deliver", {
        "files": [
            {"path": "/home/agent/team/final/car.png", "note": "The car, studio light"},
            {"path": "/home/agent/output/README.md"},
        ],
        "note": "How to open the files",
    })
    assert not res.get("isError"), res
    assert "2 files" in text_of(res)
    body = (await client.get(f"/teams/{team['id']}/results", headers=H)).json()
    assert body["source"] == "live" and body["delivered"] is True
    assert [(f["label"], f["path"], f["note"], f["size"]) for f in body["files"]] == [
        ("Lead", "/home/agent/team/final/car.png", "The car, studio light", 2048),
        ("Lead", "/home/agent/output/README.md", "How to open the files", 10),
    ]
    assert body["zip_url"] is None  # zips are made from the saved files, after the team stops
    # Delivering a file again changes its note; the list keeps its place.
    res = await mcall(client, heads["Lead"], "deliver", {"files": ["/home/agent/team/final/car.png"], "note": "Final car"})
    assert not res.get("isError"), res
    body = (await client.get(f"/teams/{team['id']}/results", headers=H)).json()
    assert [f["note"] for f in body["files"]] == ["Final car", "How to open the files"]


async def test_deliver_refuses_workers_bad_paths_and_missing_files(client, db, hub):
    team = await _new(client, db, workers=1)
    await _running(db, team["id"])
    heads = await _heads(db, team)
    _use(_DeskHub({"/home/agent/team/final/car.png": 2048}))
    res = await mcall(client, heads["W1"], "deliver", {"files": ["/home/agent/team/final/car.png"], "note": "x"})
    assert res.get("isError") and "Lead" in text_of(res)
    for bad in ("/etc/passwd", "/home/agent/files/from-W1/x.png", "/home/agent/team/../x", "car.png"):
        res = await mcall(client, heads["Lead"], "deliver", {"files": [bad], "note": "x"})
        assert res.get("isError"), bad
    res = await mcall(client, heads["Lead"], "deliver", {"files": ["/home/agent/team/final/nope.png"], "note": "x"})
    assert res.get("isError") and "nope.png" in text_of(res)
    res = await mcall(client, heads["Lead"], "deliver", {"files": [], "note": "x"})
    assert res.get("isError")
    assert (await client.get(f"/teams/{team['id']}/results", headers=H)).json()["files"] == []


async def test_deliver_is_listed_for_the_lead(client, db, hub):
    team = await _new(client, db)
    heads = await _heads(db, team)
    from tests.api.test_mcp import rpc

    names = {t["name"] for t in (await client.post("/mcp", json=rpc("tools/list"), headers=heads["Lead"])).json()["result"]["tools"]}
    assert "deliver" in names


# -- results after stop ----------------------------------------------------------------------------


async def test_results_fall_back_to_team_final_when_nothing_was_delivered(client, db, hub):
    team = await _new(client, db, workers=1)
    ids = _ids(team)
    await _stopped(db, team)
    await _save(db, ids["Lead"], "team/final/car.png", _png())
    await _save(db, ids["Lead"], "team/final/sub/specs.txt", b"specs")
    await _save(db, ids["Lead"], "team/parts/body.blend1", b"backup")
    await _save(db, ids["Lead"], "team/final/.~lock.x#", b"l")
    body = (await client.get(f"/teams/{team['id']}/results", headers=H)).json()
    assert body["source"] == "saved" and body["delivered"] is False
    assert [(f["label"], f["path"], f["note"]) for f in body["files"]] == [
        ("Lead", "/home/agent/team/final/car.png", None),
        ("Lead", "/home/agent/team/final/sub/specs.txt", None),
    ]
    car, specs = body["files"]
    assert car["image"] is True and car["thumb_url"] and specs["thumb_url"] is None
    r = await client.get(car["url"])  # a signed link: no sign-in header
    assert r.status_code == 200 and r.content == _png()
    assert body["zip_url"]


async def test_saved_results_use_the_delivered_files(client, db, hub):
    team = await _new(client, db, workers=1)
    ids = _ids(team)
    tid = uuid.UUID(team["id"])
    await db.execute(update(Team).where(Team.id == tid).values(deliverables=[
        {"label": "Lead", "path": "/home/agent/output/Car/gallery.png", "note": "Gallery", "size": 9},
        {"label": "Lead", "path": "/home/agent/team/final/car.blend", "note": "The model", "size": 5},
        {"label": "Lead", "path": "/home/agent/output/gone.txt", "note": "Lost", "size": 1},
    ]))
    await db.commit()
    await _stopped(db, team)
    await _save(db, ids["Lead"], "Car/gallery.png", _png())
    await _save(db, ids["Lead"], "team/final/car.blend", b"blend")
    await _save(db, ids["Lead"], "team/final/car.blend/thumb.png", _png(300, 200), kind="preview")
    await _save(db, ids["Lead"], "team/final/other.png", _png())
    body = (await client.get(f"/teams/{team['id']}/results", headers=H)).json()
    assert body["delivered"] is True
    files = {f["path"]: f for f in body["files"]}
    assert list(files) == ["/home/agent/output/Car/gallery.png", "/home/agent/team/final/car.blend", "/home/agent/output/gone.txt"]
    assert files["/home/agent/output/gone.txt"]["missing"] is True and files["/home/agent/output/gone.txt"]["url"] is None
    assert files["/home/agent/team/final/car.blend"]["thumb_url"]  # from its preview picture
    assert files["/home/agent/output/Car/gallery.png"]["size"] == len(_png())


async def test_results_wait_while_the_lead_is_saving(client, db, hub):
    team = await _new(client, db, workers=1)
    await _stopped(db, team, {"Lead": "finishing"})
    body = (await client.get(f"/teams/{team['id']}/results", headers=H)).json()
    assert body["source"] == "saved" and body["saving"] is True and body["files"] == [] and body["zip_url"] is None


# -- a computer's files, lazily --------------------------------------------------------------------


async def test_outputs_of_one_computer_with_hidden_files_marked(client, db, hub):
    team = await _new(client, db, workers=1)
    ids = _ids(team)
    await _stopped(db, team)
    for path in ("team/renders/f1.png", "team/parts/body.blend", "team/parts/body.blend1", "team/.~lock.BOARD.ods#", "notes.md~", "a.log"):
        await _save(db, ids["Lead"], path, b"x" * 3)
    body = (await client.get(f"/teams/{team['id']}/outputs", params={"label": "lead"}, headers=H)).json()
    assert body["label"] == "Lead" and body["saving"] is False
    hidden = {f["path"]: f["hidden"] for f in body["files"]}
    assert hidden == {
        "a.log": False, "notes.md~": True, "team/.~lock.BOARD.ods#": True, "team/parts/body.blend": False,
        "team/parts/body.blend1": True, "team/renders/f1.png": False,
    }
    assert [f["path"] for f in body["files"]] == sorted(hidden)
    assert (await client.get(f"/teams/{team['id']}/outputs", params={"label": "W9"}, headers=H)).status_code == 404
    other = {"X-Dev-User": "b@example.com"}
    assert (await client.get(f"/teams/{team['id']}/outputs", params={"label": "Lead"}, headers=other)).status_code == 404


# -- links and zips --------------------------------------------------------------------------------


async def _zip(client, team, body):
    r = await client.post(f"/teams/{team['id']}/links", json=body, headers=H)
    assert r.status_code == 200, r.text
    url = r.json()["url"]
    r = await client.get(url)
    assert r.status_code == 200, r.text
    assert r.headers["content-type"] == "application/zip"
    assert r.headers["content-disposition"].startswith("attachment")
    assert "content-length" not in r.headers  # streamed as it is made
    return zipfile.ZipFile(io.BytesIO(r.content))


async def _zip_team(client, db):
    team = await _new(client, db, workers=1)
    ids = _ids(team)
    await _stopped(db, team)
    await _save(db, ids["Lead"], "team/renders/f1.png", b"png1")
    await _save(db, ids["Lead"], "team/renders/f2.png", b"png2")
    await _save(db, ids["Lead"], "team/parts/body.blend1", b"backup")
    await _save(db, ids["Lead"], "team/final/car.png", b"car")
    await _save(db, ids["Lead"], "report.md", b"report")
    await _save(db, ids["W1"], "w1.txt", b"w1")
    return team


async def test_zip_of_the_whole_team_skips_hidden_files(client, db, hub):
    team = await _zip_team(client, db)
    z = await _zip(client, team, {"kind": "zip", "scope": "all"})
    assert sorted(z.namelist()) == [
        "Lead/report.md", "Lead/team/final/car.png", "Lead/team/renders/f1.png", "Lead/team/renders/f2.png", "W1/w1.txt",
    ]
    assert z.read("Lead/team/renders/f2.png") == b"png2"


async def test_zip_of_one_computer_a_folder_and_the_results(client, db, hub):
    team = await _zip_team(client, db)
    z = await _zip(client, team, {"kind": "zip", "scope": "W1"})
    assert z.namelist() == ["w1.txt"]
    z = await _zip(client, team, {"kind": "zip", "scope": "Lead/team/renders"})
    assert sorted(z.namelist()) == ["f1.png", "f2.png"]
    z = await _zip(client, team, {"kind": "zip", "scope": "results"})
    assert z.namelist() == ["car.png"] and z.read("car.png") == b"car"
    r = await client.post(f"/teams/{team['id']}/links", json={"kind": "zip", "scope": "W7"}, headers=H)
    assert r.status_code == 404
    r = await client.post(f"/teams/{team['id']}/links", json={"kind": "zip", "scope": "Lead/../x"}, headers=H)
    assert r.status_code == 400


async def test_zip_needs_the_saved_files(client, db, hub):
    team = await _new(client, db)
    await _running(db, team["id"])
    r = await client.post(f"/teams/{team['id']}/links", json={"kind": "zip", "scope": "all"}, headers=H)
    assert r.status_code == 409


async def test_zip_link_is_signed_and_owner_only(client, db, hub):
    team = await _zip_team(client, db)
    url = (await client.post(f"/teams/{team['id']}/links", json={"kind": "zip", "scope": "all"}, headers=H)).json()["url"]
    assert (await client.get(url.replace("sig=", "sig=0"))).status_code == 401
    assert (await client.get(f"/teams/{team['id']}/zip/all")).status_code == 401  # neither a link nor a sign-in
    other = {"X-Dev-User": "b@example.com"}
    assert (await client.post(f"/teams/{team['id']}/links", json={"kind": "zip", "scope": "all"}, headers=other)).status_code == 404


async def test_file_link_downloads_a_saved_file_without_a_header(client, db, hub):
    team = await _zip_team(client, db)
    r = await client.post(f"/teams/{team['id']}/links", json={"kind": "file", "label": "Lead", "path": "/home/agent/team/renders/f1.png"}, headers=H)
    assert r.status_code == 200, r.text
    url = r.json()["url"]
    r = await client.get(url)
    assert r.status_code == 200 and r.content == b"png1"
    assert r.headers["content-disposition"].startswith("attachment")
    r = await client.post(f"/teams/{team['id']}/links", json={"kind": "file", "label": "Lead", "path": "/etc/passwd"}, headers=H)
    assert r.status_code == 400


async def test_file_link_downloads_live_through_the_computer(client, db, hub):
    from tests.api.test_teams_v2 import _FilesHub

    team = await _new(client, db)
    await _running(db, team["id"])
    _use(_FilesHub({"/home/agent/team/a/b.csv": b"1,2,3\n"}))
    url = (await client.post(f"/teams/{team['id']}/links", json={"kind": "file", "label": "Lead", "path": "/home/agent/team/a/b.csv"}, headers=H)).json()["url"]
    r = await client.get(url)
    assert r.status_code == 200 and r.content == b"1,2,3\n"


# -- thumbnails ------------------------------------------------------------------------------------


async def test_thumbnail_is_small_and_kept(client, db, hub):
    team = await _new(client, db)
    ids = _ids(team)
    await _stopped(db, team)
    await _save(db, ids["Lead"], "team/final/car.png", _png(1920, 1080))
    [car] = (await client.get(f"/teams/{team['id']}/results", headers=H)).json()["files"]
    r = await client.get(car["thumb_url"])
    assert r.status_code == 200 and r.headers["content-type"] == "image/jpeg"
    img = Image.open(io.BytesIO(r.content))
    assert max(img.size) <= team_results.THUMB_PX and len(r.content) < 50_000
    keys = [k for k, _ in await get_storage().list(f"runs/{ids['Lead']}/thumbs/")]
    assert keys == [f"runs/{ids['Lead']}/thumbs/team/final/car.png.jpg"]
    r2 = await client.get(car["thumb_url"])
    assert r2.content == r.content
