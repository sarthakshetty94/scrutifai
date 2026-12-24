#!/usr/bin/env python3
"""Writes images/packs/PACKS.md, the list of app packs, from every pack.json. Run it after changing a pack:

    python images/packs/make_list.py

tests/images/test_packs.py fails when PACKS.md is out of step."""
import json
import sys
from pathlib import Path

HERE = Path(__file__).resolve().parent


def packs() -> list[dict]:
    return [json.loads((d / "pack.json").read_text(encoding="utf-8"))
            for d in sorted(HERE.iterdir()) if (d / "pack.json").is_file()]


def size(mb: int) -> str:
    if not mb:
        return "not measured"
    return f"{mb / 1000:.1f} GB" if mb >= 1000 else f"{mb} MB"


def row(p: dict) -> str:
    tested = "yes" if p["tested"] else "no"
    if p.get("note"):
        tested += f" ({p['note']})"
    needs = f" Needs {', '.join(p['needs'])}." if p["needs"] else ""
    return (f"| `{p['id']}` | {p['name']} | {p['summary']}{needs} | {p['version'] or '-'} | {size(p['size_mb'])} "
            f"| {tested} | {p['licence']} | {p['source']} |")


def render() -> str:
    all_packs = packs()
    head = ["| Id | Program | What it is | Version | Size | Tested | Licence | Downloads from |",
            "| --- | --- | --- | --- | --- | --- | --- | --- |"]
    rec = [p for p in all_packs if p["recommended"]]
    out = ["# The app packs", "",
           "Made by `python images/packs/make_list.py` from every `pack.json`. Do not edit it by hand.", "",
           f"{len(all_packs)} packs, {sum(1 for p in all_packs if p['tested'])} of them tested: built on the base "
           "image and every program started in a computer with a read-only system and no network. Size is the "
           "disk space a pack adds to a PC's image. A pack that is not tested may fail to build.", "",
           "## Recommended", "",
           f"The most used programs: {size(sum(p['size_mb'] for p in rec))} on top of the base image.", ""]
    out += head + [row(p) for p in rec]
    for category in sorted({p["category"] for p in all_packs}):
        rest = [p for p in all_packs if p["category"] == category and not p["recommended"]]
        if rest:
            out += ["", f"## {category}", ""] + head + [row(p) for p in rest]
    return "\n".join(out) + "\n"


if __name__ == "__main__":
    (HERE / "PACKS.md").write_bytes(render().encode("utf-8"))
    sys.exit(0)
