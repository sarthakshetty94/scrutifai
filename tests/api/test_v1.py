"""The public REST API `/v1` (api/routes/v1.py): a `scr_` bearer token, and every route is a thin wrapper over the MCP
tool handlers (api/routes/mcp.py) or the team route functions (api/routes/teams.py). The host hub is the fake from
tests/api/test_mcp.py."""

import base64
import uuid

import pytest
from sqlalchemy import select

from api import auth
from api.routes import mcp as mcp_mod
from core.hostproto import AddFiles, RunExec, StartRun, StopRun
from core.settings import settings
from db.models import Run, RunFile, Team, TeamMessage, UserFile
from tests.api.test_mcp import _host, _run, _settings, _token, hub  # noqa: F401  (fixtures)
from tests.api.test_teams import _all_running, _big_host


@pytest.fixture(autouse=True)
def _teams_on(monkeypatch):
    monkeypatch.setattr(settings, "teams_enabled", True)


# -- auth ----------------------------------------------------------------------------------------


async def test_needs_a_personal_token(client, db, hub):
    assert (await client.get("/v1/computers")).status_code == 401
    assert (await client.get("/v1/computers", headers={"X-Dev-User": "a@example.com"})).status_code == 401
    assert (await client.get("/v1/computers", headers={"Authorization": "Bearer scr_wrong"})).status_code == 401
    _, headers = await _token(db)
    assert (await client.get("/v1/computers", headers=headers)).status_code == 200


async def test_rate_limit_is_per_token(client, db, hub, monkeypatch):
    monkeypatch.setattr(mcp_mod, "RATE_PER_MIN", 2)
    _, headers = await _token(db)
    for _ in range(2):
        assert (await client.get("/v1/computers", headers=headers)).status_code == 200
    r = await client.get("/v1/computers", headers=headers)
    assert r.status_code == 429 and "wait" in r.json()["detail"]


# -- computers -----------------------------------------------------------------------------------


async def test_start_computer(client, db, hub):
    user, headers = await _token(db)
    await _host(db)
    db.add(UserFile(user_id=user.id, path="inbox/sales.xlsx", object_key="k", size_bytes=3))
    await db.commit()
    r = await client.post("/v1/computers", json={"title": "Clean sales", "files": ["inbox/sales.xlsx"]}, headers=headers)
    assert r.status_code == 201, r.text
    body = r.json()
    run = (await db.execute(select(Run).where(Run.user_id == user.id).execution_options(populate_existing=True))).scalar_one()
    assert body["run_id"] == str(run.id)
    assert body["watch_url"].startswith("https://app.example.com/")
    assert body["output_dir"] == "/home/agent/output"
    assert run.config["harness"] == "external" and run.title == "Clean sales"
    assert hub.sent(StartRun)[0].run_id == str(run.id)
    assert body["title"] == "Clean sales"


async def test_list_and_get_give_a_team_computer_its_team_page(client, db, hub):
    _, headers = await _token(db)
    await _host(db)
    body = (await client.post("/v1/computers", json={"title": "Sales"}, headers=headers)).json()
    team_page = f"https://app.example.com/teams/{body['team_id']}"
    assert body["team_id"] and body["watch_url"] == team_page
    assert (await client.get(f"/v1/computers/{body['run_id']}", headers=headers)).json()["watch_url"] == team_page
    listed = (await client.get("/v1/computers", headers=headers)).json()["computers"]
    assert [c["watch_url"] for c in listed] == [team_page]


async def test_start_passes_through_new_handler_fields(client, db, hub, monkeypatch):
    _, headers = await _token(db)

    async def fake(db_, hub_, user, args):
        assert args == {"hardware": "cpu"}
        return mcp_mod._json_text({"run_id": "r1", "status": "running", "watch_url": "w", "team_id": "t1", "later_field": 7})

    monkeypatch.setitem(mcp_mod.HANDLERS, "start_computer", fake)
    r = await client.post("/v1/computers", json={}, headers=headers)
    assert r.status_code == 201, r.text
    assert r.json()["team_id"] == "t1" and r.json()["later_field"] == 7


async def test_start_bad_input(client, db, hub):
    _, headers = await _token(db)
    await _host(db)
    assert (await client.post("/v1/computers", json={"hardware": "tpu"}, headers=headers)).status_code == 422
    r = await client.post("/v1/computers", json={"files": ["missing.txt"]}, headers=headers)
    assert r.status_code == 400 and "missing.txt" in r.json()["detail"]


