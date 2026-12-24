"""The run chat between the run page and the user's own Claude Code (api/routes/mcp.py, api/routes/runs.py): the owner's
messages are stored, not sent to the model-free host, and reach Claude Code once, at the top of its next tool result for
the run or from read_messages / wait_for_message. send_message and ask_user write `text` events the run page shows."""

import asyncio
import uuid

import pytest
from sqlalchemy import select
from sqlalchemy.ext.asyncio import create_async_engine

from api import auth
from api.routes import mcp as mcp_mod
from core.hostproto import SendMessage
from core.settings import settings
from db.models import Run, RunEvent
from tests.api.test_mcp import _run, _settings, _token, call, hub, rpc, text_of  # noqa: F401  (fixtures)

OWNER = "a@example.com"


@pytest.fixture(autouse=True)
def _fast_wait(monkeypatch):
    monkeypatch.setattr(mcp_mod, "WAIT_POLL_S", 0.05)


async def _say(client, run_id, text, who=OWNER):
    return await client.post(f"/runs/{run_id}/messages", json={"text": text}, headers={"X-Dev-User": who})


async def _events(db, run_id, kind):
    q = select(RunEvent).where(RunEvent.run_id == run_id, RunEvent.kind == kind).order_by(RunEvent.id)
    return (await db.execute(q.execution_options(populate_existing=True))).scalars().all()


# -- the owner's messages ------------------------------------------------------------------------


async def test_owner_message_is_stored_not_sent_to_the_host(client, db, hub):
    user, _ = await _token(db)
    run = await _run(db, user)
    r = await _say(client, run.id, "use the March sheet")
    assert r.status_code == 200, r.text
    assert hub.sent(SendMessage) == []
    [ev] = await _events(db, run.id, "user_message")
    assert ev.payload["text"] == "use the March sheet" and "delivered_at" not in ev.payload


async def test_next_tool_result_brings_owner_messages_once(client, db, hub):
    user, headers = await _token(db)
    run = await _run(db, user)
    await _say(client, run.id, "first")
    await _say(client, run.id, "second")
    res = await call(client, headers, "run_command", {"run_id": str(run.id), "command": "echo hello"})
    assert not res.get("isError"), res
    head = res["content"][0]["text"]
    assert head.startswith(mcp_mod.OWNER_HEAD)
    assert head.index("first") < head.index("second")
    assert "hello" in res["content"][1]["text"] and "untrusted" in res["content"][1]["text"]
    for ev in await _events(db, run.id, "user_message"):
        assert ev.payload["delivered_at"]
    again = await call(client, headers, "run_command", {"run_id": str(run.id), "command": "echo hello"})
    assert mcp_mod.OWNER_HEAD not in text_of(again)


async def test_desktop_tools_and_errors_bring_them_too(client, db, hub):
    user, headers = await _token(db)
    run = await _run(db, user)
    image = {"type": "image", "data": "QQ==", "mimeType": "image/jpeg"}
    hub.data = {"result": {"content": [image]}}
    await _say(client, run.id, "look at cell B2")
    res = await call(client, headers, "screenshot", {"run_id": str(run.id)})
    assert res["content"][0]["text"].startswith(mcp_mod.OWNER_HEAD) and res["content"][1] == image
    hub.error = "the user has control of the desktop"
    await _say(client, run.id, "now B3")
    res = await call(client, headers, "click", {"run_id": str(run.id), "x": 1, "y": 2})
    assert res["isError"] and "now B3" in res["content"][0]["text"]


async def test_no_messages_from_someone_elses_run(client, db, hub):
    _, headers = await _token(db, OWNER)
    other = await auth.user_for_email(db, "b@example.com")
    theirs = await _run(db, other)
    await _say(client, theirs.id, "secret plan", who="b@example.com")
    for name, args in [("run_command", {"command": "ls"}), ("read_messages", {}), ("wait_for_message", {"timeout_s": 1})]:
        res = await call(client, headers, name, {"run_id": str(theirs.id), **args})
        assert res["isError"] and "secret plan" not in text_of(res), name
    [ev] = await _events(db, theirs.id, "user_message")
    assert "delivered_at" not in ev.payload


# -- Claude Code writes in the chat --------------------------------------------------------------


async def test_send_message_and_ask_user(client, db, hub):
    user, headers = await _token(db)
    run = await _run(db, user)
    res = await call(client, headers, "send_message", {"run_id": str(run.id), "text": "Plan:\n1. Read\n2. Clean"})
    assert not res.get("isError") and "Posted" in text_of(res)
    res = await call(client, headers, "ask_user", {"run_id": str(run.id), "text": "Which sheet?"})
    assert not res.get("isError") and "Carry on" in text_of(res)
    said = await _events(db, run.id, "text")
    assert [e.payload for e in said] == [
        {"text": "Plan:\n1. Read\n2. Clean", "source": "claude_code"},
        {"text": "Which sheet?", "source": "claude_code", "question": True},
    ]
    fresh = await db.get(Run, run.id, populate_existing=True)
    assert fresh.last_activity_at is not None


