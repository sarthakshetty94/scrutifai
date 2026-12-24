"""Make in-page previews of a run's output files, inside the run's desktop container at run end.

Run as the agent user: python3 /tmp/preview/preview.py --budget <seconds> <output path>...

Paths are relative to /home/agent/output. Each file's previews go to /tmp/preview/out/<output path>/:
thumb.png, preview.pdf, preview.mp4, model.glb or sheets/NN <sheet name>.csv. Prints one JSON line
{"done": [...], "failed": [...], "skipped": [...]}.

Stdlib only: this runs on the container's own Python 3.11. Every converter works on a copy of the file in its own
folder under /tmp/preview/work, never in /home/agent/output (LibreCAD writes its PDF next to the source). Each file
gets at most PER_FILE seconds and the whole step ends by the budget; a converter past its time is killed with its
whole process group.
"""

from __future__ import annotations

import argparse
import csv
import json
import os
import re
import shutil
import signal
import subprocess
import sys
import time
import zipfile
from pathlib import Path

SRC = Path("/home/agent/output")
ROOT = Path("/tmp/preview")
OUT = ROOT / "out"
WORK = ROOT / "work"
SOFFICE = "/usr/lib/libreoffice/program/soffice"  # not the /usr/local/bin wrapper, which opens the desktop's UNO socket
LO = ["--headless", "--norestore", "--nologo", f"-env:UserInstallation=file://{ROOT}/lo"]

PER_FILE = 60.0
MAX_SOURCE_BYTES = 500 * 1024 * 1024
MAX_SET_BYTES = 50 * 1024 * 1024
MAX_SHEETS = 20
SHEET_ROWS = 1000
SHEET_COLS = 100
THUMB = 800

ROUTES = {
    **dict.fromkeys(("odt", "docx", "doc", "rtf", "fodt", "odp", "pptx", "ppt", "odg", "fodp"), "office"),
    **dict.fromkeys(("ods", "xlsx", "xls", "fods"), "sheet"),
    "blend": "blend",
    **dict.fromkeys(("fcstd", "step", "stp", "iges", "igs"), "cad"),
    **dict.fromkeys(("stl", "obj", "ply"), "mesh"),
    "dxf": "dxf",
    **dict.fromkeys(("svg", "eps"), "vector"),
    **dict.fromkeys(("html", "htm"), "html"),
    **dict.fromkeys(("qgz", "qgs", "gpkg", "shp", "geojson"), "gis"),
    **dict.fromkeys(("xcf", "psd"), "xcf"),
    **dict.fromkeys(("kra", "ora"), "zipimage"),
    **dict.fromkeys(("mov", "webm", "mkv", "avi"), "video"),
}


def route(path: str) -> str | None:
    """The converter for a file, by extension. None: shown as it is, or no converter."""
    name = path.rsplit("/", 1)[-1]
    return ROUTES.get(name.rsplit(".", 1)[-1].lower()) if "." in name else None


def skip(path: str) -> bool:
    """Office lock files (".~lock.x.odt#") are left by open documents, not made by the agent."""
    name = path.rsplit("/", 1)[-1]
    return name.startswith(".~lock") or name.endswith("#")


def sheet_file(index: int, name: str) -> str:
    safe = re.sub(r"[\\/\x00-\x1f]", "_", name).strip() or "Sheet"
    return f"sheets/{index + 1:02d} {safe}.csv"


def file_timeout(deadline: float, now: float) -> float:
    """Seconds one file may take: PER_FILE, or less when the step's deadline comes first."""
    return min(PER_FILE, deadline - now)


class Timeout(Exception):
    pass


class Failed(Exception):
    pass


def _env() -> dict[str, str]:
    env = dict(os.environ)
    for d in ("home", "tmp", "xdg"):
        (ROOT / d).mkdir(parents=True, exist_ok=True)
    (ROOT / "xdg").chmod(0o700)
    env.update(HOME=str(ROOT / "home"), TMPDIR=str(ROOT / "tmp"), XDG_RUNTIME_DIR=str(ROOT / "xdg"), QT_QPA_PLATFORM="offscreen")
    env.pop("DISPLAY", None)
    return env


