import json
from pathlib import Path

import pytest

from proxy.pkgcheck import (
    Package,
    build_index,
    load_index,
    normalize,
    package_path,
    parse_package,
)

FIXTURES = Path(__file__).parent.parent / "fixtures" / "malicious-packages"


def _fixture_records():
    return [json.loads(p.read_text()) for p in sorted(FIXTURES.rglob("*.json"))]


@pytest.mark.parametrize("host", ["registry.npmjs.org", "registry.yarnpkg.com"])
@pytest.mark.parametrize("path", ["/@acme/hijacked/-/hijacked-2.0.1.tgz", "/@acme%2fhijacked/-/hijacked-2.0.1.tgz"])
def test_parse_npm_scoped_both_spellings(host, path):
    assert parse_package(host, path) == Package("npm", "@acme/hijacked", "2.0.1")


def test_parse_npm_plain():
    assert parse_package("registry.npmjs.org", "/left-pad/-/left-pad-1.3.0.tgz?x=1") == Package("npm", "left-pad", "1.3.0")


def test_parse_pypi_wheel_and_sdist():
    base = "/packages/ab/cd/0123/"
    assert parse_package("files.pythonhosted.org", base + "Foo_Bar.baz-1.0-py3-none-any.whl") == Package("PyPI", "foo-bar-baz", "1.0")
    assert parse_package("files.pythonhosted.org", base + "requests-2.32.3.tar.gz") == Package("PyPI", "requests", "2.32.3")
    assert parse_package("files.pythonhosted.org", base + "requests-2.32.3-py3-none-any.whl.metadata") is None
    assert not package_path("files.pythonhosted.org", base + "requests-2.32.3-py3-none-any.whl.metadata")


def test_normalize_pypi_spellings():
    assert normalize("PyPI", "Foo_Bar.baz") == normalize("PyPI", "foo-bar--baz") == "foo-bar-baz"


def test_parse_go_escaped_module():
    assert parse_package("proxy.golang.org", "/github.com/!azure/badmod/@v/v1.2.3.zip") == Package("Go", "github.com/Azure/badmod", "v1.2.3")
    assert parse_package("proxy.golang.org", "/github.com/!azure/badmod/@v/v1.2.3.mod") is None


def test_parse_crates_both_paths():
    assert parse_package("static.crates.io", "/crates/bad_crate/bad_crate-0.1.0.crate") == Package("crates.io", "bad-crate", "0.1.0")
    assert parse_package("crates.io", "/api/v1/crates/bad_crate/0.1.0/download") == Package("crates.io", "bad-crate", "0.1.0")


def test_parse_static_crates_both_forms():
    """cargo's default `dl` is https://static.crates.io/crates, so it asks for crates/<name>/<version>/download
    (final review FR2). The <name>-<version>.crate form stays."""
    assert parse_package("static.crates.io", "/crates/bad_crate/0.1.0/download") == Package("crates.io", "bad-crate", "0.1.0")
    assert parse_package("static.crates.io", "/crates/serde/1.0.219/download") == Package("crates.io", "serde", "1.0.219")
    assert parse_package("static.crates.io", "/crates/serde/serde-1.0.219.crate") == Package("crates.io", "serde", "1.0.219")
    assert package_path("static.crates.io", "/crates/serde/1.0.219/download")


@pytest.mark.parametrize("path", ["/crates/serde/download", "/crates/serde/1.0.0/x/download", "/other/serde/1.0.0/download",
                                  "/crates//1.0.0/download", "/crates/serde//download", "/crates/serde/../download",
                                  "/crates/serde/1.0.0/download/", "/crates/serde%2Fx/1.0.0/download"])
def test_odd_static_crates_download_paths_fail_closed(path):
    assert package_path("static.crates.io", path)
    assert parse_package("static.crates.io", path) is None