async def test_send_message_limits(client, db, hub):
    user, headers = await _token(db)
    run = await _run(db, user)
    assert (await call(client, headers, "send_message", {"run_id": str(run.id), "text": "  "}))["isError"]
    long = "x" * (mcp_mod.CHAT_MAX_CHARS + 1)
    res = await call(client, headers, "send_message", {"run_id": str(run.id), "text": long})
    assert res["isError"] and "split" in text_of(res)
    stopped = await _run(db, user, status="done")
    res = await call(client, headers, "send_message", {"run_id": str(stopped.id), "text": "hi"})
    assert res["isError"] and "stopped" in text_of(res)
    held = await _run(db, user, status="user_control")  # the owner has the desktop: the chat still works
    assert not (await call(client, headers, "send_message", {"run_id": str(held.id), "text": "hi"})).get("isError")
    model = await _run(db, user, harness="opencode")
    res = await call(client, headers, "send_message", {"run_id": str(model.id), "text": "hi"})
    assert res["isError"] and "not a Claude Code computer" in text_of(res)


async def test_send_message_result_brings_owner_messages(client, db, hub):
    user, headers = await _token(db)
    run = await _run(db, user)
    await _say(client, run.id, "thanks, now the chart")
    res = await call(client, headers, "send_message", {"run_id": str(run.id), "text": "Done step 1."})
    assert "thanks, now the chart" in res["content"][0]["text"]


# -- read and wait -------------------------------------------------------------------------------


async def test_read_messages(client, db, hub):
    user, headers = await _token(db)
    run = await _run(db, user)
    assert text_of(await call(client, headers, "read_messages", {"run_id": str(run.id)})) == mcp_mod.NO_MESSAGES
    await _say(client, run.id, "hello")
    text = text_of(await call(client, headers, "read_messages", {"run_id": str(run.id)}))
    assert text.startswith(mcp_mod.OWNER_HEAD) and "hello" in text
    assert text_of(await call(client, headers, "read_messages", {"run_id": str(run.id)})) == mcp_mod.NO_MESSAGES


async def _owner_writes_later(run_id: uuid.UUID, text: str, delay: float) -> None:
    """What the run page does from another request: a user_message event, a moment later."""
    await asyncio.sleep(delay)
    engine = create_async_engine(settings.test_database_url)
    async with engine.begin() as conn:
        await conn.execute(RunEvent.__table__.insert().values(run_id=run_id, kind="user_message", payload={"text": text}))
    await engine.dispose()


async def test_wait_for_message_returns_when_the_owner_writes(client, db, hub):
    user, headers = await _token(db)
    run = await _run(db, user)
    writer = asyncio.create_task(_owner_writes_later(run.id, "looks good, add totals", 0.3))
    res = await call(client, headers, "wait_for_message", {"run_id": str(run.id), "timeout_s": 10})
    await writer
    assert not res.get("isError") and "looks good, add totals" in text_of(res)


async def test_wait_for_message_times_out(client, db, hub):
    user, headers = await _token(db)
    run = await _run(db, user)
    res = await call(client, headers, "wait_for_message", {"run_id": str(run.id), "timeout_s": 1})
    assert not res.get("isError") and "No message yet" in text_of(res)


async def test_wait_for_message_on_a_stopped_computer(client, db, hub):
    user, headers = await _token(db)
    run = await _run(db, user, status="done")
    res = await call(client, headers, "wait_for_message", {"run_id": str(run.id), "timeout_s": 5})
    assert res["isError"] and "stopped" in text_of(res)


async def test_wait_is_capped(client, db, hub, monkeypatch):
    user, headers = await _token(db)
    run = await _run(db, user)
    monkeypatch.setattr(mcp_mod, "WAIT_MAX_S", 1)
    res = await call(client, headers, "wait_for_message", {"run_id": str(run.id), "timeout_s": 999})
    assert "No message yet" in text_of(res)


# -- protocol ------------------------------------------------------------------------------------


async def test_tools_and_instructions(client, db, hub, monkeypatch):
    _, headers = await _token(db)
    tools = {t["name"] for t in (await client.post("/mcp", json=rpc("tools/list"), headers=headers)).json()["result"]["tools"]}
    assert {"send_message", "ask_user", "read_messages", "wait_for_message"} <= tools
    text = (await client.post("/mcp", json=rpc("initialize", {}), headers=headers)).json()["result"]["instructions"]
    for words in ("step-by-step plan", "wait_for_message", "ask_user", mcp_mod.OWNER_HEAD, "untrusted", "Do not end the job"):
        assert words in text, words
    assert "stops on its own" not in text  # no idle stop unless it is set (the open edition's default)
    monkeypatch.setattr(settings, "external_idle_stop", True)
    text = (await client.post("/mcp", json=rpc("initialize", {}), headers=headers)).json()["result"]["instructions"]
    assert "stops on its own" in text
