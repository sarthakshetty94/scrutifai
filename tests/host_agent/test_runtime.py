"""The Docker runtime setting: runsc lifts noexec on CPU computers, every capability but CHOWN is dropped."""

from types import SimpleNamespace

import pytest

from core.registry import get
from host_agent.docker_runner import DockerRunner

CPU, GPU = get("hardware", "cpu"), get("hardware", "gpu")


def opts(kw, mount):
    return kw["tmpfs"][mount].split(",")


def assert_no_suid_dev(kw):
    for mount in kw["tmpfs"]:
        assert not {"suid", "dev"} & set(opts(kw, mount)), mount


def test_default_runtime_keeps_noexec_and_drops_caps():
    kw = DockerRunner(client=object(), runtime="").run_kwargs("x", CPU)
    assert "runtime" not in kw
    assert "noexec" in opts(kw, "/tmp") and "noexec" in opts(kw, "/home/agent")
    assert "exec" not in opts(kw, "/tmp") and "exec" not in opts(kw, "/home/agent")
    assert_no_suid_dev(kw)
    assert kw["cap_drop"] == ["ALL"] and kw["cap_add"] == ["CHOWN"]
    assert kw["security_opt"] == ["no-new-privileges"]


def test_runsc_cpu_run_lifts_noexec_except_rec():
    kw = DockerRunner(client=object(), runtime="runsc").run_kwargs("x", CPU)
    assert kw["runtime"] == "runsc"
    for mount in ("/tmp", "/home/agent"):  # Docker adds noexec to every tmpfs unless `exec` is explicit
        assert "exec" in opts(kw, mount) and "noexec" not in opts(kw, mount)
    assert "noexec" in opts(kw, "/rec") and "exec" not in opts(kw, "/rec")
    assert_no_suid_dev(kw)
    assert kw["cap_drop"] == ["ALL"] and kw["cap_add"] == ["CHOWN"]


def test_gpu_run_keeps_default_runtime_and_noexec():
    kw = DockerRunner(client=object(), runtime="runsc", wsl_gpu=True).run_kwargs("x", GPU)
    assert "runtime" not in kw and "noexec" in opts(kw, "/home/agent") and "exec" not in opts(kw, "/home/agent")
    assert_no_suid_dev(kw)


def test_runc_named_keeps_noexec():
    kw = DockerRunner(client=object(), runtime="runc").run_kwargs("x", CPU)
    assert kw["runtime"] == "runc" and "noexec" in opts(kw, "/tmp") and "exec" not in opts(kw, "/tmp")
    assert_no_suid_dev(kw)


def test_home_lets_root_reach_the_team_folder():
    """cap_drop ALL leaves root without DAC_OVERRIDE: a 0700 home (Docker copies the image's mode onto the tmpfs) hides
    /home/agent/team from the root chown in create(). 0711 lets it through without letting anyone list the home."""
    for runtime in ("", "runsc"):
        assert "mode=0711" in opts(DockerRunner(client=object(), runtime=runtime).run_kwargs("x", CPU), "/home/agent")


def test_runsc_gets_the_egress_address_in_hosts():
    """gVisor's network stack does not see Docker's DNS redirect, so under runsc the proxy name goes in /etc/hosts."""
    on = DockerRunner(client=object(), runtime="runsc")
    assert on.run_kwargs("x", CPU, egress_ip="172.20.0.2")["extra_hosts"] == {"scrutifai-egress": "172.20.0.2"}
    assert "extra_hosts" not in on.run_kwargs("x", CPU)
    assert "extra_hosts" not in DockerRunner(client=object(), runtime="").run_kwargs("x", CPU, egress_ip="172.20.0.2")
    assert "extra_hosts" not in DockerRunner(client=object(), runtime="runsc", wsl_gpu=True).run_kwargs(
        "x", GPU, egress_ip="172.20.0.2")


def test_check_runtime():
    client = SimpleNamespace(info=lambda: {"Runtimes": {"runc": {}, "runsc": {}}})
    DockerRunner(client=client, runtime="runsc").check_runtime()
    DockerRunner(client=client, runtime="").check_runtime()
    with pytest.raises(RuntimeError, match="no runtime 'kata'"):
        DockerRunner(client=client, runtime="kata").check_runtime()