async def test_too_many_live_computers_is_429(client, db, hub, monkeypatch):
    _, headers = await _token(db)

    async def refuse(db_, hub_, user, args):
        raise mcp_mod.ToolError("could not start a computer: too many live computers: at most 4 at once")

    monkeypatch.setitem(mcp_mod.HANDLERS, "start_computer", refuse)
    r = await client.post("/v1/computers", json={}, headers=headers)
    assert r.status_code == 429 and "at most 4" in r.json()["detail"]


async def test_list_and_get_computers(client, db, hub):
    user, headers = await _token(db)
    other = await auth.user_for_email(db, "b@example.com")
    mine = await _run(db, user)
    done = await _run(db, user, status="done")
    model = await _run(db, user, harness="opencode")
    theirs = await _run(db, other)
    r = await client.get("/v1/computers", headers=headers)
    assert [c["run_id"] for c in r.json()["computers"]] == [str(mine.id)]
    r = await client.get(f"/v1/computers/{done.id}", headers=headers)
    assert r.status_code == 200 and r.json()["status"] == "done"
    assert r.json()["watch_url"].endswith(str(done.id))
    for rid in (theirs.id, model.id, "not-a-uuid", uuid.uuid4()):
        assert (await client.get(f"/v1/computers/{rid}", headers=headers)).status_code == 404, rid


async def test_run_command(client, db, hub):
    user, headers = await _token(db)
    run = await _run(db, user)
    r = await client.post(f"/v1/computers/{run.id}/command", json={"command": "echo hello", "timeout_s": 20}, headers=headers)
    assert r.status_code == 200, r.text
    assert r.json() == {"exit_code": 0, "output": "hello\n", "timed_out": False}
    sent = hub.sent(RunExec)[0]
    assert (sent.kind, sent.command, sent.timeout_s) == ("shell", "echo hello", 20)
    hub.data = {"exit_code": 124, "output": "a\nb", "timed_out": True}
    r = await client.post(f"/v1/computers/{run.id}/command", json={"command": "sleep 99"}, headers=headers)
    assert r.json() == {"exit_code": 124, "output": "a\nb", "timed_out": True}
    assert (await client.post(f"/v1/computers/{run.id}/command", json={"command": ""}, headers=headers)).status_code == 422


async def test_command_errors_map_to_status_codes(client, db, hub):
    user, headers = await _token(db)
    other = await auth.user_for_email(db, "b@example.com")
    theirs = await _run(db, other)
    r = await client.post(f"/v1/computers/{theirs.id}/command", json={"command": "ls"}, headers=headers)
    assert r.status_code == 404 and r.json()["detail"] == "no such computer"
    starting = await _run(db, user, status="starting")
    r = await client.post(f"/v1/computers/{starting.id}/command", json={"command": "ls"}, headers=headers)
    assert r.status_code == 409 and "starting" in r.json()["detail"]
    run = await _run(db, user)
    hub.error = "the user has control of the desktop"
    r = await client.post(f"/v1/computers/{run.id}/command", json={"command": "ls"}, headers=headers)
    assert r.status_code == 502 and "user has control" in r.json()["detail"]
    assert hub.sent(RunExec) and all(m.run_id == str(run.id) for m in hub.sent(RunExec))


async def test_actions(client, db, hub):
    user, headers = await _token(db)
    run = await _run(db, user)
    hub.data = {"result": {"content": [{"type": "text", "text": "clicked"}, {"type": "image", "data": "QQ==", "mimeType": "image/jpeg"}]}}
    r = await client.post(f"/v1/computers/{run.id}/actions", json={"action": "click", "x": 10, "y": 20}, headers=headers)
    assert r.status_code == 200, r.text
    assert r.json() == {"text": "clicked", "images": [{"mime_type": "image/jpeg", "data": "QQ=="}]}
    sent = hub.sent(RunExec)[0]
    assert (sent.kind, sent.tool, sent.arguments) == ("desktop", "click", {"x": 10, "y": 20})
    r = await client.post(f"/v1/computers/{run.id}/actions", json={"action": "finish"}, headers=headers)
    assert r.status_code == 422
    r = await client.post(f"/v1/computers/{run.id}/actions", json={"action": "type", "text": "hi", "run_id": "x"}, headers=headers)
    assert hub.sent(RunExec)[-1].arguments == {"text": "hi"}  # run_id comes from the path only


