"""The team page plays a stopped computer's screen recording: the feed says which member has one, `POST
/teams/{id}/links` kind "recording" gives a signed link, and `GET /teams/{id}/recording/{label}` serves the video with
Range support to whoever may see the team."""

import pytest
from sqlalchemy import select, update

from api.file_links import signed_url
from core.storage import get_storage, video_key
from db.models import Run, RunFile, User
from tests.api.test_mcp import _settings, hub  # noqa: F401  (fixtures)
from tests.api.test_team_results import _chunks, _ids, _stopped
from tests.api.test_teams_v2 import H, _feed, _new, _running, _teams_on  # noqa: F401

pytestmark = pytest.mark.usefixtures("_teams_on")

VIDEO = bytes(range(256)) * 8  # 2048 bytes, so a range is easy to check


async def _record(db, run_id, data: bytes = VIDEO):
    db.add(RunFile(run_id=run_id, kind="video", path="video.mp4", size_bytes=len(data)))
    await db.commit()
    await get_storage().put(video_key(str(run_id)), _chunks(data))


async def _link(client, team, label, headers=H):
    return await client.post(f"/teams/{team['id']}/links", json={"kind": "recording", "label": label}, headers=headers)


async def _team_with_recording(client, db):
    team = await _new(client, db, workers=1)
    await _stopped(db, team)
    await _record(db, _ids(team)["W1"])
    return team


async def test_feed_says_which_computer_has_a_recording(client, db, hub):
    team = await _team_with_recording(client, db)
    by = {m["label"]: m for m in (await _feed(client, team["id"]))["members"]}
    assert by["W1"]["recording"] == {"bytes": len(VIDEO)}
    assert by["Lead"]["recording"] is None


async def test_recording_link_plays_without_a_header_and_takes_ranges(client, db, hub):
    team = await _team_with_recording(client, db)
    r = await _link(client, team, "w1")  # the label in any case, as the other team links take it
    assert r.status_code == 200, r.text
    url = r.json()["url"]
    assert url.startswith(f"/teams/{team['id']}/recording/W1?")
    r = await client.get(url)
    assert r.status_code == 200 and r.content == VIDEO
    assert r.headers["content-type"] == "video/mp4"
    assert r.headers["content-disposition"].startswith("inline")
    assert r.headers["accept-ranges"] == "bytes"
    assert r.headers["content-length"] == str(len(VIDEO))
    r = await client.get(url, headers={"Range": "bytes=100-199"})  # a player seeks with Range requests
    assert r.status_code == 206 and r.content == VIDEO[100:200]
    assert r.headers["content-range"] == f"bytes 100-199/{len(VIDEO)}"


async def test_recording_downloads_under_a_name_that_says_whose_it_is(client, db, hub):
    team = await _team_with_recording(client, db)
    url = (await _link(client, team, "W1")).json()["url"]
    r = await client.get(url + "&download=1")
    assert r.status_code == 200 and r.content == VIDEO
    disposition = r.headers["content-disposition"]
    assert disposition.startswith("attachment")
    assert 'filename="Grants - W1 - screen recording.mp4"' in disposition


async def test_recording_of_a_sub_leads_worker(client, db, hub):
    team = await _team_with_recording(client, db)
    await db.execute(update(Run).where(Run.id == _ids(team)["W1"]).values(team_label="L1·W1"))
    await db.commit()
    r = await _link(client, team, "L1·W1")
    assert r.status_code == 200, r.text
    r = await client.get(r.json()["url"])
    assert r.status_code == 200 and r.content == VIDEO


async def test_no_recording_no_link(client, db, hub):
    team = await _team_with_recording(client, db)
    assert (await _link(client, team, "Lead")).status_code == 404  # stopped, nothing was recorded
    assert (await _link(client, team, "W9")).status_code == 404  # no such member
    r = await client.post(f"/teams/{team['id']}/links", json={"kind": "recording"}, headers=H)
    assert r.status_code == 404
    assert (await client.get(f"/teams/{team['id']}/recording/Lead", headers=H)).status_code == 404


async def test_a_running_computer_has_no_recording_to_play(client, db, hub):
    team = await _new(client, db)
    await _running(db, team["id"])
    [lead] = (await _feed(client, team["id"]))["members"]
    assert lead["recording"] is None
    assert (await _link(client, team, "Lead")).status_code == 404


async def test_recording_is_for_the_team_owner_only(client, db, hub):
    team = await _team_with_recording(client, db)
    url = (await _link(client, team, "W1")).json()["url"]
    path = f"/teams/{team['id']}/recording/W1"
    assert (await client.get(path)).status_code == 401  # neither a link nor a sign-in
    assert (await client.get(path, headers=H)).status_code == 200  # the signed-in owner
    assert (await client.get(url.replace("sig=", "sig=0"))).status_code == 401
    assert (await client.get(url.replace("/recording/W1", "/recording/Lead"))).status_code == 401  # a link is for one member
    other = {"X-Dev-User": "b@example.com"}
    assert (await _link(client, team, "W1", headers=other)).status_code == 404
    assert (await client.get(path, headers=other)).status_code == 404
    # A good link of another user opens nothing of this team.
    stranger = (await db.execute(select(User).where(User.email == "b@example.com"))).scalar_one()
    assert (await client.get(signed_url(stranger.id, path))).status_code == 404


async def test_recording_gone_from_storage_is_a_404(client, db, hub):
    team = await _team_with_recording(client, db)
    url = (await _link(client, team, "W1")).json()["url"]
    await get_storage().delete_prefix(video_key(str(_ids(team)["W1"])))
    assert (await client.get(url)).status_code == 404
