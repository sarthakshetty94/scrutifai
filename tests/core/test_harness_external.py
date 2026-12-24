"""The model-free `external` harness (core/slots/harness/external.py): a ScrutifAI desktop driven only by the user's own
Claude Code. It has no model, so ScrutifAI makes no model call for it.
The web app cannot start one."""

import asyncio

import core.slots  # noqa: F401  (registers options)
from core.registry import get, options
from core.run_config import RunConfig, validate


def _cfg(**kw):
    return validate(RunConfig(harness="external", **kw))


def test_registered_and_config_valid():
    assert "external" in options("harness")
    cfg = _cfg()
    assert cfg.harness == "external"


async def test_harness_has_no_model_and_no_files():
    h = get("harness", "external")(_cfg())
    assert h.model_free is True
    assert h.config_files(_cfg(), "http://gw", "sgw_x") == {}
    assert h.serve_command() == ["true"]
    assert await h.start("http://run-x:4096") is False
    await h.send("anything")  # goes nowhere
    await h.interrupt()
    h.clear_retry()
    assert h.session_ids() == {}


async def test_events_stay_open_until_cancelled():
    h = get("harness", "external")(_cfg())

    async def drain():
        return [ev async for ev in h.events()]

    task = asyncio.create_task(drain())
    await asyncio.sleep(0.05)
    assert not task.done()
    task.cancel()
