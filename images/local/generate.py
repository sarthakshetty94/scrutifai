#!/usr/bin/env python3
"""The Dockerfile of a PC's own desktop image, scrutifai-desktop:local: the reference form of the generator.

The command line's generator (TypeScript, in cli/) must give the same text, byte for byte, for the same input.
images/local/README.md is the contract; images/local/sample/ holds one input and its expected output, and
tests/images/test_local_dockerfile.py holds this file to both.

    python images/local/generate.py --base scrutifai-desktop-base:dev --packs blender,gimp > Dockerfile
    python images/local/generate.py --base scrutifai-desktop-base:dev --packs recommended
    python images/local/generate.py --base scrutifai-desktop-base:dev --packs basic

It is a pure function of the base image's name, the chosen pack ids and the pack folders: no clock, no network.
"""
import argparse
import json
import re
import sys
from pathlib import Path

HERE = Path(__file__).resolve().parent
PACKS_DIR = HERE.parent / "packs"
ID = re.compile(r"[a-z0-9][a-z0-9-]{0,39}")
# A base image name as Docker takes it: registry/path:tag or a local name. Nothing that could end the FROM line.
BASE = re.compile(r"[a-z0-9][a-z0-9._/:@-]{0,199}")
HEADER = "# ScrutifAI made this file for this PC's own desktop image. It is written again at every build.\n"


class ChoiceError(ValueError):
    """The choice cannot be built. The message is for the person at the PC."""


def load_packs(packs_dir: Path = PACKS_DIR) -> dict[str, dict]:
    """Every real pack folder: {id: pack.json}. This is the allow-list a chosen id is checked against."""
    packs = {}
    for folder in sorted(p for p in packs_dir.iterdir() if p.is_dir()):
        if not (folder / "pack.json").is_file() or not (folder / "install.sh").is_file():
            continue
        if not ID.fullmatch(folder.name):
            continue
        packs[folder.name] = json.loads((folder / "pack.json").read_text(encoding="utf-8"))
    return packs


def resolve(choice: list[str], packs: dict[str, dict]) -> list[str]:
    """The chosen packs in build order, with the packs they need added.

    `choice` is a list of pack ids, or the one word "recommended" (every pack with recommended true) or "basic"
    (none). An id is checked against the allow-list before anything else is done with it.

    Order: recommended packs first, then the others, each group by id. A pack that needs another comes after it,
    as late as that takes and no later. So adding a pack that is not recommended never rebuilds a recommended one.
    """
    if choice == ["recommended"]:
        choice = [i for i, p in packs.items() if p.get("recommended")]
    elif choice == ["basic"]:
        choice = []
    for pack_id in choice:
        if not isinstance(pack_id, str) or not ID.fullmatch(pack_id) or pack_id not in packs:
            raise ChoiceError(f"There is no program pack called {str(pack_id)[:40]!r}.")
    wanted: set[str] = set()

    def add(pack_id: str, trail: tuple[str, ...]) -> None:
        if pack_id in trail:
            raise ChoiceError(f"The packs {', '.join(trail)} need each other in a circle.")
        if pack_id not in packs:
            raise ChoiceError(f"The pack {trail[-1]} needs {pack_id!r}, which does not exist.")
        wanted.add(pack_id)
        for need in packs[pack_id].get("needs", []):
            add(need, trail + (pack_id,))

    for pack_id in choice:
        add(pack_id, ())
    ordered: list[str] = []

    def place(pack_id: str) -> None:
        if pack_id in ordered:
            return
        for need in sorted(packs[pack_id].get("needs", [])):
            place(need)
        ordered.append(pack_id)

    for pack_id in sorted(wanted, key=lambda i: (0 if packs[i].get("recommended") else 1, i)):
        place(pack_id)
    return ordered


def pack_step(pack_id: str) -> str:
    return (
        f"# pack: {pack_id}\n"
        f"RUN --mount=type=bind,source=packs/lib.sh,target=/packs/lib.sh"
        f" --mount=type=bind,source=packs/{pack_id},target=/packs/{pack_id}"
        f" --mount=type=cache,target=/cache"
        f" bash /packs/{pack_id}/install.sh\n"
    )


def finish_step(ids: list[str]) -> str:
    return (
        "# what this computer has\n"
        "RUN --mount=type=bind,source=packs/finish.sh,target=/packs/finish.sh"
        " bash /packs/finish.sh" + "".join(f" {i}" for i in ids) + "\n"
    )


def render(base: str, ids: list[str], certificate: str, finish: str) -> str:
    """The Dockerfile text. `ids` come from resolve(). `certificate` and `finish` are the two fragments' texts."""
    if not BASE.fullmatch(base):
        raise ChoiceError("The base image's name is not a valid image name.")
    for pack_id in ids:
        if not ID.fullmatch(pack_id):
            raise ChoiceError(f"There is no program pack called {pack_id[:40]!r}.")
    for name, text in (("certificate", certificate), ("finish", finish)):
        if not text.endswith("\n") or "\r" in text:
            raise ChoiceError(f"The {name} fragment must end with a line feed and have no carriage returns.")
    return (
        HEADER
        + f"FROM {base}\n"
        + certificate
        + "".join(pack_step(i) for i in ids)
        + finish_step(ids)
        + finish
    )


def generate(base: str, choice: list[str], packs_dir: Path = PACKS_DIR, local_dir: Path = HERE) -> str:
    packs = load_packs(packs_dir)
    return render(
        base,
        resolve(choice, packs),
        (local_dir / "certificate.dockerfile").read_text(encoding="utf-8"),
        (local_dir / "finish.dockerfile").read_text(encoding="utf-8"),
    )


def main() -> int:
    ap = argparse.ArgumentParser(description=__doc__.split("\n")[0])
    ap.add_argument("--base", required=True, help="the base image, e.g. scrutifai-desktop-base:dev")
    ap.add_argument("--packs", default="recommended", help="recommended, basic, or pack ids with commas between")
    ap.add_argument("--packs-dir", type=Path, default=PACKS_DIR)
    args = ap.parse_args()
    choice = [p for p in args.packs.split(",") if p]
    try:
        text = generate(args.base, choice, args.packs_dir)
    except ChoiceError as e:
        print(e, file=sys.stderr)
        return 2
    sys.stdout.buffer.write(text.encode("utf-8"))
    return 0


if __name__ == "__main__":
    sys.exit(main())
