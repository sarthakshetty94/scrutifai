"""What a session snapshot copies out of a run's container before it is destroyed: /home/agent as a tar, and the
files the desktop apps had open. `SnapshotUploader` sends what the supervisor spooled to the control plane.

The archive leaves out Chromium's logins (cookies, saved passwords, form data, open tabs) and its cache, the lock
files that tie LibreOffice and Chromium to the old container, and opencode's plugin modules (the image has them).
The open files come from the windows (`wmctrl -lpx`), each window's process command line, and the listing of
/home/agent.
"""

import asyncio
import collections
import gzip
import hashlib
import json
import logging
import os
import posixpath
import re
import shutil
from dataclasses import dataclass
from enum import StrEnum
from pathlib import Path
from urllib.parse import quote

import httpx
import pydantic

from core.hostproto import OpenFile, SnapshotManifest
from core.slots.app_launch.apps import APPS

log = logging.getLogger("host_agent.snapshots")

HOME = "/home/agent"
# Chromium keeps these in each profile folder (Default, Profile 1, ...) and some in a subfolder (Network/Cookies).
CHROMIUM_PRIVATE = [
    "Cookies*",
    "Login Data*",
    "Web Data*",
    "Sessions",
    "Current Session",
    "Current Tabs",
    "Last Session",
    "Last Tabs",
]
# Locks that name the container's hostname. In the next run's container (another hostname) LibreOffice opens a
# "settings are locked" or "Document in Use" dialog instead of the file, and Chromium refuses its profile.
HOST_LOCKS = [
    "./.config/chromium/Singleton*",  # SingletonLock, SingletonCookie, SingletonSocket
    "./.config/libreoffice/*/.lock",  # the profile's
    ".~lock.*#",  # one per open document, next to it. With no "./" the pattern matches at any depth.
]
# GNU tar matches an --exclude pattern against each member name ("./..."), and its `*` matches `/` too, so
# `./.config/chromium/*/X` covers X at any depth below .config/chromium. An excluded folder takes its contents.
EXCLUDES: list[str] = [
    *(f"./.config/chromium/{name}" for name in CHROMIUM_PRIVATE),
    *(f"./.config/chromium/*/{name}" for name in CHROMIUM_PRIVATE),
    "./.cache/chromium",
    *HOST_LOCKS,
    "./.config/opencode/node_modules",  # ~62 MB the image copies into every new container's home
]
# Errors go to /dev/null so they never mix into the output the supervisor parses.
WINDOWS_CMD = ["sh", "-c", "wmctrl -lpx 2>/dev/null"]
# Files under /home/agent outside hidden folders, relative to it, NUL-separated.
HOME_FILES_CMD = ["sh", "-c", f"find {HOME} -type f -not -path '*/.*' -printf '%P\\0' 2>/dev/null"]


# GNU tar exits 1 when a file changed while it was read. The archive it wrote is still complete.
TAR_OK_CODES = frozenset({0, 1})


class CopyResult(StrEnum):
    """How `DockerRunner.exec_to_file` ended. The failures' values are the snapshot event's skip reasons."""

    OK = "ok"
    TIMEOUT = "timeout"  # the deadline passed
    FAILED = "copy_failed"  # an exit code that was not accepted


def snapshot_cmd() -> list[str]:
    return ["tar", "-c", "--format=posix", "-C", HOME, *(f"--exclude={p}" for p in EXCLUDES), "."]


@dataclass(frozen=True)
class Window:
    id: str
    pid: int  # 0 when the window does not say
    wm_class: str
    title: str


def parse_windows(out: bytes) -> list[Window]:
    """Parse `wmctrl -lpx`: id, desktop, pid, class, host, title. A line that does not fit is skipped."""
    windows = []
    for line in out.decode("utf-8", "replace").splitlines():
        parts = line.split(None, 5)
        if len(parts) < 5:
            continue
        try:
            pid = int(parts[2])
        except ValueError:
            continue
        windows.append(Window(parts[0], pid, parts[3], parts[5] if len(parts) == 6 else ""))
    return windows


_APP_WINDOWS = [(app.key, re.compile(app.window, re.IGNORECASE)) for app in APPS.values() if app.command]


