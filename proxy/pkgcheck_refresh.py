"""Daily rebuild of the malicious-packages index.

Run as `python3 /opt/egress/pkgcheck_refresh.py <index path>` inside the egress
container. Downloads the OpenSSF malicious-packages archive, builds the index and
replaces the old file atomically. A failed or too-small build keeps the old file.

`pkgcheck_refresh.py --check <index path>` exits 0 when the file loads as an index
and 1 otherwise. It never downloads or writes. run.sh uses it to pick the retry delay.
"""
from __future__ import annotations

import json
import logging
import os
import sys
import tarfile
import urllib.request
from datetime import datetime, timezone
from pathlib import Path
from typing import IO, Iterator

try:
    from pkgcheck import build_index, load_index  # script folder is on sys.path in the container
except ImportError:
    from proxy.pkgcheck import build_index, load_index

SOURCE_URL = "https://codeload.github.com/ossf/malicious-packages/tar.gz/refs/heads/main"
MIN_ENTRIES = 1000

log = logging.getLogger("pkgcheck_refresh")


def records_from_tar(fileobj: IO[bytes]) -> Iterator[dict]:
    with tarfile.open(fileobj=fileobj, mode="r|gz") as tar:
        for member in tar:
            name = member.name
            if not member.isfile() or "/osv/malicious/" not in name or not name.endswith(".json"):
                continue
            f = tar.extractfile(member)
            if f is None:
                continue
            try:
                rec = json.load(f)
            except ValueError:
                log.warning("skipping unreadable record %s", name)
                continue
            if isinstance(rec, dict):
                yield rec


def write_index(index: dict, path: Path) -> None:
    tmp = path.with_name(path.name + ".tmp")
    path.parent.mkdir(parents=True, exist_ok=True)
    with open(tmp, "w", encoding="utf-8") as f:
        json.dump(index, f)
        f.flush()
        os.fsync(f.fileno())
    try:
        load_index(str(tmp))  # validate before the old index is replaced
    except Exception:
        tmp.unlink(missing_ok=True)
        raise
    os.replace(tmp, path)


def index_ok(path: str) -> bool:
    try:
        load_index(path)
        return True
    except Exception:
        return False


def main(argv: list[str], opener=urllib.request.urlopen, min_entries: int = MIN_ENTRIES) -> int:
    if argv[:1] == ["--check"]:
        return 0 if len(argv) == 2 and index_ok(argv[1]) else 1
    try:
        if not argv:
            log.error("usage: pkgcheck_refresh.py <index path>")
            return 1
        path = Path(argv[0])
        built = datetime.now(timezone.utc).isoformat(timespec="seconds")
        with opener(SOURCE_URL, timeout=60) as resp:
            index = build_index(records_from_tar(resp), SOURCE_URL, built)
        count = sum(len(t) for t in index["packages"].values())
        if count < min_entries:
            log.error("refusing to write: %d package names, need at least %d", count, min_entries)
            return 1
        write_index(index, path)
        log.info("wrote %s with %d package names", path, count)
        return 0
    except Exception as exc:  # never raise: the loop in run.sh must keep going
        log.error("refresh failed: %s", exc)
        return 1


if __name__ == "__main__":
    logging.basicConfig(level=logging.INFO, format="egress refresh: %(message)s")
    sys.exit(main(sys.argv[1:]))
