"""The run marker (host_agent/docker_runner.py): production's label and names by default, and a second stack's own label,
name prefix and egress when set, so neither host agent removes or joins the other's run containers. A fake Docker
client records the calls; nothing touches the real Docker."""

import importlib

import pytest
from docker.errors import NotFound

from core.slots.hardware.profiles import HardwareProfile
from host_agent import docker_runner

ENV = ("SCRUTIFAI_RUN_LABEL", "SCRUTIFAI_RUN_NAME_PREFIX", "SCRUTIFAI_EGRESS_CONTAINER", "SCRUTIFAI_HOST_AGENT_CONTAINER")


class FakeNet:
    def __init__(self, name, labels):
        self.name = name
        self.attrs = {"Labels": labels}
        self.connected: list[tuple[str, dict]] = []
        self.containers = []
        self.removed = False

    def connect(self, name, **kw):
        self.connected.append((name, kw))

    def reload(self):
        pass

    def remove(self):
        self.removed = True


class FakeContainer:
    def __init__(self, name, labels):
        self.name = name
        self.labels = labels
        self.removed = False

    def remove(self, force=False):
        self.removed = True


class FakeList:
    def __init__(self, items, label_key):
        self.items = items
        self.label_key = label_key
        self.filters: list[dict] = []

    def list(self, all=False, filters=None, names=None):
        self.filters.append(filters or {})
        key = (filters or {}).get("label")
        return [i for i in self.items if key is None or key in self.label_key(i)]

    def get(self, name):  # create() asks for the egress container's address on the run network
        for i in self.items:
            if i.name == name:
                return i
        raise NotFound("no such container")


class FakeClient:
    def __init__(self, containers=(), networks=()):
        self.containers = FakeList(list(containers), lambda c: c.labels)
        self.networks = FakeList(list(networks), lambda n: n.attrs["Labels"])
        self.made: list[FakeNet] = []

        def create(name, driver, internal, labels):
            net = FakeNet(name, labels)
            self.made.append(net)
            return net

        self.networks.create = create

        class Volumes:  # team volumes (tests/host_agent/test_team_volume.py)
            def prune(self, filters=None):
                pass

        self.volumes = Volumes()

    def info(self):
        return {"NCPU": 4, "MemTotal": 8 * 1024**3}


@pytest.fixture
def marker(monkeypatch):
    """Reload docker_runner with the given environment; restore production's afterwards."""

    def load(**env):
        for k in ENV:
            monkeypatch.delenv(k, raising=False)
        for k, v in env.items():
            monkeypatch.setenv(k, v)
        return importlib.reload(docker_runner)

    yield load
    for k in ENV:
        monkeypatch.delenv(k, raising=False)
    importlib.reload(docker_runner)


PROFILE = HardwareProfile(name="cpu", cpus=2, memory="4g", gpu=False)


def test_production_defaults(marker):
    dr = marker()
    assert (dr.LABEL, dr.EGRESS, dr.HOST_AGENT) == ("scrutifai.run", "scrutifai-egress", "scrutifai-host-agent")
    assert dr.container_name("abc") == "run-abc" and dr.network_name("abc") == "runnet-abc"
    kw = dr.DockerRunner(client=FakeClient()).run_kwargs("abc", PROFILE)
    assert kw["name"] == "run-abc" and kw["labels"] == {"scrutifai.run": "abc"} and kw["network"] == "runnet-abc"


def test_production_joins_its_egress_without_an_alias(marker):
    dr = marker()
    client = FakeClient()
    runner = dr.DockerRunner(client=client)
    runner.client.containers.run = lambda **kw: (_ for _ in ()).throw(RuntimeError("stop here"))
    with pytest.raises(RuntimeError):
        runner.create("abc", PROFILE)
    assert client.made[0].connected == [("scrutifai-egress", {}), ("scrutifai-host-agent", {})]


def test_prototype_marker_names_label_and_egress_alias(marker):
    dr = marker(
        SCRUTIFAI_RUN_LABEL="scrutifai.proto.run",
        SCRUTIFAI_RUN_NAME_PREFIX="scrutifai-proto-",
        SCRUTIFAI_EGRESS_CONTAINER="scrutifai-proto-egress",
        SCRUTIFAI_HOST_AGENT_CONTAINER="scrutifai-proto-host-agent",
    )
    assert dr.container_name("abc") == "scrutifai-proto-run-abc"
    assert dr.network_name("abc") == "scrutifai-proto-runnet-abc"
    client = FakeClient()
    runner = dr.DockerRunner(client=client)
    kw = runner.run_kwargs("abc", PROFILE)
    assert kw["name"] == "scrutifai-proto-run-abc"
    assert kw["labels"] == {"scrutifai.proto.run": "abc"}  # no scrutifai.run: production's agent never sees it
    runner.client.containers.run = lambda **kw: (_ for _ in ()).throw(RuntimeError("stop here"))
    with pytest.raises(RuntimeError):
        runner.create("abc", PROFILE)
    net = client.made[0]
    assert net.name == "scrutifai-proto-runnet-abc" and net.attrs["Labels"] == {"scrutifai.proto.run": "abc"}
    assert net.connected == [("scrutifai-proto-egress", {"aliases": ["scrutifai-egress"]}), ("scrutifai-proto-host-agent", {})]


def test_each_agent_removes_only_its_own_orphans(marker):
    prod_c = FakeContainer("run-p1", {"scrutifai.run": "p1"})
    proto_c = FakeContainer("scrutifai-proto-run-x1", {"scrutifai.proto.run": "x1"})
    prod_n = FakeNet("runnet-p1", {"scrutifai.run": "p1"})
    proto_n = FakeNet("scrutifai-proto-runnet-x1", {"scrutifai.proto.run": "x1"})

    dr = marker(SCRUTIFAI_RUN_LABEL="scrutifai.proto.run", SCRUTIFAI_RUN_NAME_PREFIX="scrutifai-proto-")
    dr.DockerRunner(client=FakeClient([prod_c, proto_c], [prod_n, proto_n])).remove_orphans(set())
    assert proto_c.removed and proto_n.removed
    assert not prod_c.removed and not prod_n.removed

    proto_c.removed = proto_n.removed = False
    dr = marker()
    dr.DockerRunner(client=FakeClient([prod_c, proto_c], [prod_n, proto_n])).remove_orphans(set())
    assert prod_c.removed and prod_n.removed
    assert not proto_c.removed and not proto_n.removed
