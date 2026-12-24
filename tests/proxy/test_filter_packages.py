import asyncio
import json
import os
from pathlib import Path

import pytest
from mitmproxy.test import taddons

from proxy import pkgcheck
from proxy.filter import WINDOW_SECONDS
from tests.proxy.test_filter import Clock, lines, make_addon, make_flow, run

FIXTURES = Path(__file__).parent.parent / "fixtures" / "malicious-packages"
REV = lambda ip: "run-abc123.runnet-abc123"  # noqa: E731


def _records():
    return [json.loads(p.read_text()) for p in sorted(FIXTURES.rglob("*.json"))]


def _write(path, records):
    path.write_text(json.dumps(pkgcheck.build_index(records, "fixture", "2099-01-01T00:00:00Z")))


@pytest.fixture
def clock():
    return Clock()


@pytest.fixture
def log_path(tmp_path):
    return tmp_path / "egress.jsonl"


@pytest.fixture
def idx_file(tmp_path):
    p = tmp_path / "idx.json"
    _write(p, _records())
    return p


@pytest.fixture
def addon_idx(clock, log_path, idx_file):
    f = make_addon(clock, log_path, malicious_index=str(idx_file), reverse=REV)
    with taddons.context(f):
        yield f


def test_clean_npm_package_passes_and_is_logged(addon_idx, log_path):
    f = make_flow(host="registry.npmjs.org", path="/left-pad/-/left-pad-1.3.0.tgz", body=b"\x1f\x8b..",
                  ctype="application/octet-stream")
    assert run(addon_idx, f) == b"\x1f\x8b.."
    rec = lines(log_path)[-1]
    assert rec["package"] == {"ecosystem": "npm", "name": "left-pad", "version": "1.3.0"}
    assert rec["verdict"] == "allowed" and rec["run"] == "abc123"


def test_malicious_package_refused_with_advisory(addon_idx, log_path):
    f = make_flow(host="registry.npmjs.org", path="/evil-pkg/-/evil-pkg-1.0.0.tgz")
    body = run(addon_idx, f)
    assert f.response.status_code == 403 and b"MAL-2099-0001" in body
    assert b"osv.dev/vulnerability/MAL-2099-0001" in body
    assert lines(log_path)[-1]["verdict"] == "refused"


def test_pinned_tunnel_package_logs_the_run(clock, log_path, idx_file):
    """Inside a CONNECT tunnel the request host is the pinned IP. The run lookup must still happen (final review FR1)."""
    looked_up = []
    f_ = make_addon(clock, log_path, malicious_index=str(idx_file),
                    reverse=lambda ip: looked_up.append(ip) or "run-abc123.runnet-abc123")
    with taddons.context(f_):
        ok = make_flow(host="104.16.0.1", host_header="registry.npmjs.org", path="/left-pad/-/left-pad-1.3.0.tgz",
                       body=b"\x1f\x8b..", ctype="application/octet-stream")
        setattr(ok.server_conn, "scrutifai_pinned", ("104.16.0.1", "registry.npmjs.org"))
        assert run(f_, ok) == b"\x1f\x8b.."
        bad = make_flow(host="104.16.0.1", host_header="registry.npmjs.org", path="/evil-pkg/-/evil-pkg-1.0.0.tgz")
        setattr(bad.server_conn, "scrutifai_pinned", ("104.16.0.1", "registry.npmjs.org"))
        run(f_, bad)
    assert bad.response.status_code == 403
    allowed, refused = lines(log_path)[-2:]
    assert allowed["verdict"] == "allowed" and allowed["run"] == "abc123"
    assert refused["verdict"] == "refused" and refused["run"] == "abc123"
    assert looked_up == ["10.0.0.5"]


def test_cargo_download_path_is_checked(addon_idx, log_path):
    """cargo fetches static.crates.io/crates/<name>/<version>/download (final review FR2)."""
    bad = make_flow(host="static.crates.io", path="/crates/bad_crate/0.1.0/download")
    body = run(addon_idx, bad)
    assert bad.response.status_code == 403 and b"MAL-2099-0005" in body
    assert lines(log_path)[-1]["package"] == {"ecosystem": "crates.io", "name": "bad-crate", "version": "0.1.0"}
    ok = make_flow(host="static.crates.io", path="/crates/serde/1.0.219/download", body=b"\x1f\x8b..",
                   ctype="application/gzip")
    assert run(addon_idx, ok) == b"\x1f\x8b.."
    assert lines(log_path)[-1]["verdict"] == "allowed"


def test_registry_metadata_passes_without_package_fields(addon_idx, log_path):
    run(addon_idx, make_flow(host="pypi.org", path="/simple/requests/"))
    rec = lines(log_path)[-1]
    assert "package" not in rec and "verdict" not in rec


def test_registry_host_still_blocks_unparsed_downloads(addon_idx):
    for host, path in [("registry.npmjs.org", "/weird.tgz"), ("files.pythonhosted.org", "/packages/ab/cd/setup.exe"),
                       ("registry.npmjs.org", "/x/install.sh")]:
        f = make_flow(host=host, path=path)
        run(addon_idx, f)
        assert f.response.status_code == 403


def test_package_body_still_magic_checked(addon_idx):
    f = make_flow(host="registry.npmjs.org", path="/left-pad/-/left-pad-1.3.0.tgz", body=b"\x7fELF\x02",
                  ctype="application/octet-stream")
    run(addon_idx, f)
    assert f.response.status_code == 403


