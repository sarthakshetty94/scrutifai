"""The Dockerfile of a PC's own image (images/local): the reference generator, the two fragments and the sample.

The command line's generator (TypeScript) is held to the same sample: images/local/sample/Dockerfile.expected."""

import importlib.util
import json
import re
from pathlib import Path

import pytest

ROOT = Path(__file__).resolve().parents[2]
LOCAL = ROOT / "images" / "local"
PACKS = ROOT / "images" / "packs"
V1 = ROOT / "images" / "linux-desktop-v1"

_spec = importlib.util.spec_from_file_location("scrutifai_local_generate", LOCAL / "generate.py")
gen = importlib.util.module_from_spec(_spec)
_spec.loader.exec_module(gen)

REAL = gen.load_packs(PACKS)
FAKE = {
    "zeta": {"recommended": True, "needs": []},
    "alpha": {"recommended": False, "needs": []},
    "beta": {"recommended": True, "needs": []},
    "addon": {"recommended": False, "needs": ["zeta"]},
    "deep": {"recommended": False, "needs": ["addon", "alpha"]},
}


def test_sample_matches_the_generator():
    choice = json.loads((LOCAL / "sample" / "choice.json").read_text(encoding="utf-8"))
    want = (LOCAL / "sample" / "Dockerfile.expected").read_bytes()
    got = gen.generate(choice["base"], choice["packs"]).encode("utf-8")
    assert got == want, "run: python images/local/generate.py --base <base> --packs <ids> > sample/Dockerfile.expected"
    assert b"\r" not in want


def test_same_choice_same_text_whatever_the_order_given():
    a = gen.generate("scrutifai-desktop-base:dev", ["gimp", "blender", "bonsai"])
    b = gen.generate("scrutifai-desktop-base:dev", ["bonsai", "blender", "gimp", "blender"])
    assert a == b


def test_order_recommended_first_then_by_id_and_needs_before():
    assert gen.resolve(["alpha", "zeta", "beta"], FAKE) == ["beta", "zeta", "alpha"]
    # a need is added, and comes before the pack that needs it
    assert gen.resolve(["addon"], FAKE) == ["zeta", "addon"]
    assert gen.resolve(["deep", "beta"], FAKE) == ["beta", "zeta", "addon", "alpha", "deep"]


def test_adding_a_pack_that_is_not_recommended_keeps_the_recommended_steps_first():
    before = gen.resolve(["recommended"], REAL)
    extra = next(i for i, p in REAL.items() if not p["recommended"] and not p["needs"])
    after = gen.resolve(before + [extra], REAL)
    assert after[: len(before)] == before, "the recommended packs' build steps stay cached"
    assert after[len(before):] == [extra]


def test_recommended_and_basic():
    assert gen.resolve(["recommended"], FAKE) == ["beta", "zeta"]
    assert gen.resolve(["basic"], FAKE) == []
    assert gen.resolve([], FAKE) == []
    text = gen.generate("scrutifai-desktop-base:dev", ["basic"])
    assert "install.sh" not in text
    assert "bash /packs/finish.sh\n" in text, "a computer with no pack still gets its packs.json"


@pytest.mark.parametrize("bad", [
    "../etc", "blender/../../x", "Blender", "blender;rm", "blender install", "", "a" * 41, "-x", "no-such-pack",
    "blender\nRUN id", "recommended2", ".", "packs/blender",
])
def test_an_id_that_is_not_a_real_pack_is_refused(bad):
    with pytest.raises(gen.ChoiceError):
        gen.resolve([bad], REAL)
    with pytest.raises(gen.ChoiceError):
        gen.resolve(["blender", bad], REAL)


def test_render_checks_ids_and_base_again():
    cert = (LOCAL / "certificate.dockerfile").read_text(encoding="utf-8")
    fin = (LOCAL / "finish.dockerfile").read_text(encoding="utf-8")
    with pytest.raises(gen.ChoiceError):
        gen.render("scrutifai-desktop-base:dev", ["x y"], cert, fin)
    for base in ("base\nRUN id", "base image", "", "Base", "base;x", "$(id)"):
        with pytest.raises(gen.ChoiceError):
            gen.render(base, [], cert, fin)
    for base in ("scrutifai-desktop-base:dev", "ghcr.io/scrutifai/desktop-base:1.0.0",
                 "registry.example.com:5000/scrutifai/desktop-base@sha256:" + "a" * 64):
        assert gen.render(base, [], cert, fin).splitlines()[1] == f"FROM {base}"


def test_needs_loop_and_missing_need_are_refused():
    with pytest.raises(gen.ChoiceError):
        gen.resolve(["a"], {"a": {"needs": ["b"]}, "b": {"needs": ["a"]}})
    with pytest.raises(gen.ChoiceError):
        gen.resolve(["a"], {"a": {"needs": ["gone"]}})


