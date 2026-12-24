"""The preview converters in the real desktop image. Run with `pytest -m docker`.

The container is started like a run's (read-only root, noexec tmpfs on /tmp and /home/agent, the agent user) but
with no network, and every source file is made inside it, so no user file is committed here."""

import json
import time
import uuid

import pytest

from host_agent.docker_runner import IMAGE, DockerRunner
from host_agent.preview import SCRIPTS

pytestmark = pytest.mark.docker

BUDGET = 120

SETUP = r"""
set -e
O=/home/agent/output
mkdir -p "$O/plans" /tmp/s && cd /tmp/s
export HOME=/tmp/s/home
L="/usr/lib/libreoffice/program/soffice --headless --norestore -env:UserInstallation=file:///tmp/s/lo"
printf 'A short report.\n' > report.txt
$L --convert-to odt report.txt >/dev/null
cp report.odt "$O/report.odt"; cp report.odt "$O/plans/لوحة 1.odt"; cp report.odt "$O/hang.odt"
python3 - <<'PY'
cells = lambda row: "".join(f'<table:table-cell office:value-type="string"><text:p>{v}</text:p></table:table-cell>' for v in row)
tables = []
for t in range(25):
    rows = 5000 if t == 0 else 2
    body = "".join(f"<table:table-row>{cells([f'r{r}c{c}' for c in range(3)])}</table:table-row>" for r in range(rows))
    tables.append(f'<table:table table:name="Sheet {t + 1}">{body}</table:table>')
open("/tmp/s/book.fods", "w").write(
    '<?xml version="1.0" encoding="UTF-8"?><office:document xmlns:office="urn:oasis:names:tc:opendocument:xmlns:office:1.0"'
    ' xmlns:table="urn:oasis:names:tc:opendocument:xmlns:table:1.0" xmlns:text="urn:oasis:names:tc:opendocument:xmlns:text:1.0"'
    ' office:version="1.2" office:mimetype="application/vnd.oasis.opendocument.spreadsheet"><office:body><office:spreadsheet>'
    + "".join(tables) + "</office:spreadsheet></office:body></office:document>"
)
PY
$L --convert-to ods book.fods >/dev/null && cp book.ods "$O/book.ods"
freecadcmd -c "import Part; Part.makeBox(10, 20, 30).exportStep('$O/box.step')" >/dev/null
blender --background --factory-startup --python-expr "import bpy; bpy.ops.wm.save_as_mainfile(filepath='$O/cube.blend')" >/dev/null 2>&1
printf '0\nSECTION\n2\nENTITIES\n0\nLINE\n8\n0\n10\n0.0\n20\n0.0\n30\n0.0\n11\n100.0\n21\n50.0\n31\n0.0\n0\nENDSEC\n0\nEOF\n' > "$O/plan.dxf"
printf '<svg xmlns="http://www.w3.org/2000/svg" width="200" height="100"><rect width="200" height="100" fill="teal"/></svg>' > "$O/logo.svg"
printf '<html><body><h1>Report</h1><script>document.write("x")</script></body></html>' > "$O/page.html"
ffmpeg -hide_banner -loglevel error -f lavfi -i testsrc=duration=3:size=640x360 -y "$O/clip.webm"
printf '{"type":"FeatureCollection","features":[{"type":"Feature","properties":{},"geometry":{"type":"Polygon","coordinates":[[[0,0],[1,0],[1,1],[0,0]]]}}]}' > roads.geojson
ogr2ogr -f GPKG "$O/roads.gpkg" roads.geojson
gimp-console -i -d -f --batch-interpreter=plug-in-script-fu-eval -b '(let* ((img (car (gimp-image-new 300 200 RGB))) (l (car (gimp-layer-new img "bg" 300 200 RGB-IMAGE 100 LAYER-MODE-NORMAL)))) (gimp-image-insert-layer img l 0 0) (gimp-drawable-fill l FILL-WHITE) (gimp-file-save RUN-NONINTERACTIVE img "/home/agent/output/art.xcf"))' -b '(gimp-quit 0)' >/dev/null 2>&1
ffmpeg -hide_banner -loglevel error -f lavfi -i color=red:s=64x64 -frames:v 1 -y red.png
python3 -c "import zipfile; z = zipfile.ZipFile('$O/paint.kra', 'w'); z.write('red.png', 'mergedimage.png'); z.close()"
printf 'not a preview\n' > "$O/notes.kdenlive"
printf 'x' > "$O/.~lock.report.odt#"
"""

