"""Package download parsers and the malicious-packages index.

Pure stdlib: the egress filter imports it inside mitmproxy and the daily
refresh script imports it outside mitmproxy.
"""
from __future__ import annotations

import json
import re
from typing import Iterable, NamedTuple
from urllib.parse import unquote

INDEX_FORMAT = 1

NPM, PYPI, GO, CRATES = "npm", "PyPI", "Go", "crates.io"
ECOSYSTEMS = (NPM, PYPI, GO, CRATES)

REGISTRY_HOSTS: dict[str, str] = {
    "registry.npmjs.org": NPM,
    "registry.yarnpkg.com": NPM,
    "pypi.org": PYPI,
    "files.pythonhosted.org": PYPI,
    "proxy.golang.org": GO,
    "sum.golang.org": GO,
    "crates.io": CRATES,
    "index.crates.io": CRATES,
    "static.crates.io": CRATES,
}

_PYPI_SDIST_EXTS = (".tar.gz", ".zip", ".tar.bz2", ".tgz")
_NPM_HOSTS = ("registry.npmjs.org", "registry.yarnpkg.com")
_CRATE_DOWNLOAD_HOSTS = ("crates.io", "static.crates.io")


class Package(NamedTuple):
    ecosystem: str
    name: str
    version: str


def normalize_version(ecosystem: str, version: str) -> str:
    if ecosystem == GO and version.startswith("v"):
        return version[1:]
    return version


def normalize(ecosystem: str, name: str) -> str:
    if ecosystem == PYPI:
        return re.sub(r"[-_.]+", "-", name).lower()
    if ecosystem == CRATES:
        return name.lower().replace("_", "-")
    return name


def _segments(path: str) -> list[str] | None:
    """Drop query and fragment, split on '/', decode each segment.

    Returns None when a decoded segment hides a '/' (other than the npm scope
    separator, which the npm parser flattens itself) or is '.' or '..'.
    """
    path = path.split("#", 1)[0].split("?", 1)[0]
    segs = [unquote(s) for s in path.split("/")]
    if segs and segs[0] == "":
        segs = segs[1:]
    if any(s in (".", "..") for s in segs):
        return None
    return segs


def _clean_path(path: str) -> str:
    return path.split("#", 1)[0].split("?", 1)[0]


def _host(host: str) -> str:
    host = host.strip().lower()
    head, sep, port = host.rpartition(":")
    if sep and port.isdigit():
        host = head
    return host.rstrip(".")


def _odd_path(path: str) -> bool:
    """True for dot-segments or empty interior segments, which a CDN may normalize."""
    segs = unquote(_clean_path(path)).split("/")
    if segs[-1] in (".", ".."):
        return True
    return any(s in ("", ".", "..") for s in segs[1:-1])


def package_path(host: str, path: str) -> bool:
    host = _host(host)
    if host in REGISTRY_HOSTS and _odd_path(path):
        return True  # fail closed
    p = unquote(_clean_path(path)).lower()
    if host in _NPM_HOSTS:
        return p.endswith(".tgz")
    if host == "files.pythonhosted.org":
        return not p.endswith(".metadata")
    if host == "proxy.golang.org":
        parts = p.split("/")
        return len(parts) >= 3 and parts[-2] == "@v" and parts[-1].endswith(".zip")
    if host in _CRATE_DOWNLOAD_HOSTS:
        p = p.rstrip("/")  # a trailing slash a CDN may drop still counts as a download
        return p.endswith(".crate") or p.endswith("/download")
    return False


def _parse_npm(segs: list[str]) -> Package | None:
    if segs and segs[0].startswith("@") and "/" in segs[0]:
        segs = segs[0].split("/") + segs[1:]  # @scope%2fname spelling
    if any("/" in s for s in segs):
        return None
    if len(segs) == 3:
        name, base = segs[0], segs[0]
    elif len(segs) == 4 and segs[0].startswith("@"):
        name, base = segs[0] + "/" + segs[1], segs[1]
    else:
        return None
    dash, fname = segs[-2], segs[-1]
    if dash != "-" or not name or not base or name.startswith("@") and len(segs) == 3:
        return None
    if not fname.endswith(".tgz") or not fname.startswith(base + "-"):
        return None
    version = fname[len(base) + 1:-len(".tgz")]
    if not version:
        return None
    return Package(NPM, name, version)


def _parse_pypi(host: str, segs: list[str]) -> Package | None:
    if host != "files.pythonhosted.org" or len(segs) < 2 or segs[0] != "packages":
        return None
    if any("/" in s for s in segs):
        return None
    fname = segs[-1]
    if fname.endswith(".whl"):
        parts = fname[:-4].split("-")
        if len(parts) < 5 or not parts[0] or not parts[1]:
            return None
        name, version = parts[0], parts[1]
    else:
        stem = None
        for ext in _PYPI_SDIST_EXTS:
            if fname.endswith(ext):
                stem = fname[:-len(ext)]
                break
        if stem is None or "-" not in stem:
            return None
        name, version = stem.rsplit("-", 1)
        if not name or not version:
            return None
    return Package(PYPI, normalize(PYPI, name), version)


