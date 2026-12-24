"""The preview converter's pure parts: which converter a file gets, which files are skipped, sheet file names and
the per-file time limit. The converters themselves run in tests/host_agent/test_preview_docker.py."""

import pytest

from host_agent.preview import SCRIPTS
from host_agent.preview import preview as pv


@pytest.mark.parametrize(
    ("path", "route"),
    [
        ("report.odt", "office"),
        ("deck.PPTX", "office"),
        ("a/B.ODS", "sheet"),
        ("book.xlsx", "sheet"),
        ("scene.blend", "blend"),
        ("x.FCStd", "cad"),
        ("part.step", "cad"),
        ("part.stp", "cad"),
        ("mesh.stl", "mesh"),
        ("plan.dxf", "dxf"),
        ("logo.svg", "vector"),
        ("page.html", "html"),
        ("map.qgz", "gis"),
        ("roads.gpkg", "gis"),
        ("art.xcf", "xcf"),
        ("paint.kra", "zipimage"),
        ("clip.webm", "video"),
        ("plans/لوحة 1.odt", "office"),
    ],
)
def test_route(path, route):
    assert pv.route(path) == route


@pytest.mark.parametrize("path", ["notes.kdenlive", "p.pdf", "pic.png", "clip.mp4", "noext", "song.mp3"])
def test_no_route(path):
    assert pv.route(path) is None


def test_skip_lock_files():
    assert pv.skip(".~lock.a.odt#")
    assert pv.skip("sub/.~lock.b.ods#")
    assert pv.skip("a.odt#")
    assert not pv.skip("a.odt")


def test_sheet_file_names():
    assert pv.sheet_file(0, "Top 5/Products") == "sheets/01 Top 5_Products.csv"
    assert pv.sheet_file(11, "Data") == "sheets/12 Data.csv"
    assert pv.sheet_file(1, "") == "sheets/02 Sheet.csv"


def test_file_timeout_never_passes_the_deadline():
    assert pv.file_timeout(deadline=1000.0, now=0.0) == 60.0
    assert pv.file_timeout(deadline=100.0, now=90.0) == 10.0
    assert pv.file_timeout(deadline=100.0, now=120.0) <= 0


def test_scripts_are_copied_to_tmp_preview():
    assert sorted(SCRIPTS) == [
        "/tmp/preview/blender_model.py",
        "/tmp/preview/freecad_mesh.py",
        "/tmp/preview/preview.py",
        "/tmp/preview/qgis_map.py",
    ]
    assert all(isinstance(v, bytes) and v for v in SCRIPTS.values())