EXPECTED = {
    "report.odt": {"preview.pdf", "thumb.png"},
    "plans/لوحة 1.odt": {"preview.pdf", "thumb.png"},
    "box.step": {"model.glb", "thumb.png"},
    "cube.blend": {"model.glb", "thumb.png"},
    "plan.dxf": {"preview.pdf", "thumb.png"},
    "logo.svg": {"thumb.png"},
    "page.html": {"preview.pdf", "thumb.png"},
    "clip.webm": {"preview.mp4"},
    "roads.gpkg": {"thumb.png"},
    "art.xcf": {"thumb.png"},
    "paint.kra": {"thumb.png"},
}


@pytest.fixture
def desk():
    import docker

    client = docker.from_env()
    c = client.containers.run(
        IMAGE,
        entrypoint=["sleep", "infinity"],
        name=f"preview-test-{uuid.uuid4().hex[:8]}",
        user="1000",
        network_mode="none",
        read_only=True,
        tmpfs={"/tmp": "rw,noexec,size=2g", "/home/agent": "rw,noexec,size=8g,uid=1000"},
        shm_size="2g",
        detach=True,
    )
    try:
        yield DockerRunner(wsl_gpu=False), c
    finally:
        c.remove(force=True)


def _listing(r, c, root: str) -> list[str]:
    code, out = r.exec_wait(c, ["find", root, "-type", "f", "-printf", "%P\\n"])
    assert code == 0, out
    return sorted(out.decode().split("\n")[:-1])


def test_previews_in_the_desktop_image(desk):
    r, c = desk
    code, out = r.exec_wait(c, ["bash", "-c", SETUP])
    assert code == 0, out.decode(errors="replace")[-2000:]
    # The user's LibreOffice is still open at run end: the preview's own profile must not clash with it.
    r.exec_wait(c, ["sh", "-c", "HOME=/home/agent nohup /usr/local/bin/soffice --headless >/dev/null 2>&1 &"])
    r.put_files(c, SCRIPTS)
    sources = _listing(r, c, "/home/agent/output")

    began = time.monotonic()
    cmd = ["env", "PREVIEW_TEST_HANG=hang.odt", "python3", "/tmp/preview/preview.py", "--budget", str(BUDGET), *sources]
    code, out = r.exec_wait(c, cmd)
    took = time.monotonic() - began
    assert code == 0, out.decode(errors="replace")[-2000:]
    result = json.loads(out.decode().strip().splitlines()[-1])

    assert took < BUDGET + 15
    assert result["failed"] == ["hang.odt"], out.decode(errors="replace")[-3000:]
    made = _listing(r, c, "/tmp/preview/out")
    for source, names in EXPECTED.items():
        assert {m[len(source) + 1 :] for m in made if m.startswith(source + "/")} == names, source
    sheets = sorted(m for m in made if m.startswith("book.ods/sheets/"))
    assert len(sheets) == 20
    assert sheets[0] == "book.ods/sheets/01 Sheet 1.csv" and sheets[-1] == "book.ods/sheets/20 Sheet 20.csv"
    assert "book.ods/thumb.png" not in made  # the page draws a sheet's tile from its first CSV
    code, out = r.exec_wait(c, ["wc", "-l", "/tmp/preview/out/book.ods/sheets/01 Sheet 1.csv"])
    assert int(out.split()[0]) == 1000
    assert not any(m.startswith(("hang.odt/", "notes.kdenlive/", ".~lock")) for m in made)
    assert _listing(r, c, "/home/agent/output") == sources  # nothing written beside the outputs
    assert sorted(path for path, _size, f in r.iter_previews(c) if f.read() is not None) == made
