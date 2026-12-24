"""desktop_mcp.py's app list: a computer built from the base image and app packs names only the programs it has,
read from /etc/scrutifai/base.json and packs.json. The full image and the hosted service keep their texts."""

import importlib.util
import json
from pathlib import Path

import pytest

PATH = Path(__file__).resolve().parents[2] / "images" / "linux-desktop-v1" / "desktop_mcp.py"
PROMISED = ("librecad", "freecad", "Blender", "JOSM", "sweethome3d")  # programs the full image's texts name

BASE = {"version": "1.0.0", "apps": [
    {"name": "LibreOffice Calc", "about": "spreadsheets", "command": "libreoffice --calc", "window": "LibreOffice Calc"},
    {"name": "Python 3", "command": "python3", "check": "python3 --version"},
]}
PACKS = {"base": "1.0.0", "packs": [
    {"id": "blender", "name": "Blender", "version": "5.3.0", "installed_mb": 1400, "apps": [
        {"name": "Blender", "about": "3D modelling", "command": "blender", "window": "Blender"}]},
]}


def load(monkeypatch, etc: Path | None = None, addon: str | None = None):
    """desktop_mcp.py as a fresh module, as the server loads it (definitions only)."""
    monkeypatch.setenv("SCRUTIFAI_ETC", str(etc) if etc else str(Path(__file__).parent / "no-such-folder"))
    if addon is None:
        monkeypatch.delenv("SCRUTIFAI_ADDON", raising=False)
    else:
        monkeypatch.setenv("SCRUTIFAI_ADDON", addon)
    spec = importlib.util.spec_from_file_location("desktop_mcp_under_test", PATH)
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


@pytest.fixture
def etc(tmp_path):
    (tmp_path / "base.json").write_text(json.dumps(BASE), encoding="utf-8")
    (tmp_path / "packs.json").write_text(json.dumps(PACKS), encoding="utf-8")
    return tmp_path


def texts(module) -> str:
    return json.dumps(module.TOOLS)


def test_a_pack_computer_lists_only_what_it_has(monkeypatch, etc):
    m = load(monkeypatch, etc)
    assert m.MODULAR
    assert "apps" in [t["name"] for t in m.TOOLS]
    text = m.call("apps", {})[0]["text"]
    assert "- LibreOffice Calc, spreadsheets: `libreoffice --calc`" in text
    assert "Blender 5.3.0:" in text and "- Blender, 3D modelling: `blender`" in text
    assert "Python 3: `python3` [command line, no window]" in text
    assert "FreeCAD" not in text and "QGIS" not in text
    assert "not installed" in text and "scrutifai apps add" in text


def test_a_pack_computer_promises_no_program_in_its_tool_texts(monkeypatch, etc):
    m = load(monkeypatch, etc)
    for name in PROMISED:
        assert name not in texts(m), f"the tool texts name {name}, which may not be installed"


def test_base_only_computer(monkeypatch, tmp_path):
    (tmp_path / "base.json").write_text(json.dumps(BASE), encoding="utf-8")
    m = load(monkeypatch, tmp_path)
    assert m.MODULAR
    text = m.apps_text()
    assert "LibreOffice Calc" in text and "Blender" not in text


def test_open_app_on_a_missing_program_says_what_is_there(monkeypatch, etc):
    m = load(monkeypatch, etc)
    with pytest.raises(m.ToolError) as e:
        m.open_app({"command": "no-such-program-zz --flag"})
    msg = str(e.value)
    assert "no-such-program-zz is not on this computer" in msg
    assert "LibreOffice Calc" in msg and "Blender" in msg and "Python 3" not in msg
    assert "scrutifai apps add" in msg


def test_unreadable_files_count_as_nothing(monkeypatch, tmp_path):
    (tmp_path / "base.json").write_text(json.dumps(BASE), encoding="utf-8")
    (tmp_path / "packs.json").write_text("{not json", encoding="utf-8")
    m = load(monkeypatch, tmp_path)
    assert [s for s, _, _ in m.installed()] == ["base"]
    (tmp_path / "packs.json").write_text(json.dumps({"packs": [
        "x", {"id": 3}, {"id": "odd", "apps": [{"name": "No command"}, 7, {"name": "Ok", "command": "ok"}]}]}))
    assert m.installed()[1:] == [("odd", "", [{"name": "Ok", "command": "ok"}])]


def test_the_open_server_reads_the_pack_texts(monkeypatch):
    """Outside any image (no base.json, no /opt/desk) and not hosted: the server's tool list for the open edition."""
    m = load(monkeypatch)
    assert m.MODULAR
    assert "apps" in [t["name"] for t in m.TOOLS]
    for name in PROMISED:
        assert name not in texts(m)
    assert "no list of its programs" in m.apps_text()


def test_the_hosted_server_keeps_the_full_image_texts(monkeypatch):
    m = load(monkeypatch, addon="hosted")
    assert not m.MODULAR
    names = [t["name"] for t in m.TOOLS]
    assert "apps" not in names
    by = {t["name"]: t["description"] for t in m.TOOLS}
    assert "'librecad', 'freecad /home/agent/files/part.FCStd'" in by["open_app"]
    assert "Blender, Java apps such as JOSM" in by["elements"]
    assert "librecad, sweethome3d" in by["close_app"]
    assert names == ["screenshot", "click", "move", "drag", "scroll", "type", "key", "zoom", "batch", "elements",
                     "wait", "open_app", "close_app", "wait_for", "check_file", "finish"]