async def test_screenshot_is_an_image(client, db, hub):
    user, headers = await _token(db)
    run = await _run(db, user)
    hub.data = {"result": {"content": [{"type": "image", "data": base64.b64encode(b"JPEGDATA").decode(), "mimeType": "image/jpeg"}]}}
    r = await client.get(f"/v1/computers/{run.id}/screenshot", headers=headers)
    assert r.status_code == 200 and r.content == b"JPEGDATA"
    assert r.headers["content-type"] == "image/jpeg"
    assert hub.sent(RunExec)[0].tool == "screenshot"
    hub.data = {"result": {"content": [{"type": "text", "text": "no display"}]}}
    assert (await client.get(f"/v1/computers/{run.id}/screenshot", headers=headers)).status_code == 502


async def test_upload_file(client, db, hub):
    user, headers = await _token(db)
    run = await _run(db, user)
    r = await client.post(f"/v1/computers/{run.id}/files", params={"path": "inbox/a.csv"}, content=b"x,y\n1,2\n", headers=headers)
    assert r.status_code == 200, r.text
    assert r.json() == {"path": "inbox/a.csv", "size_bytes": 8, "computer_path": "/home/agent/files/inbox/a.csv"}
    assert hub.sent(AddFiles)[0].files == ["inbox/a.csv"]
    row = (await db.execute(select(UserFile).where(UserFile.user_id == user.id))).scalar_one()
    assert row.path == "inbox/a.csv" and row.size_bytes == 8
    bad = await client.post(f"/v1/computers/{run.id}/files", params={"path": "../x"}, content=b"x", headers=headers)
    assert bad.status_code == 422


async def test_upload_to_someone_elses_computer_stores_nothing(client, db, hub):
    user, headers = await _token(db)
    other = await auth.user_for_email(db, "b@example.com")
    theirs = await _run(db, other)
    r = await client.post(f"/v1/computers/{theirs.id}/files", params={"path": "a.csv"}, content=b"x", headers=headers)
    assert r.status_code == 404
    assert (await db.execute(select(UserFile))).scalars().all() == []


async def test_stop_and_outputs(client, db, hub):
    user, headers = await _token(db)
    run = await _run(db, user)
    r = await client.post(f"/v1/computers/{run.id}/stop", headers=headers)
    assert r.status_code == 200, r.text
    assert r.json()["status"] == "finishing" and r.json()["outputs"] == []
    assert hub.sent(StopRun)[0].run_id == str(run.id)
    fresh = await db.get(Run, run.id, populate_existing=True)
    fresh.status = "rating_pending"
    db.add(RunFile(run_id=run.id, kind="output", path="clean.xlsx", size_bytes=10))
    db.add(RunFile(run_id=run.id, kind="video", path="video.mp4", size_bytes=10))
    await db.commit()
    r = await client.get(f"/v1/computers/{run.id}/outputs", headers=headers)
    body = r.json()
    assert body["status"] == "rating_pending"
    assert [o["path"] for o in body["outputs"]] == ["clean.xlsx"]
    assert body["outputs"][0]["url"].startswith(f"https://app.example.com/runs/{run.id}/files/output/clean.xlsx?")
    r = await client.post(f"/v1/computers/{run.id}/stop", headers=headers)  # stopping again just reports
    assert r.status_code == 200 and r.json()["status"] == "rating_pending" and len(r.json()["outputs"]) == 1


# -- teams ---------------------------------------------------------------------------------------


async def _v1_team(client, db, headers, workers=1):
    await _big_host(db)
    r = await client.post("/v1/teams", json={"name": "Grants", "workers": workers}, headers=headers)
    assert r.status_code == 201, r.text
    return r.json()


async def test_team_flow(client, db, hub):
    _, headers = await _token(db)
    team = await _v1_team(client, db, headers)
    assert [m["label"] for m in team["members"]] == ["Lead", "W1"]
    assert len(hub.sent(StartRun)) == 2
    r = await client.get("/v1/teams", headers=headers)
    listed = r.json()["teams"]
    assert [t["id"] for t in listed] == [team["id"]]
    assert listed[0]["members"] == 2 and listed[0]["live"] is True
    assert listed[0]["watch_url"] == f"https://app.example.com/teams/{team['id']}"
    feed = (await client.get(f"/v1/teams/{team['id']}", headers=headers)).json()
    assert feed["id"] == team["id"] and [m["label"] for m in feed["members"]] == ["Lead", "W1"]
    await _all_running(db, team["id"])
    r = await client.post(f"/v1/teams/{team['id']}/messages", json={"text": "@W1 start"}, headers=headers)
    assert r.status_code == 200 and r.json()["members"] == ["Lead", "W1"]
    msg = (await db.execute(select(TeamMessage))).scalar_one()
    assert msg.sender == "owner" and msg.mentions == ["W1"]
    r = await client.post(f"/v1/teams/{team['id']}/stop", headers=headers)
    assert r.status_code == 200 and r.json()["stopped_at"]
    assert len(hub.sent(StopRun)) == 2
    listed = (await client.get("/v1/teams", headers=headers)).json()["teams"]
    assert listed[0]["live"] is False