def test_metadata_paths_are_not_packages():
    for host, path in [("registry.npmjs.org", "/left-pad"), ("pypi.org", "/simple/requests/"),
                       ("index.crates.io", "/se/rd/serde"), ("sum.golang.org", "/lookup/x@v1")]:
        assert parse_package(host, path) is None and not package_path(host, path)


def test_unparsed_package_shapes_are_package_paths():
    assert package_path("registry.npmjs.org", "/weird.tgz") and parse_package("registry.npmjs.org", "/weird.tgz") is None
    assert package_path("files.pythonhosted.org", "/packages/ab/cd/setup.exe")


def test_index_match_rules(tmp_path):
    idx = build_index(_fixture_records(), source="fixture", built="2099-01-03T00:00:00Z")
    p = tmp_path / "i.json"; p.write_text(json.dumps(idx))
    index = load_index(str(p))
    assert index.match(Package("npm", "evil-pkg", "9.9.9")) == "MAL-2099-0001"
    assert index.match(Package("npm", "@acme/hijacked", "2.0.1")) == "MAL-2099-0002"
    assert index.match(Package("npm", "@acme/hijacked", "2.0.2")) is None
    assert index.match(Package("PyPI", "foo-bar-baz", "0.1")) == "MAL-2099-0003"
    assert index.match(Package("Go", "github.com/Azure/badmod", "v1.2.3")) == "MAL-2099-0004"
    assert index.match(Package("crates.io", "bad-crate", "1.0.0")) == "MAL-2099-0005"
    assert index.match(Package("npm", "fixed-later", "1.0.1")) is None
    assert idx["skipped_ranges"] == 1
    assert index.match(Package("npm", "old-bad", "1.0.0")) is None  # withdrawn


def test_load_index_rejects_bad_files(tmp_path):
    for text in ["not json", '{"format": 2, "packages": {}}', '{"format": 1}']:
        p = tmp_path / "bad.json"; p.write_text(text)
        with pytest.raises(ValueError):
            load_index(str(p))


@pytest.mark.parametrize("host", ["files.pythonhosted.org", "registry.npmjs.org", "proxy.golang.org", "static.crates.io"])
@pytest.mark.parametrize("path", ["//packages/ab/cd/x-1.0.tar.gz", "/x/../packages/ab/cd/x-1.0.tar.gz", "/a/./b/x.tgz", "/a/b/.."])
def test_odd_paths_fail_closed(host, path):
    assert package_path(host, path)
    assert parse_package(host, path) is None


def test_trailing_slash_metadata_still_not_package():
    assert not package_path("pypi.org", "/simple/requests/")


def test_pythonhosted_non_metadata_is_package_path():
    assert package_path("files.pythonhosted.org", "/other/thing.bin")
    assert not package_path("files.pythonhosted.org", "/packages/ab/x-1.whl.metadata")


def test_go_version_prefix_ignored(tmp_path):
    rec = {"id": "MAL-2099-0100", "affected": [{"package": {"ecosystem": "Go", "name": "example.com/m"}, "versions": ["1.2.3"]}]}
    p = tmp_path / "i.json"; p.write_text(json.dumps(build_index([rec], "t", "2099")))
    assert load_index(str(p)).match(Package("Go", "example.com/m", "v1.2.3")) == "MAL-2099-0100"
    rec["affected"][0]["versions"] = ["v1.2.3"]
    p.write_text(json.dumps(build_index([rec], "t", "2099")))
    assert load_index(str(p)).match(Package("Go", "example.com/m", "1.2.3")) == "MAL-2099-0100"


@pytest.mark.parametrize("host", ["registry.npmjs.org.", "Registry.npmjs.org:443", "registry.npmjs.org.:8443"])
def test_host_trailing_dot_and_port(host):
    assert parse_package(host, "/left-pad/-/left-pad-1.3.0.tgz") == Package("npm", "left-pad", "1.3.0")
    assert package_path(host, "/weird.tgz")
