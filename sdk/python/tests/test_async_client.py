import httpx
import pytest

from scrutifai import AsyncScrutifAI, ConflictError, ScrutifAIError

from fake_api import BASE, RID, SHOT, TID, WATCH, FakeAPI


@pytest.fixture
def api():
    return FakeAPI()


@pytest.fixture
def client(api):
    return AsyncScrutifAI("scr_test", base_url=BASE, http_client=httpx.AsyncClient(transport=httpx.MockTransport(api)))


async def test_quickstart_flow(client, api, tmp_path):
    async with client:
        pc = await client.computers.start(title="Report")
        assert api.json_of() == {"hardware": "cpu", "title": "Report"}
        assert (pc.id, pc.watch_url, pc.team_id) == (RID, WATCH, TID)
        res = await pc.run("echo hi")
        assert api.json_of() == {"command": "echo hi"}
        assert res.ok and res.output == "hi\n"
        assert (await pc.click(1, 2)).images[0].bytes() == SHOT
        assert api.json_of() == {"action": "click", "x": 1, "y": 2}
        assert await pc.screenshot() == SHOT
        up = await pc.upload(b"abc", "x.txt")
        assert up.size_bytes == 3 and api.requests[-1].url.params["path"] == "x.txt"
        out = await pc.stop()
        assert out.stopped and pc.status == "rating_pending"
        saved = await pc.download("report.xlsx", tmp_path / "r.xlsx")
        assert saved.read_bytes() == b"XLSX"
        assert [c.id for c in await client.computers.list()] == [RID]
        assert (await pc.refresh()).status == "running"


async def test_async_with_block_stops(client, api):
    async with await client.computers.start() as pc:
        await pc.key("Return")
    assert api.requests[-1].url.path == f"/v1/computers/{RID}/stop"


async def test_errors(client, api):
    api.overrides[("POST", f"/v1/computers/{RID}/command")] = httpx.Response(409, json={"detail": "still starting"})
    pc = await client.computers.get(RID)
    with pytest.raises(ConflictError, match="still starting"):
        await pc.run("ls")
    with pytest.raises(ScrutifAIError, match="path is required"):
        await pc.upload(b"x")


async def test_teams(client, api):
    team = await client.teams.create("Grants", workers=1)
    assert api.json_of() == {"name": "Grants", "workers": 1}
    await team.refresh()
    assert team.members[0]["status"] == "running" and team.watch_url.endswith(TID)
    assert (await team.computer("Lead")).id == RID
    assert (await team.post("hi"))["ok"]
    assert (await team.stop())["stopped_at"]
    assert (await client.teams.list())[0].id == TID
    assert (await client.teams.get(TID)).name == "Grants"