async def test_team_of_another_user_is_404(client, db, hub):
    _, headers = await _token(db)
    team = await _v1_team(client, db, headers)
    _, other = await _token(db, "b@example.com")
    assert (await client.get(f"/v1/teams/{team['id']}", headers=other)).status_code == 404
    assert (await client.post(f"/v1/teams/{team['id']}/stop", headers=other)).status_code == 404
    assert (await client.get("/v1/teams", headers=other)).json() == {"teams": []}
    assert (await db.execute(select(Team))).scalars().one().stopped_at is None


async def test_teams_off_is_404(client, db, hub, monkeypatch):
    _, headers = await _token(db)
    monkeypatch.setattr(settings, "teams_enabled", False)
    assert (await client.post("/v1/teams", json={"name": "x", "workers": 1}, headers=headers)).status_code == 404
    assert (await client.get("/v1/teams", headers=headers)).status_code == 404


async def test_team_cap_refusal_is_429(client, db, hub, monkeypatch):
    from fastapi import HTTPException

    from api.routes import teams as teams_routes

    _, headers = await _token(db)

    async def refuse(body, user, db, hub):
        raise HTTPException(503, "could not start W1: too many live computers: at most 4 at once")

    monkeypatch.setattr(teams_routes, "create_team", refuse)
    r = await client.post("/v1/teams", json={"name": "x", "workers": 1}, headers=headers)
    assert r.status_code == 429 and "at most 4" in r.json()["detail"]


# -- OpenAPI -------------------------------------------------------------------------------------


async def test_openapi_documents_v1(client):
    spec = (await client.get("/openapi.json")).json()
    v1 = {p: ops for p, ops in spec["paths"].items() if p.startswith("/v1/")}
    expected = {
        ("post", "/v1/computers"), ("get", "/v1/computers"), ("get", "/v1/computers/{computer_id}"),
        ("post", "/v1/computers/{computer_id}/command"), ("post", "/v1/computers/{computer_id}/actions"),
        ("get", "/v1/computers/{computer_id}/screenshot"), ("post", "/v1/computers/{computer_id}/files"),
        ("get", "/v1/computers/{computer_id}/outputs"), ("post", "/v1/computers/{computer_id}/stop"),
        ("post", "/v1/teams"), ("get", "/v1/teams"), ("get", "/v1/teams/{team_id}"),
        ("post", "/v1/teams/{team_id}/messages"), ("post", "/v1/teams/{team_id}/stop"),
    }
    found = {(m, p) for p, ops in v1.items() for m in ops}
    assert expected <= found
    for p, ops in v1.items():
        for m, op in ops.items():
            assert op["tags"] and op["tags"][0] in ("Computers", "Teams"), (m, p)
            assert op.get("summary"), (m, p)
            assert op.get("security"), (m, p)
    assert "image/jpeg" in v1["/v1/computers/{computer_id}/screenshot"]["get"]["responses"]["200"]["content"]
    schemas, seen, todo = spec["components"]["schemas"], {}, [v1]
    while todo:  # every schema the /v1 operations reach
        node = todo.pop()
        if isinstance(node, dict):
            ref = node.get("$ref", "")
            name = ref.rsplit("/", 1)[-1]
            if ref and name not in seen:
                seen[name] = schemas[name]
                todo.append(schemas[name])
            todo.extend(node.values())
        elif isinstance(node, list):
            todo.extend(node)
    text = (str(v1) + str(seen)).lower()
    for word in ("price", "balance", "credit", "charge", "billing"):
        assert word not in text, word


def test_error_mapping_unit():
    from api.routes import v1

    def code(text, default=400):
        return v1._http_error(mcp_mod.ToolError(text), default).status_code

    assert code("no such computer") == 404
    assert code("this run is not a Claude Code computer") == 404
    assert code(mcp_mod.status_problem("starting")) == 409
    assert code(mcp_mod.status_problem("done")) == 409
    assert code("could not start a computer: Too many live computers") == 429
    assert code("the computer could not start (run x)") == 502
    assert code("the computer did not answer: timeout") == 502
    assert code("not in your Files: a.txt. Use upload_link first") == 400
    assert code("anything from the host", default=502) == 502