def test_no_index_refuses_packages_not_pages(clock, log_path, tmp_path):
    f_ = make_addon(clock, log_path, malicious_index=str(tmp_path / "missing.json"), reverse=REV)
    with taddons.context(f_):
        pkg = make_flow(host="registry.npmjs.org", path="/left-pad/-/left-pad-1.3.0.tgz")
        run(f_, pkg)
        page = make_flow(host="example.com", path="/")
        run(f_, page)
    assert pkg.response.status_code == 403 and b"not loaded" in pkg.response.raw_content
    assert page.response.status_code == 200


def test_index_written_after_start_is_picked_up_without_restart(clock, log_path, tmp_path):
    """First deploy: mitmdump starts before the background refresh writes the index (final review FR3)."""
    path = tmp_path / "idx.json"
    f_ = make_addon(clock, log_path, malicious_index=str(path), reverse=REV)
    with taddons.context(f_):
        early = make_flow(host="registry.npmjs.org", path="/left-pad/-/left-pad-1.3.0.tgz")
        run(f_, early)
        _write(path, _records())
        clock.now += WINDOW_SECONDS + 1
        good = make_flow(host="registry.npmjs.org", path="/left-pad/-/left-pad-1.3.0.tgz")
        run(f_, good)
        bad = make_flow(host="registry.npmjs.org", path="/evil-pkg/-/evil-pkg-1.0.0.tgz")
        run(f_, bad)
    assert early.response.status_code == 403 and b"not loaded" in early.response.raw_content
    assert good.response.status_code == 200
    assert bad.response.status_code == 403 and b"MAL-2099-0001" in bad.response.raw_content


def _bump(path, clock):
    st = os.stat(path)
    os.utime(path, (st.st_atime, st.st_mtime + 10))
    clock.now += WINDOW_SECONDS + 1


def test_corrupt_index_keeps_last_good(clock, log_path, idx_file):
    f_ = make_addon(clock, log_path, malicious_index=str(idx_file), reverse=REV)
    with taddons.context(f_):
        bad = make_flow(host="registry.npmjs.org", path="/evil-pkg/-/evil-pkg-1.0.0.tgz")
        run(f_, bad)
        assert bad.response.status_code == 403
        idx_file.write_text("{")
        _bump(idx_file, clock)
        bad = make_flow(host="registry.npmjs.org", path="/evil-pkg/-/evil-pkg-1.0.0.tgz")
        run(f_, bad)
        good = make_flow(host="registry.npmjs.org", path="/left-pad/-/left-pad-1.3.0.tgz")
        run(f_, good)
    assert bad.response.status_code == 403 and b"MAL-2099-0001" in bad.response.raw_content
    assert good.response.status_code == 200


def test_index_reload_picks_up_a_new_list(clock, log_path, idx_file):
    f_ = make_addon(clock, log_path, malicious_index=str(idx_file), reverse=REV)
    with taddons.context(f_):
        first = make_flow(host="registry.npmjs.org", path="/evil-pkg/-/evil-pkg-1.0.0.tgz")
        run(f_, first)
        assert first.response.status_code == 403
        _write(idx_file, [r for r in _records() if r["id"] != "MAL-2099-0001"])
        _bump(idx_file, clock)
        second = make_flow(host="registry.npmjs.org", path="/evil-pkg/-/evil-pkg-1.0.0.tgz")
        run(f_, second)
    assert second.response.status_code == 200


def test_debian_and_test_pypi_stay_blocked(addon_idx):
    for host in ["deb.debian.org", "security.debian.org", "test.pypi.org", "objects.githubusercontent.com"]:
        f = make_flow(host=host, path="/x")
        run(addon_idx, f)
        assert f.response.status_code == 403


def test_run_is_none_without_run_name(clock, log_path, idx_file):
    f_ = make_addon(clock, log_path, malicious_index=str(idx_file), reverse=lambda ip: None)
    with taddons.context(f_):
        run(f_, make_flow(host="registry.npmjs.org", path="/left-pad/-/left-pad-1.3.0.tgz"))
    assert lines(log_path)[-1]["run"] is None


def test_uppercase_dotted_registry_host_is_still_checked(addon_idx, log_path):
    f = make_flow(host="REGISTRY.npmjs.org.", path="/evil-pkg/-/evil-pkg-1.0.0.tgz")
    run(addon_idx, f)
    assert f.response.status_code == 403
    assert lines(log_path)[-1]["package"]["name"] == "evil-pkg"


def test_slow_reverse_lookup_cannot_stall_a_flow(clock, log_path, idx_file, monkeypatch):
    import time as _t
    from proxy import filter as filt
    monkeypatch.setattr(filt, "RUN_LOOKUP_SECONDS", 0.2)
    f_ = make_addon(clock, log_path, malicious_index=str(idx_file), reverse=lambda ip: _t.sleep(1.5) or "run-x.runnet-x")
    f = make_flow(host="registry.npmjs.org", path="/left-pad/-/left-pad-1.3.0.tgz")
    elapsed = []

    async def go():
        start = _t.monotonic()
        await f_.requestheaders(f)  # returns the warm-up coroutine for a registry host
        elapsed.append(_t.monotonic() - start)

    with taddons.context(f_):
        asyncio.run(go())  # the worker thread still sleeps at shutdown, so time inside the coroutine
    assert elapsed[0] < 0.8  # bound is 0.2 s, the lookup takes 1.5 s
    assert f_._run_of("10.0.0.5") is None