def _app_of(w: Window) -> str | None:
    for key, pattern in _APP_WINDOWS:
        if pattern.search(w.title) or pattern.search(w.wm_class):
            return key
    return None


def _title_names(title: str, name: str) -> bool:
    """`name` is a whole token of `title`: at its start or after a character that is not part of a file name, and
    followed by its end, whitespace (so " - "), "]", ")" or "*". So "a.txt" is not named by "data.txt - Mousepad"."""
    return re.search(rf"(?<![\w.~+-]){re.escape(name)}(?=$|[\s\])*])", title) is not None


def _file_of(w: Window, cmdline: list[str], files: list[str], known: set[str]) -> str | None:
    for arg in cmdline:
        path = arg.removeprefix(HOME + "/")
        if path in known:
            return path
    named = [f for f in files if _title_names(w.title, posixpath.basename(f))]
    return named[0] if len(named) == 1 else None


def match_open_files(windows: list[Window], cmdlines: dict[int, list[str]], files: list[str]) -> list[OpenFile]:
    """The file each app window shows. The app is the first APPS entry with a command whose window pattern matches
    the title or the class. The file is a command-line argument that is in `files` (paths relative to /home/agent),
    else the one file whose name is a whole token of the title. A window with no app or no file is skipped."""
    known = set(files)
    found: list[OpenFile] = []
    seen: set[tuple[str, str]] = set()
    for w in windows:
        app = _app_of(w)
        if app is None:
            continue
        path = _file_of(w, cmdlines.get(w.pid, []), files, known)
        if path is None or (app, path) in seen:
            continue
        seen.add((app, path))
        found.append(OpenFile(app=app, path=path, title=w.title))
    return found


# -- upload ------------------------------------------------------------------------------------------

CHUNK = 1024 * 1024
# Answers after which the spool files go: sent (2xx), or the control plane will never take them (not this host's
# run, no such run, a snapshot past `pending`, an archive that failed its checksum).
DROP_CODES = frozenset({403, 404, 409, 422})


class _HashingWriter:
    """Counts and hashes what is written through it to `f`."""

    def __init__(self, f):
        self.f = f
        self.sha = hashlib.sha256()
        self.size = 0

    def write(self, data) -> int:
        self.sha.update(data)
        self.size += len(data)
        return self.f.write(data)

    def flush(self) -> None:
        self.f.flush()


def spool_manifest_path(tar: Path) -> Path:
    """`<run_id>.manifest` next to the spooled `<run_id>.tar`."""
    return tar.with_suffix(".manifest")


def write_spool_manifest(tar: Path, manifest: SnapshotManifest, max_bytes: int) -> None:
    """Write the tar's manifest and size limit next to it, so a host-agent restart before the gzip can still send it."""
    path = spool_manifest_path(tar)
    part = path.with_name(path.name + ".part")
    part.write_text(json.dumps({"manifest": manifest.model_dump(), "max_bytes": max_bytes}))
    os.replace(part, path)


