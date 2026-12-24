"""Every app pack (images/packs/<id>) is a pack.json and an install.sh that follow the rules in images/packs/README.md."""

import json
import re
from pathlib import Path

import pytest

ROOT = Path(__file__).resolve().parents[2]
IMAGES = ROOT / "images"
PACKS = IMAGES / "packs"
ID = re.compile(r"[a-z0-9][a-z0-9-]{0,39}")
CATEGORIES = {
    "Office and documents", "2D and 3D CAD", "3D, rendering and BIM", "Electronics", "Simulation and 3D printing",
    "Maths, statistics and data", "Chemistry and astronomy", "Biology", "Maps and GIS", "Graphics and photo",
    "Video, audio and animation", "Business and planning", "Web and code",
}
FIELDS = {
    "id": str, "name": str, "summary": str, "category": str, "version": str, "size_mb": int, "licence": str,
    "source": str, "recommended": bool, "needs": list, "tested": bool, "apps": list,
}
RECOMMENDED_MAX_MB = 12_000

FOLDERS = sorted(p for p in PACKS.iterdir() if p.is_dir() and p.name != "__pycache__")
ALL = {p.name: json.loads((p / "pack.json").read_text(encoding="utf-8")) for p in FOLDERS}


def test_there_are_packs_and_a_recommended_set():
    assert len(ALL) >= 8
    assert [i for i, p in ALL.items() if p["recommended"]], "no pack is recommended"


@pytest.mark.parametrize("folder", FOLDERS, ids=lambda p: p.name)
def test_pack_json(folder):
    pack = ALL[folder.name]
    assert ID.fullmatch(folder.name), "a pack id is lower-case letters, digits and -"
    assert pack["id"] == folder.name
    # `note` is the one optional field: a known problem, or why the pack is not tested.
    assert set(pack) - {"note"} == set(FIELDS), f"fields differ: {set(pack) ^ set(FIELDS)}"
    assert isinstance(pack.get("note", ""), str)
    for key, kind in FIELDS.items():
        assert type(pack[key]) is kind, f"{key} must be {kind.__name__}"
    for key in ("name", "summary", "licence", "source"):
        assert pack[key].strip(), f"{key} is empty"
    assert pack["category"] in CATEGORIES
    assert pack["summary"].endswith(".") and "\n" not in pack["summary"], "the summary is one plain sentence"
    assert pack["size_mb"] >= 0
    assert pack["apps"], "a pack names at least one program"
    for app in pack["apps"]:
        assert set(app) <= {"name", "command", "window", "check", "about"}, app
        assert app.get("name") and app.get("command"), app
        assert app.get("window") or app.get("check"), f"{app['name']} needs a window pattern or a check command"
        if app.get("window"):
            re.compile(app["window"])
        # open_app takes one program and its arguments, nothing a shell would read.
        assert not re.search(r"[;&|<>`]|\$\(", app["command"]), app["command"]


@pytest.mark.parametrize("folder", FOLDERS, ids=lambda p: p.name)
def test_needs_exist_and_do_not_loop(folder):
    seen = []

    def walk(pack_id):
        assert pack_id in ALL, f"{folder.name} needs {pack_id}, which is not a pack"
        assert pack_id not in seen, f"needs loop through {pack_id}"
        seen.append(pack_id)
        for need in ALL[pack_id]["needs"]:
            walk(need)
        seen.pop()

    walk(folder.name)


@pytest.mark.parametrize("folder", FOLDERS, ids=lambda p: p.name)
def test_install_script(folder):
    raw = (folder / "install.sh").read_bytes()
    assert b"\r" not in raw, "install.sh must have LF line endings"
    assert b"\r" not in (folder / "pack.json").read_bytes(), "pack.json must have LF line endings"
    text = raw.decode("utf-8")
    lines = text.splitlines()
    assert lines[0] == "#!/bin/bash"
    assert ". /packs/lib.sh" in lines, "install.sh starts with `. /packs/lib.sh`"
    last = [line for line in lines if line.strip()][-1]
    assert last.startswith("pack_done"), "install.sh ends with pack_done"
    # A download from outside Debian is pinned: fetch NAME KIND SHA256 URL, over https.
    joined = text.replace("\\\n", " ")
    for m in re.finditer(r"^\s*fetch\s+(\S+)\s+(\S+)\s+(\S+)\s+(\S+)", joined, re.MULTILINE):
        name, kind, sha, url = m.groups()
        assert kind in {"appimage", "appimage1", "tar", "tarnested", "zip", "file", "deb"}, kind
        assert re.fullmatch(r"[0-9a-f]{64}", sha), f"{name}: not a sha256"
        assert url.strip('"').startswith("https://"), f"{name}: {url}"
    for m in re.finditer(r"^\s*apt_key\s+(\S+)\s+(\S+)\s+(\S+)", joined, re.MULTILINE):
        assert re.fullmatch(r"[0-9a-f]{64}", m.group(2)), f"{m.group(1)}: the signing key is not pinned"
        assert m.group(3).strip('"').startswith("https://")
    assert not re.search(r"curl[^\n|]*\|\s*(ba)?sh", joined), "never pipe a download into a shell"
    # Outside fetch and apt_key a script may download only where a sha256 check follows (a signing key).
    for m in re.finditer(r"^\s*(curl|wget)\b.*$", joined, re.MULTILINE):
        after = joined[m.end(): m.end() + 400]
        assert "sha256sum -c" in after, f"an unpinned download: {m.group(0).strip()}"


