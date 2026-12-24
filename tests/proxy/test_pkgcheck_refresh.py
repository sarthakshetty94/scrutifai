import io
import tarfile
from pathlib import Path

from proxy.pkgcheck import Package, load_index
from proxy.pkgcheck_refresh import main, records_from_tar

FIXTURES = Path(__file__).parent.parent / "fixtures" / "malicious-packages"
ROOT = Path(__file__).parent.parent.parent


def _fixture_tar() -> bytes:
    buf = io.BytesIO()
    with tarfile.open(fileobj=buf, mode="w:gz") as tar:
        for p in sorted(FIXTURES.rglob("*.json")):
            tar.add(str(p), arcname="malicious-packages-main/" + p.relative_to(FIXTURES).as_posix())
        junk = b"{not json"
        info = tarfile.TarInfo("malicious-packages-main/osv/malicious/npm/bad/MAL-bad.json")
        info.size = len(junk)
        tar.addfile(info, io.BytesIO(junk))
    return buf.getvalue()


def test_records_from_tar_reads_malicious_only():
    ids = {r["id"] for r in records_from_tar(io.BytesIO(_fixture_tar()))}
    assert ids == {"MAL-2099-0001", "MAL-2099-0002", "MAL-2099-0003", "MAL-2099-0004", "MAL-2099-0005", "MAL-2099-0006"}


def test_main_writes_a_loadable_index(tmp_path):
    out = tmp_path / "idx.json"
    assert main([str(out)], opener=lambda url, timeout: io.BytesIO(_fixture_tar()), min_entries=1) == 0
    assert load_index(str(out)).match(Package("npm", "evil-pkg", "1.0.0")) == "MAL-2099-0001"
    assert not (tmp_path / "idx.tmp").exists()


def test_main_keeps_old_index_when_too_small(tmp_path):
    out = tmp_path / "idx.json"
    out.write_text("OLD")
    assert main([str(out)], opener=lambda url, timeout: io.BytesIO(_fixture_tar())) == 1
    assert out.read_text() == "OLD"


def test_main_keeps_old_index_when_validation_fails(tmp_path, monkeypatch):
    import proxy.pkgcheck_refresh as r
    out = tmp_path / "idx.json"
    out.write_text("OLD")
    def bad(path):
        raise ValueError("bad")
    monkeypatch.setattr(r, "load_index", bad)
    assert main([str(out)], opener=lambda url, timeout: io.BytesIO(_fixture_tar()), min_entries=1) == 1
    assert out.read_text() == "OLD"
    assert not (tmp_path / "idx.json.tmp").exists()


def test_main_survives_a_failed_download(tmp_path):
    def boom(url, timeout):
        raise OSError("down")
    assert main([str(tmp_path / "idx.json")], opener=boom) == 1


def test_check_mode_reports_a_loadable_index(tmp_path):
    good = tmp_path / "idx.json"
    assert main([str(good)], opener=lambda url, timeout: io.BytesIO(_fixture_tar()), min_entries=1) == 0
    def no_download(url, timeout):
        raise AssertionError("--check must not download")
    assert main(["--check", str(good)], opener=no_download) == 0
    bad = tmp_path / "bad.json"
    bad.write_text("{")
    assert main(["--check", str(bad)], opener=no_download) == 1
    assert main(["--check", str(tmp_path / "missing.json")], opener=no_download) == 1
    assert main(["--check"], opener=no_download) == 1
    assert bad.read_text() == "{"  # --check never writes


def _run_sh(docker: str) -> str:
    return docker.split("COPY <<'EOF' /opt/egress/run.sh", 1)[1].split("\nEOF\n", 1)[0]


def test_egress_container_runs_the_refresh():
    docker = (ROOT / "proxy/Dockerfile").read_text(encoding="utf-8")
    assert "pkgcheck.py" in docker and "pkgcheck_refresh.py" in docker
    run_sh = _run_sh(docker)
    loop_at, mitm_at = run_sh.index("while :; do"), run_sh.index("exec gosu mitmproxy mitmdump")
    assert loop_at < mitm_at
    end = run_sh.index(") &", loop_at)  # the loop runs in the background
    assert end < mitm_at
    loop = run_sh[loop_at:end]
    # Final review FR3: the refresh runs only inside the background loop, so mitmdump starts at once.
    assert run_sh.count('pkgcheck_refresh.py "$MALICIOUS_INDEX"') == loop.count('pkgcheck_refresh.py "$MALICIOUS_INDEX"') == 1
    assert "timeout 1800" not in run_sh[:loop_at]
    assert "sleep 86400" in loop and "sleep 600" in loop
    assert 'pkgcheck_refresh.py "$MALICIOUS_INDEX" || true' in loop  # set -e must not end the loop
    assert "--check" in run_sh
    compose = (ROOT / "deploy/host/docker-compose.yml").read_text(encoding="utf-8")
    assert "egress-data:/data" in compose
