import httpx
import pytest

from scrutifai import (
    AuthenticationError,
    ComputerError,
    ConflictError,
    NotFoundError,
    RateLimitError,
    ScrutifAI,
    ScrutifAIError,
)

from fake_api import BASE, OUT_URL, RID, SHOT, TID, WATCH, FakeAPI


@pytest.fixture
def api():
    return FakeAPI()


@pytest.fixture
def client(api):
    return ScrutifAI("scr_test", base_url=BASE + "/", http_client=httpx.Client(transport=httpx.MockTransport(api)))


def test_key_and_base_from_env(monkeypatch, api):
    monkeypatch.setenv("SCRUTIFAI_API_KEY", "scr_test")
    monkeypatch.setenv("SCRUTIFAI_API", BASE)
    c = ScrutifAI(http_client=httpx.Client(transport=httpx.MockTransport(api)))
    assert c.base_url == BASE
    assert c.computers.list()[0].id == RID
    assert api.requests[0].headers["user-agent"].startswith("scrutifai-python/")


def test_no_key_is_a_clear_error(monkeypatch):
    monkeypatch.delenv("SCRUTIFAI_API_KEY", raising=False)
    monkeypatch.delenv("SCRUTIFAI_TOKEN", raising=False)
    with pytest.raises(ScrutifAIError, match="SCRUTIFAI_API_KEY"):
        ScrutifAI()


def test_default_base_url(monkeypatch):
    monkeypatch.delenv("SCRUTIFAI_API", raising=False)
    assert ScrutifAI("scr_x").base_url == "https://app.scrutifai.com"


def test_quickstart_flow(client, api, tmp_path):
    pc = client.computers.start(title="Report", files=["inbox/a.csv"])
    assert api.json_of() == {"hardware": "cpu", "title": "Report", "files": ["inbox/a.csv"]}
    assert (pc.id, pc.status, pc.watch_url, pc.team_id) == (RID, "running", WATCH, TID)
    assert pc.info.data["files_dir"] == "/home/agent/files"

    res = pc.run("echo hi", timeout_s=10)
    assert api.json_of() == {"command": "echo hi", "timeout_s": 10}
    assert res.ok and res.output == "hi\n"

    assert pc.screenshot() == SHOT
    assert pc.save_screenshot(tmp_path / "s.jpg").read_bytes() == SHOT

    out = pc.stop()
    assert out.stopped and out.outputs[0].path == "report.xlsx"
    assert pc.status == "rating_pending"
    saved = pc.download(out.outputs[0], tmp_path / "r.xlsx")
    assert saved.read_bytes() == b"XLSX"
    assert str(api.requests[-1].url) == OUT_URL  # the signed link, without the token


def test_actions(client, api):
    pc = client.computers.get(RID)
    res = pc.click(10, 20)
    assert api.json_of() == {"action": "click", "x": 10, "y": 20}
    assert res.text == "done" and res.images[0].bytes() == SHOT
    pc.type("hello\n")
    assert api.json_of() == {"action": "type", "text": "hello\n"}
    pc.key("ctrl+s", repeat=2)
    assert api.json_of() == {"action": "key", "keys": "ctrl+s", "repeat": 2}
    pc.scroll(5, 6)
    assert api.json_of() == {"action": "scroll", "x": 5, "y": 6, "direction": "down"}
    pc.drag(1, 2, 3, 4)
    assert api.json_of() == {"action": "drag", "from_x": 1, "from_y": 2, "to_x": 3, "to_y": 4}
    pc.batch([{"action": "key", "keys": "Return"}])
    assert api.json_of() == {"action": "batch", "steps": [{"action": "key", "keys": "Return"}]}
    pc.action("open_app", app="calc")
    assert api.json_of() == {"action": "open_app", "app": "calc"}


def test_upload(client, api, tmp_path):
    pc = client.computers.get(RID)
    f = tmp_path / "sales.csv"
    f.write_bytes(b"a,b\n")
    res = pc.upload(f)
    req = api.requests[-1]
    assert req.url.params["path"] == "sales.csv" and req.content == b"a,b\n"
    assert req.headers["content-type"] == "application/octet-stream"
    assert res.computer_path == "/home/agent/files/sales.csv"
    assert pc.upload(b"xyz", "inbox/x.txt").size_bytes == 3
    with pytest.raises(ScrutifAIError, match="path is required"):
        pc.upload(b"xyz")


def test_download_by_path(client, api, tmp_path, monkeypatch):
    monkeypatch.chdir(tmp_path)
    pc = client.computers.get(RID)
    assert pc.download("report.xlsx").read_bytes() == b"XLSX"
    with pytest.raises(ScrutifAIError, match="no output"):
        pc.download("nope.txt")


def test_with_block_stops(client, api):
    with client.computers.start() as pc:
        pc.run("ls")
    assert api.requests[-1].url.path == f"/v1/computers/{RID}/stop"


@pytest.mark.parametrize(
    "status, kind",
    [(401, AuthenticationError), (404, NotFoundError), (409, ConflictError), (429, RateLimitError), (502, ComputerError), (400, ScrutifAIError)],
)
def test_errors_by_status(client, api, status, kind):
    api.overrides[("POST", f"/v1/computers/{RID}/command")] = httpx.Response(status, json={"detail": "nope here"})
    with pytest.raises(kind, match="nope here") as e:
        client.computers.get(RID).run("ls")
    assert e.value.status_code == status


def test_validation_error_message(client, api):
    api.overrides[("POST", "/v1/computers")] = httpx.Response(422, json={"detail": [{"msg": "Input should be 'cpu' or 'gpu'"}]})
    with pytest.raises(ScrutifAIError, match="cpu"):
        client.computers.start(hardware="tpu")


def test_wrong_key(api):
    c = ScrutifAI("scr_bad", base_url=BASE, http_client=httpx.Client(transport=httpx.MockTransport(api)))
    with pytest.raises(AuthenticationError):
        c.computers.list()


def test_network_failure_is_a_scrutifai_error():
    def boom(request):
        raise httpx.ConnectError("refused")

    c = ScrutifAI("scr_test", base_url=BASE, http_client=httpx.Client(transport=httpx.MockTransport(boom)))
    with pytest.raises(ScrutifAIError, match="could not reach"):
        c.computers.list()


def test_teams(client, api):
    team = client.teams.create("Grants", workers=2, task="Find grants")
    assert api.json_of() == {"name": "Grants", "workers": 2, "task": "Find grants"}
    assert team.id == TID and team.watch_url.endswith(TID)
    assert team.refresh().members[0]["status"] == "running"
    assert team.watch_url.endswith(TID)  # kept after refresh
    assert team.computer("lead").id == RID
    with pytest.raises(ScrutifAIError, match="no member"):
        team.computer("W9")
    assert team.post("@Lead go")["members"] == ["Lead"]
    assert api.json_of() == {"text": "@Lead go"}
    assert team.stop()["stopped_at"]
    listed = client.teams.list()
    assert listed[0].live and listed[0].members == 1
    assert client.teams.get(TID).name == "Grants"
