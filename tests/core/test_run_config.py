import subprocess
import sys
import uuid
from datetime import datetime, timezone
from pathlib import Path

import pydantic
import pytest

import core.slots  # noqa: F401  (registers options)
from api import auth
from core.registry import UnknownOption, get, options
from core.run_config import ClientRunConfig, ConfigError, RunConfig, validate
from core.settings import settings
from core.slots.app_launch.apps import APPS
from db.models import Run

DEV = {"X-Dev-User": "a@example.com"}


async def _computer_row(db, config: dict) -> uuid.UUID:
    user = await auth.user_for_email(db, "a@example.com")
    rid = uuid.uuid4()
    db.add(Run(id=rid, user_id=user.id, status="stopped", config=config, task_text="t", started_at=datetime.now(timezone.utc)))
    await db.commit()
    return rid


def test_default_run_config_is_an_external_cpu_computer():
    cfg = validate(RunConfig())
    assert (cfg.harness, cfg.hardware, cfg.image, cfg.app_launch) == ("external", "cpu", "linux-desktop-v1", "agent")


def test_a_model_is_refused():
    with pytest.raises(pydantic.ValidationError):
        ClientRunConfig(model="claude-sonnet-5.5")


def test_unknown_harness_is_a_config_error():
    with pytest.raises(ConfigError) as e:
        validate(RunConfig(harness="opencode"))
    assert e.value.field == "harness"


def test_preferred_app_with_a_command_is_scripted():
    key = next(k for k, a in APPS.items() if a.command)
    assert validate(RunConfig(preferred_app=key)).app_launch == "scripted"


def test_unknown_preferred_app_rejected():
    with pytest.raises(ConfigError) as e:
        validate(RunConfig(preferred_app="notepad"))
    assert e.value.field == "preferred_app"


def test_app_launch_follows_preferred_app():
    assert validate(RunConfig(preferred_app="blender")).app_launch == "scripted"
    assert validate(RunConfig(app_launch="scripted")).app_launch == "agent"


def test_gpu_profile():
    assert get("hardware", "gpu").gpu is True
    assert get("hardware", "cpu").gpu is False


def test_unknown_option_and_options_list():
    with pytest.raises(UnknownOption):
        get("hardware", "tpu")
    assert options("harness") == ["external"]


def test_apps_cover_the_image():
    assert len(APPS) == 102  # the web Software page that listed them went with the job product (D6)
    assert {"librecad", "freecad", "blender", "qgis", "octave", "kdenlive", "chromium"} <= set(APPS)
    assert APPS["octave"].command == ["octave", "--gui"]
    assert APPS["pandoc"].command is None  # command-line tools are named to the agent, not opened


def test_core_slots_import_without_db():
    code = (
        "import sys\n"
        "sys.modules['db'] = None\n"
        "sys.modules['api'] = None\n"
        "import core.slots\n"
    )
    r = subprocess.run([sys.executable, "-c", code], capture_output=True, text=True, cwd=Path(__file__).parents[2])
    assert r.returncode == 0, r.stderr


async def test_old_run_config_reads_back(client, db, monkeypatch):
    monkeypatch.setattr(settings, "dev_auth", True)
    rid = await _computer_row(db, config={"harness": "opencode", "model": "claude-sonnet-5.5", "reasoning": "high"})
    r = await client.get(f"/runs/{rid}", headers=DEV)
    assert r.status_code == 200 and r.json()["config"]["model"] == "claude-sonnet-5.5"