def test_shape_of_the_dockerfile():
    text = gen.generate("scrutifai-desktop-base:dev", ["blender", "audacity"])
    lines = text.splitlines()
    assert lines[0].startswith("# ScrutifAI made this file")
    assert lines[1] == "FROM scrutifai-desktop-base:dev"
    assert not any(line.startswith("# syntax=") for line in lines), "a syntax line would download a frontend image"
    cert = (LOCAL / "certificate.dockerfile").read_text(encoding="utf-8")
    fin = (LOCAL / "finish.dockerfile").read_text(encoding="utf-8")
    assert text.index(cert) < text.index("# pack: blender") < text.index("# pack: audacity")
    assert text.endswith(fin)
    runs = [line for line in lines if line.startswith("RUN ") and "install.sh" in line]
    assert runs == [
        "RUN --mount=type=bind,source=packs/lib.sh,target=/packs/lib.sh"
        f" --mount=type=bind,source=packs/{i},target=/packs/{i} --mount=type=cache,target=/cache"
        f" bash /packs/{i}/install.sh" for i in ("blender", "audacity")
    ], "one RUN per pack"
    assert "bash /packs/finish.sh blender audacity\n" in text
    assert lines[-2:] == ["USER agent", "WORKDIR /home/agent"]


def test_certificate_fragment_runs_every_trust_step_of_the_full_image():
    """The steps the full image runs for proxy-ca.crt, each one found in the fragment (or, for Firefox, its pack)."""
    full = (V1 / "Dockerfile").read_text(encoding="utf-8")
    cert = (LOCAL / "certificate.dockerfile").read_text(encoding="utf-8")
    path = "/usr/local/share/ca-certificates/scrutifai-egress.crt"
    assert f"COPY proxy-ca.crt {path}" in full and f"COPY proxy-ca.crt {path}" in cert
    assert "RUN update-ca-certificates" in full and "update-ca-certificates" in cert
    nss = 'certutil -d sql:/opt/desk/home-skel/.pki/nssdb -A -t "C,," -n scrutifai-egress'
    assert nss in full and nss in cert
    assert f"NODE_EXTRA_CA_CERTS={path}" in full and f"ENV NODE_EXTRA_CA_CERTS={path}" in cert
    assert f'"Certificates": {{"Install": ["{path}"]}}' in full
    policy = json.loads((PACKS / "firefox" / "policies.json").read_text(encoding="utf-8"))
    assert policy["policies"]["Certificates"]["Install"] == [path]
    # Nothing else in the full image names the certificate.
    code = [line for line in full.splitlines() if not line.lstrip().startswith("#")]
    named = [line for line in code if "scrutifai-egress.crt" in line or "proxy-ca" in line]
    assert len(named) == 4, named
    # The private key never enters an image: a file holding one stops the build.
    assert '! grep -q "PRIVATE KEY"' in cert
    assert cert.lstrip().startswith("#") and "USER root" in cert


def test_finish_fragment_sets_the_proxy_and_the_user_last():
    full = (V1 / "Dockerfile").read_text(encoding="utf-8")
    fin = (LOCAL / "finish.dockerfile").read_text(encoding="utf-8")
    for name in ("HTTP_PROXY", "HTTPS_PROXY", "http_proxy", "https_proxy"):
        assert f"{name}=http://scrutifai-egress:8080" in full and f"{name}=http://scrutifai-egress:8080" in fin
    for name in ("NO_PROXY", "no_proxy"):
        assert f"{name}=localhost,127.0.0.1,::1" in full and f"{name}=localhost,127.0.0.1,::1" in fin
    assert fin.rstrip().splitlines()[-2:] == ["USER agent", "WORKDIR /home/agent"]


def test_fragments_have_unix_line_endings():
    for name in ("certificate.dockerfile", "finish.dockerfile", "generate.py", "README.md"):
        assert b"\r" not in (LOCAL / name).read_bytes(), name


def test_load_packs_is_the_allow_list_of_real_folders(tmp_path):
    (tmp_path / "good").mkdir()
    (tmp_path / "good" / "pack.json").write_text('{"id": "good"}')
    (tmp_path / "good" / "install.sh").write_text("#!/bin/bash\n")
    (tmp_path / "no-script").mkdir()
    (tmp_path / "no-script" / "pack.json").write_text("{}")
    (tmp_path / "Bad_Name").mkdir()
    (tmp_path / "Bad_Name" / "pack.json").write_text("{}")
    (tmp_path / "Bad_Name" / "install.sh").write_text("")
    (tmp_path / "lib.sh").write_text("")
    assert list(gen.load_packs(tmp_path)) == ["good"]
    assert re.fullmatch(gen.ID, "good")