def _unescape_go(s: str) -> str:
    return re.sub(r"!([a-z])", lambda m: m.group(1).upper(), s)


def _parse_go(host: str, segs: list[str]) -> Package | None:
    if host != "proxy.golang.org" or len(segs) < 3 or segs[-2] != "@v":
        return None
    if any("/" in s for s in segs):
        return None
    fname = segs[-1]
    if not fname.endswith(".zip") or len(fname) <= 4:
        return None
    module = "/".join(segs[:-2])
    if not module:
        return None
    return Package(GO, _unescape_go(module), fname[:-4])


def _parse_crates(host: str, segs: list[str]) -> Package | None:
    if any("/" in s for s in segs):
        return None
    if host == "static.crates.io" and len(segs) == 3 and segs[0] == "crates":
        name, fname = segs[1], segs[2]
        if fname.endswith(".crate") and fname.startswith(name + "-"):
            version = fname[len(name) + 1:-len(".crate")]
            if name and version:
                return Package(CRATES, normalize(CRATES, name), version)
        return None
    if (host == "static.crates.io" and len(segs) == 4 and segs[0] == "crates" and segs[3] == "download"
            and segs[1] and segs[2]):
        return Package(CRATES, normalize(CRATES, segs[1]), segs[2])  # cargo's default dl URL
    if (host == "crates.io" and len(segs) == 6 and segs[:3] == ["api", "v1", "crates"]
            and segs[5] == "download" and segs[3] and segs[4]):
        return Package(CRATES, normalize(CRATES, segs[3]), segs[4])
    return None


def parse_package(host: str, path: str) -> Package | None:
    host = _host(host)
    eco = REGISTRY_HOSTS.get(host)
    if eco is None:
        return None
    segs = _segments(path)
    if segs is None:
        return None
    if eco == NPM:
        return _parse_npm(segs)
    if eco == PYPI:
        return _parse_pypi(host, segs)
    if eco == GO:
        return _parse_go(host, segs)
    return _parse_crates(host, segs)


def _only_introduced(ranges: list) -> bool:
    events = [e for r in ranges if isinstance(r, dict) for e in (r.get("events") or [])]
    return bool(events) and all(isinstance(e, dict) and set(e) == {"introduced"} for e in events)


def build_index(records: Iterable[dict], source: str, built: str) -> dict:
    packages: dict[str, dict] = {eco: {} for eco in ECOSYSTEMS}
    skipped = 0
    for rec in records:
        advisory = rec.get("id")
        if not advisory or rec.get("withdrawn"):
            continue
        for aff in rec.get("affected") or []:
            pkg = aff.get("package") or {}
            eco, name = pkg.get("ecosystem"), pkg.get("name")
            if eco not in packages or not name:
                continue
            key = normalize(eco, name)
            table = packages[eco]
            if isinstance(table.get(key), str):
                continue  # already matches every version
            versions = aff.get("versions")
            if versions:
                entry = table.setdefault(key, {})
                for v in versions:
                    entry.setdefault(normalize_version(eco, v), advisory)
            elif _only_introduced(aff.get("ranges") or []):
                table[key] = advisory
            else:
                skipped += 1
    return {"format": INDEX_FORMAT, "built": built, "source": source,
            "skipped_ranges": skipped, "packages": packages}


class Index:
    def __init__(self, built: str, packages: dict):
        self.built = built
        self._packages = packages
        self.count = sum(len(t) for t in packages.values())

    def match(self, pkg: Package) -> str | None:
        entry = self._packages.get(pkg.ecosystem, {}).get(normalize(pkg.ecosystem, pkg.name))
        if entry is None:
            return None
        if isinstance(entry, str):
            return entry
        return entry.get(normalize_version(pkg.ecosystem, pkg.version))


def load_index(path: str) -> Index:
    with open(path, "r", encoding="utf-8") as f:
        data = json.load(f)  # JSONDecodeError is a ValueError
    if not isinstance(data, dict) or data.get("format") != INDEX_FORMAT:
        raise ValueError("unsupported package index format")
    packages = data.get("packages")
    if not isinstance(packages, dict):
        raise ValueError("package index has no packages")
    for table in packages.values():
        if not isinstance(table, dict) or not all(isinstance(v, (str, dict)) for v in table.values()):
            raise ValueError("malformed package index")
    return Index(str(data.get("built", "")), packages)