def test_shared_scripts_have_unix_line_endings():
    for name in ("lib.sh", "finish.sh", "test-pack.sh"):
        assert b"\r" not in (PACKS / name).read_bytes(), name


def test_recommended_set_is_tested_and_fits():
    recommended = {i: p for i, p in ALL.items() if p["recommended"]}
    untested = [i for i, p in recommended.items() if not p["tested"]]
    assert not untested, f"recommended packs must be built and smoke-tested: {untested}"
    for pack_id, p in recommended.items():
        assert p["size_mb"] > 0, f"{pack_id}: a tested pack carries its measured size"
        for need in p["needs"]:
            assert ALL[need]["recommended"], f"{pack_id} is recommended but needs {need}, which is not"
    total = sum(p["size_mb"] for p in recommended.values())
    assert total <= RECOMMENDED_MAX_MB, f"the recommended set is {total} MB, over {RECOMMENDED_MAX_MB}"


def test_the_list_of_packs_is_in_step():
    import importlib.util
    spec = importlib.util.spec_from_file_location("scrutifai_make_list", PACKS / "make_list.py")
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    assert (PACKS / "PACKS.md").read_bytes() == module.render().encode("utf-8"), "run python images/packs/make_list.py"


def test_a_tested_pack_has_a_measured_size():
    for pack_id, p in ALL.items():
        if p["tested"]:
            assert p["size_mb"] > 0, pack_id


def test_no_certificate_or_key_is_in_the_images_folder():
    bad = [p for p in IMAGES.rglob("*") if p.is_file() and p.suffix.lower() in {".crt", ".pem", ".key", ".p12", ".pfx"}
           and ".git" not in p.parts]
    tracked_bad = [p for p in bad if p.name != "proxy-ca.crt" or p.parent.name != "linux-desktop-v1"]
    assert not tracked_bad, f"certificate or key files under images/: {tracked_bad}"
    for path in list(PACKS.rglob("*")) + list((IMAGES / "base").rglob("*")) + list((IMAGES / "local").rglob("*")):
        if path.is_file() and path.stat().st_size < 2_000_000:
            assert not re.search(rb"-----BEGIN [A-Z ]*PRIVATE KEY-----", path.read_bytes()), path


def test_base_image_has_no_certificate_step():
    text = (IMAGES / "base" / "Dockerfile").read_text(encoding="utf-8")
    code = "\n".join(line for line in text.splitlines() if not line.lstrip().startswith("#"))
    assert "proxy-ca" not in code
    assert "update-ca-certificates" not in code
    assert "certutil" in code and "certutil -d sql:/opt/desk/home-skel/.pki/nssdb -A" not in code
    assert "NODE_EXTRA_CA_CERTS" not in code
    assert "HTTP_PROXY" not in code, "the proxy settings belong to the local build's last fragment"
    ignore = (IMAGES / "base" / "Dockerfile.dockerignore").read_text(encoding="utf-8")
    assert "**/*.crt" in ignore and "**/*.key" in ignore and "**/*.pem" in ignore


def test_base_json_lists_the_base_programs():
    base = json.loads((IMAGES / "base" / "base.json").read_text(encoding="utf-8"))
    assert base["version"] == "dev", "the Dockerfile puts the real version in at build"
    names = [a["name"] for a in base["apps"]]
    for name in ("LibreOffice Calc", "LibreOffice Writer", "Chromium", "Python 3", "Node.js", "git"):
        assert name in names
    for app in base["apps"]:
        assert app.get("window") or app.get("check"), app["name"]