def run(cmd: list[str], until: float, cwd: Path | None = None) -> str:
    """Run a converter until `until` (monotonic). Kills its process group and raises Timeout when time is up,
    raises Failed on a non-zero exit. Returns stdout and stderr together."""
    left = until - time.monotonic()
    if left <= 0:
        raise Timeout
    p = subprocess.Popen(
        cmd, stdout=subprocess.PIPE, stderr=subprocess.STDOUT, stdin=subprocess.DEVNULL, cwd=cwd, env=_env(),
        start_new_session=True,
    )
    try:
        out, _ = p.communicate(timeout=left)
    except subprocess.TimeoutExpired:
        os.killpg(p.pid, signal.SIGKILL)
        p.communicate()
        raise Timeout from None
    text = out.decode("utf-8", "replace")
    if p.returncode != 0:
        raise Failed(f"{cmd[0]} exited {p.returncode}: {text[-300:]}")
    return text


def _one(found: list[Path], what: str) -> Path:
    if not found:
        raise Failed(f"no {what} written")
    return found[0]


def pdf_thumb(pdf: Path, dest: Path, until: float) -> None:
    run(
        ["gs", "-q", "-dSAFER", "-dBATCH", "-dNOPAUSE", "-sDEVICE=png16m", "-dFirstPage=1", "-dLastPage=1",
         "-dPDFFitPage", f"-g{THUMB}x{THUMB}", f"-sOutputFile={dest / 'thumb.png'}", str(pdf)],
        until,
    )


def office(src: Path, dest: Path, work: Path, until: float, html: bool = False) -> None:
    to = "pdf:writer_web_pdf_Export" if html else "pdf"
    run([SOFFICE, *LO, "--convert-to", to, "--outdir", str(work / "pdf"), str(src)], until)
    pdf = _one(sorted((work / "pdf").glob("*.pdf")), "PDF")
    shutil.move(str(pdf), dest / "preview.pdf")
    pdf_thumb(dest / "preview.pdf", dest, until)


def sheet(src: Path, dest: Path, work: Path, until: float) -> None:
    # Filter option 12 (-1) writes every sheet to its own file, named <stem>-<sheet>.csv.
    csv_filter = "csv:Text - txt - csv (StarCalc):44,34,76,1,,0,false,true,false,false,false,-1"
    said = run([SOFFICE, *LO, "--convert-to", csv_filter, "--outdir", str(work / "csv"), str(src)], until)
    order = [(m.group(1), Path(m.group(2))) for m in re.finditer(r"Writing sheet (.*?) -> (.*\.csv)", said)]
    if not order:  # a single sheet may be written without naming it
        order = [("Sheet", p) for p in sorted((work / "csv").glob("*.csv"))]
    if not order:
        raise Failed("no CSV written")
    (dest / "sheets").mkdir()
    for i, (name, path) in enumerate(order[:MAX_SHEETS]):
        with open(path, newline="", encoding="utf-8", errors="replace") as f, open(
            dest / sheet_file(i, name), "w", newline="", encoding="utf-8"
        ) as g:
            w = csv.writer(g)
            for n, row in enumerate(csv.reader(f)):
                if n >= SHEET_ROWS:
                    break
                w.writerow(row[:SHEET_COLS])


def blender(src: Path, dest: Path, until: float) -> None:
    run(["blender", "--background", "--factory-startup", "--python", str(ROOT / "blender_model.py"), "--", str(src), str(dest)], until)
    for name in ("model.glb", "thumb.png"):
        if not (dest / name).is_file():
            raise Failed(f"blender wrote no {name}")


def cad(src: Path, dest: Path, work: Path, until: float) -> None:
    stl = work / "mesh.stl"
    code = f"import sys; sys.argv = ['freecad_mesh', {str(src)!r}, {str(stl)!r}]; exec(open({str(ROOT / 'freecad_mesh.py')!r}).read())"
    run(["freecadcmd", "-c", code], until)
    if not stl.is_file() or stl.stat().st_size == 0:
        raise Failed("FreeCAD wrote no mesh")
    blender(stl, dest, until)


def dxf(src: Path, dest: Path, work: Path, until: float) -> None:
    run(["librecad", "dxf2pdf", src.name], until, cwd=work)  # writes <stem>.pdf beside the copy
    shutil.move(str(_one(sorted(work.glob("*.pdf")), "PDF")), dest / "preview.pdf")
    pdf_thumb(dest / "preview.pdf", dest, until)


def vector(src: Path, dest: Path, until: float) -> None:
    run(["inkscape", str(src), "--export-type=png", f"--export-filename={dest / 'thumb.png'}", f"--export-width={THUMB}"], until)


def gis(src: Path, dest: Path, until: float) -> None:
    run(["python3", str(ROOT / "qgis_map.py"), str(src), str(dest / "thumb.png")], until)


