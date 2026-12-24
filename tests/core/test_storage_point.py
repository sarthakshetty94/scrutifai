"""The storage point (core/extensions.py `StoragePolicy`): open mode has no storage quota, and a computer's output
limit is the machine cap (`max_output_bytes`), which is none (0) unless it is set."""

from api import auth
from api.routes import runs
from api.routes.runs import CreateRun
from core.hostproto import StartRun
from core.settings import settings
from tests.api.test_mcp import hub  # noqa: F401  (fixture)
from tests.api.test_runs import add_host

DEV = {"X-Dev-User": "a@example.com"}


async def test_open_mode_has_no_storage_quota(client, db, monkeypatch):
    monkeypatch.setattr(settings, "dev_auth", True)
    monkeypatch.setattr(settings, "max_output_bytes", 10**12)
    r = await client.get("/files", headers=DEV)
    assert r.json()["quota"] is None
    big = b"x" * (1024**3 + 1)  # above the hosted free plan's 1 GiB
    assert (await client.put("/files/big.bin", content=big, headers=DEV)).status_code == 200


async def test_open_mode_has_no_output_limit_unless_one_is_set(db, hub, monkeypatch):  # noqa: F811
    monkeypatch.setattr(settings, "max_output_bytes", 0)  # the default
    await add_host(db, total=1)
    user = await auth.user_for_email(db, "a@example.com")
    await runs.start_run(db, hub, user.id, CreateRun(task_text="t", config={"harness": "external"}))
    await db.commit()
    assert hub.sent(StartRun)[0].output_limit_bytes is None  # None: the host saves every file


async def test_open_mode_output_limit_is_the_machine_cap(db, hub, monkeypatch):  # noqa: F811
    monkeypatch.setattr(settings, "max_output_bytes", 10**9)
    await add_host(db, total=1)
    user = await auth.user_for_email(db, "a@example.com")
    await runs.start_run(db, hub, user.id, CreateRun(task_text="t", config={"harness": "external"}))
    await db.commit()
    start = hub.sent(StartRun)[0]
    assert start.output_limit_bytes == 10**9
