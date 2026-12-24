import sys
import types

import pytest
from fastapi import APIRouter

from core.extensions import Extensions, load_addon


def test_no_addon_is_the_open_edition():
    e = Extensions()
    load_addon(None, e)
    assert e.loaded is None and e.routers == []


def test_missing_addon_fails_loudly():
    with pytest.raises(RuntimeError, match="add-on 'nope' not found"):
        load_addon("nope", Extensions())


@pytest.mark.parametrize("name", ["", "  "])
def test_empty_addon_fails_loudly_and_names_the_setting(name):
    # Set but empty is a broken hosted env, never the open edition (that is unset).
    e = Extensions()
    with pytest.raises(RuntimeError, match="SCRUTIFAI_ADDON is empty"):
        load_addon(name, e)
    assert e.loaded is None


def test_install_runs_once(monkeypatch):
    calls = []
    fake = types.ModuleType("fake_addon")
    fake.install = lambda e: (calls.append(1), e.routers.append(APIRouter()))
    monkeypatch.setitem(sys.modules, "fake_addon", fake)
    e = Extensions()
    load_addon("fake_addon", e)
    load_addon("fake_addon", e)
    assert calls == [1] and len(e.routers) == 1


def test_a_second_different_addon_is_refused(monkeypatch):
    for name in ("one_addon", "two_addon"):
        m = types.ModuleType(name)
        m.install = lambda e: None
        monkeypatch.setitem(sys.modules, name, m)
    e = Extensions()
    load_addon("one_addon", e)
    with pytest.raises(RuntimeError):
        load_addon("two_addon", e)


def test_an_addon_whose_own_import_fails_raises_that_error(monkeypatch, tmp_path):
    (tmp_path / "broken_addon.py").write_text("import not_a_real_module_xyz\n")
    monkeypatch.syspath_prepend(str(tmp_path))
    with pytest.raises(ModuleNotFoundError, match="not_a_real_module_xyz"):
        load_addon("broken_addon", Extensions())