class SnapshotUploader:
    """Gzips each spooled `<run_id>.tar` to `<run_id>.tar.gz`, then writes `<run_id>.json`: the body of the POST, the
    manifest with the gz's size and sha256 (or `{"failed": "too_large"}` and no gz when the gz is over the run's
    limit), then deletes the tar and its `<run_id>.manifest`. Sending is POST {base}/hosts/runs/{id}/snapshot with
    that body, then PUT .../snapshot/archive with the gz and header X-Snapshot-Sha256, both with header X-Host-Token.
    On 2xx, or a code in DROP_CODES, the run's spool files are deleted. Anything else keeps them for the next pass.

    Every outcome that gives up a snapshot whose row would otherwise stay `pending` (a failed gzip, an unreadable
    spool, a manifest refused with 422) posts `{"failed": reason}` first, best effort.

    `accept` is the supervisors' snapshot sink. It is called on the event loop and only queues the work.
    `run_forever` gzips and uploads in a thread: everything pending at start, after each accept, and every
    `interval`, oldest first. At start, a `.tar` left with its `.manifest` (not queued) is queued again, one already
    packed (its `.json` is there) is deleted, and one whose manifest is missing is deleted and posted as
    `{"failed": "lost"}`, as is a `.manifest` with no tar and no `.json`. Partial files are deleted."""

    def __init__(self, control_url: str, host_token: str, spool_dir: Path, timeout: float = 60):
        from host_agent.supervisor import http_base  # the supervisor imports this module

        self.base = http_base(control_url)
        self.token = host_token
        self.spool_dir = Path(spool_dir)
        self.timeout = timeout
        self._jobs: collections.deque[tuple[str, Path, SnapshotManifest, int]] = collections.deque()
        self._wake = asyncio.Event()

    def accept(self, run_id: str, tar_path: Path, manifest: SnapshotManifest, max_bytes: int) -> None:
        self._jobs.append((run_id, tar_path, manifest, max_bytes))
        self._wake.set()

    def pending(self) -> list[str]:
        """Run ids whose POST body is spooled, oldest first."""
        try:
            bodies = [(p.stat().st_mtime, p.name, p.stem) for p in self.spool_dir.glob("*.json")]
        except OSError:
            return []
        return [stem for _mtime, _name, stem in sorted(bodies)]

    async def run_forever(self, interval: float = 60.0) -> None:
        # Once, before the first pass. A failure is logged and the uploads still run. A later try could take a tar
        # that a supervisor is still writing for one left from before.
        try:
            left = await asyncio.to_thread(self._clean_spool, {job[0] for job in self._jobs})
            self._jobs.extendleft(reversed(left))
        except Exception:  # noqa: BLE001
            log.exception("snapshot spool cleanup failed")
        while True:
            self._wake.clear()
            try:
                while self._jobs:
                    await asyncio.to_thread(self._pack, *self._jobs.popleft())
                for run_id in self.pending():
                    await asyncio.to_thread(self._upload, run_id)
            except Exception:  # noqa: BLE001  (the next pass tries again)
                log.exception("snapshot spool pass failed")
            try:
                await asyncio.wait_for(self._wake.wait(), interval)
            except TimeoutError:
                pass

    # -- each runs in a thread ---------------------------------------------------------------------

    def _paths(self, run_id: str) -> tuple[Path, Path]:
        return self.spool_dir / f"{run_id}.tar.gz", self.spool_dir / f"{run_id}.json"

    def _drop(self, run_id: str) -> None:
        tar = self.spool_dir / f"{run_id}.tar"
        for p in (*self._paths(run_id), tar, spool_manifest_path(tar)):
            p.unlink(missing_ok=True)

    def _post_failed(self, run_id: str, reason: str) -> None:
        """Best effort: tell the control plane the run's snapshot is gone, so its row does not stay `pending`."""
        url = f"{self.base}/hosts/runs/{quote(run_id, safe='')}/snapshot"
        try:
            with httpx.Client(timeout=httpx.Timeout(self.timeout)) as client:
                r = client.post(url, json={"failed": reason}, headers={"X-Host-Token": self.token})
        except (OSError, httpx.HTTPError) as e:
            log.warning("run %s: posting the snapshot failure: %s: %s", run_id, type(e).__name__, e)
            return
        if not r.is_success:
            log.warning("run %s: posting the snapshot failure got %d", run_id, r.status_code)

    def _give_up(self, run_id: str, reason: str) -> None:
        """Post `{"failed": reason}`, then delete the run's spool files."""
        self._post_failed(run_id, reason)
        self._drop(run_id)

    def _clean_spool(self, queued: set[str]) -> list[tuple[str, Path, SnapshotManifest, int]]:
        """Sort out what an earlier process left in the spool (see the class). Returns the jobs to pack again."""
        self.spool_dir.mkdir(parents=True, exist_ok=True)
        for p in self.spool_dir.glob("*.part"):
            log.warning("snapshot spool: deleting %s, left from before", p.name)
            p.unlink(missing_ok=True)
        jobs = []
        tars = {p.stem: p for p in self.spool_dir.glob("*.tar")}
        manifests = {p.stem: p for p in self.spool_dir.glob("*.manifest")}
        for run_id in sorted(set(tars) | set(manifests)):
            if run_id in queued:
                continue
            tar = self.spool_dir / f"{run_id}.tar"
            if self._paths(run_id)[1].exists():  # packed before the restart: the body is sent as usual
                tar.unlink(missing_ok=True)
                spool_manifest_path(tar).unlink(missing_ok=True)
                continue
            try:
                left = json.loads(spool_manifest_path(tar).read_text())
                job = (run_id, tar, SnapshotManifest.model_validate(left["manifest"]), int(left["max_bytes"]))
                if not tar.is_file():
                    raise FileNotFoundError(tar.name)
            except (OSError, ValueError, KeyError, TypeError, pydantic.ValidationError) as e:
                log.warning("snapshot spool: run %s left without its tar or manifest (%s), lost", run_id, e)
                self._give_up(run_id, "lost")
                continue
            log.info("snapshot spool: packing run %s, left from before", run_id)
            jobs.append(job)
        return jobs

    def _write_body(self, run_id: str, body: dict) -> None:
        path = self._paths(run_id)[1]
        part = path.with_name(path.name + ".part")
        part.write_text(json.dumps(body))
        os.replace(part, path)

    def _pack(self, run_id: str, tar: Path, manifest: SnapshotManifest, max_bytes: int) -> None:
        gz = self._paths(run_id)[0]
        part = gz.with_name(gz.name + ".part")
        try:
            with tar.open("rb") as src, part.open("wb") as raw:
                out = _HashingWriter(raw)
                with gzip.GzipFile(fileobj=out, mode="wb", mtime=0) as z:
                    shutil.copyfileobj(src, z, CHUNK)
            if out.size > max_bytes:
                part.unlink()
                log.warning("run %s: snapshot is %d bytes compressed, over %d", run_id, out.size, max_bytes)
                self._write_body(run_id, {"failed": "too_large"})
            else:
                os.replace(part, gz)
                done = manifest.model_copy(update={"size_bytes": out.size, "sha256": out.sha.hexdigest()})
                self._write_body(run_id, {"manifest": done.model_dump()})
            # Only now: a restart before this point packs the tar again from its manifest.
            tar.unlink()
            spool_manifest_path(tar).unlink(missing_ok=True)
        except Exception:  # noqa: BLE001  (a full disk must not stop the uploads)
            log.exception("run %s: gzipping the snapshot failed", run_id)
            part.unlink(missing_ok=True)
            self._give_up(run_id, "pack_failed")

    def _upload(self, run_id: str) -> None:
        gz, body_path = self._paths(run_id)
        try:
            body = json.loads(body_path.read_text())
            sha256 = body["manifest"]["sha256"] if "manifest" in body else None
            if sha256 is not None and not gz.is_file():
                raise FileNotFoundError(gz.name)
        except (OSError, ValueError, KeyError, TypeError) as e:
            log.warning("run %s: unreadable snapshot spool, dropped: %s: %s", run_id, type(e).__name__, e)
            self._give_up(run_id, "unreadable")
            return
        url = f"{self.base}/hosts/runs/{quote(run_id, safe='')}/snapshot"
        headers = {"X-Host-Token": self.token}
        try:
            with httpx.Client(timeout=httpx.Timeout(self.timeout)) as client:
                r = client.post(url, json=body, headers=headers)
                refused = r.status_code == 422  # a refused POST body leaves the row pending (a refused PUT does not)
                if r.is_success and sha256 is not None:
                    with gz.open("rb") as f:
                        size = os.fstat(f.fileno()).st_size
                        put_headers = {**headers, "X-Snapshot-Sha256": sha256, "Content-Length": str(size)}
                        r = client.put(f"{url}/archive", content=iter(lambda: f.read(CHUNK), b""), headers=put_headers)
        except (OSError, httpx.HTTPError) as e:
            log.warning("run %s: snapshot upload: %s: %s", run_id, type(e).__name__, e)
            return
        if r.is_success or r.status_code in DROP_CODES:
            if not r.is_success:
                log.warning("run %s: snapshot dropped, the control plane answered %d", run_id, r.status_code)
            if refused:
                self._post_failed(run_id, "rejected")
            self._drop(run_id)
        else:
            log.warning("run %s: snapshot upload got %d, kept for the next pass", run_id, r.status_code)