def xcf(src: Path, dest: Path, until: float) -> None:
    def q(p: Path) -> str:
        return '"' + str(p).replace("\\", "\\\\").replace('"', '\\"') + '"'

    out = dest / "thumb.png"
    batch = (
        f"(let* ((img (car (gimp-file-load RUN-NONINTERACTIVE {q(src)})))"
        f" (w (car (gimp-image-get-width img))) (h (car (gimp-image-get-height img))))"
        f" (if (> w {THUMB}) (gimp-image-scale img {THUMB} (max 1 (round (/ (* h {THUMB}) w)))))"
        f" (gimp-image-flatten img)"
        f" (gimp-file-save RUN-NONINTERACTIVE img {q(out)}))"
    )
    # GIMP 3 runs -b only with a named batch interpreter.
    run(["gimp-console", "-i", "-d", "-f", "--batch-interpreter=plug-in-script-fu-eval", "-b", batch, "-b", "(gimp-quit 0)"], until)


def zipimage(src: Path, dest: Path) -> None:
    with zipfile.ZipFile(src) as z:
        (dest / "thumb.png").write_bytes(z.read("mergedimage.png"))


def video(src: Path, dest: Path, until: float) -> None:
    run(
        ["ffmpeg", "-hide_banner", "-loglevel", "error", "-nostdin", "-i", str(src), "-t", "60",
         "-vf", "scale='min(1280,iw)':-2", "-c:v", "libx264", "-preset", "veryfast", "-pix_fmt", "yuv420p", "-an",
         "-movflags", "+faststart", "-y", str(dest / "preview.mp4")],
        until,
    )


def convert(kind: str, src: Path, dest: Path, work: Path, until: float) -> None:
    copy = work / src.name
    if kind != "gis" or src.suffix.lower() not in (".qgz", ".qgs"):  # a project finds its layers beside it
        shutil.copyfile(src, copy)
        src = copy
    if kind == "office":
        office(src, dest, work, until)
    elif kind == "html":
        office(src, dest, work, until, html=True)
    elif kind == "sheet":
        sheet(src, dest, work, until)
    elif kind in ("blend", "mesh"):
        blender(src, dest, until)
    elif kind == "cad":
        cad(src, dest, work, until)
    elif kind == "dxf":
        dxf(src, dest, work, until)
    elif kind == "vector":
        vector(src, dest, until)
    elif kind == "gis":
        gis(src, dest, until)
    elif kind == "xcf":
        xcf(src, dest, until)
    elif kind == "zipimage":
        zipimage(src, dest)
    elif kind == "video":
        video(src, dest, until)


def _size(d: Path) -> int:
    return sum(p.stat().st_size for p in d.rglob("*") if p.is_file())


def main(argv: list[str]) -> dict[str, list[str]]:
    ap = argparse.ArgumentParser()
    ap.add_argument("--budget", type=float, required=True)
    ap.add_argument("paths", nargs="*")
    args = ap.parse_args(argv)
    deadline = time.monotonic() + args.budget
    hang = os.environ.get("PREVIEW_TEST_HANG")  # tests only: this one file's converter never finishes
    result: dict[str, list[str]] = {"done": [], "failed": [], "skipped": []}
    OUT.mkdir(parents=True, exist_ok=True)
    for i, rel in enumerate(args.paths):
        src = SRC / rel
        kind = route(rel)
        if kind is None or skip(rel) or ".." in rel.split("/") or not src.is_file():
            continue
        if src.stat().st_size > MAX_SOURCE_BYTES or file_timeout(deadline, time.monotonic()) <= 0:
            result["skipped"].append(rel)
            continue
        until = time.monotonic() + file_timeout(deadline, time.monotonic())
        dest, work = OUT / rel, WORK / str(i)
        dest.mkdir(parents=True, exist_ok=True)
        work.mkdir(parents=True, exist_ok=True)
        try:
            if hang and rel == hang:
                run(["sleep", "3600"], until)
            convert(kind, src, dest, work, until)
            if not any(p.is_file() for p in dest.rglob("*")):
                raise Failed("nothing written")
            if _size(dest) > MAX_SET_BYTES:
                raise Failed("previews too big")
            result["done"].append(rel)
        except Exception as e:  # noqa: BLE001  (one file's failure never stops the others)
            print(f"preview of {rel!r} failed: {type(e).__name__}: {e}", file=sys.stderr)
            shutil.rmtree(dest, ignore_errors=True)
            result["failed"].append(rel)
        finally:
            shutil.rmtree(work, ignore_errors=True)
    return result


if __name__ == "__main__":
    print(json.dumps(main(sys.argv[1:])))
