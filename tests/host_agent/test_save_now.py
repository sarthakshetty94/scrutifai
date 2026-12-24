"""Save now (core.hostproto.SaveFiles, host_agent/supervisor.py save_files): a live run copies what its stop would save
as `live_copy` uploads, off the command queue, never failing the run, stopping when a stop comes; and the `files_in`
event once added files are in; and one file (core.hostproto.SaveFile, save_file) beside it. Fake runner and uploader
only."""

import asyncio
import io

from core.hostproto import RunEventMsg, SaveFile, SaveFiles
from core.settings import settings
from host_agent.supervisor import ONE_FILE
from tests.host_agent.test_supervisor import _make, _started_with, _until
from tests.host_agent.test_team_volume import TeamRunner, _team_sup


def _saved_events(sent):
    return [m.payload for m in sent if isinstance(m, RunEventMsg) and m.kind == "files_saved"]


async def test_lead_copies_outputs_and_team_folder_as_live_copy_and_the_run_goes_on():
    sup, runner, uploads = _team_sup(lead=True)
    sent: list = []

    async def send(msg):
        sent.append(msg)

    sup._send = send
    await sup.start()
    await sup.save_files()
    assert uploads.files[("live_copy", "a.txt")] == b"1"
    assert uploads.files[("live_copy", "team/plan.md")] == b"PLAN"
    assert uploads.files[("live_copy", "team/data/x.csv")] == b"1,2"
    assert not any(k == "output" for k, _ in uploads.files)  # the stop's outputs are untouched
    assert not any(p.startswith("team/.scrutifai-transfer") for _, p in uploads.files)
    assert _saved_events(sent) == [{"files": 3, "bytes": 8, "skipped": 0, "stopped": False}]
    assert not sup.finished and not sup.saving_files
    await sup.stop("user")  # the stop still saves the outputs as before
    assert uploads.files[("output", "a.txt")] == b"1" and uploads.files[("output", "team/plan.md")] == b"PLAN"


async def test_worker_copies_only_its_outputs():
    sup, runner, uploads = _team_sup(lead=False)
    await sup.start()
    await sup.save_files()
    assert set(uploads.files) == {("live_copy", "a.txt")}
    await sup.stop("user")


async def test_copy_keeps_to_the_output_cap_and_skips_a_refused_file():
    sup, runner, harness, uploads, sent, log = _make(outputs=[("a.txt", b"1"), ("bad.txt", b"22"), ("big.bin", b"x" * 50), ("c.txt", b"3")],
                                                    output_limit_bytes=10)
    await sup.start()
    uploads.fail_paths.add("bad.txt")
    await sup.save_files()
    assert set(uploads.files) == {("live_copy", "a.txt")}  # bad.txt refused, big.bin over the cap, c.txt after it
    [ev] = _saved_events(sent)
    assert ev == {"files": 1, "bytes": 1, "skipped": 3, "stopped": False}
    assert not sup.finished
    await sup.stop("user")


async def test_a_broken_copy_never_fails_the_run():
    sup, runner, harness, uploads, sent, log = _make(outputs=[("a.txt", RuntimeError("tar died"))])
    await sup.start()
    await sup.save_files()
    [ev] = _saved_events(sent)
    assert "tar died" in ev["error"] and ev["files"] == 0
    assert not sup.finished
    assert not any(getattr(m, "status", None) == "failed" for m in sent)


async def test_a_stop_ends_the_copy():
    sup, runner, harness, uploads, sent, log = _make(outputs=[(f"f{i}.txt", b"x") for i in range(20)])
    await sup.start()
    uploads.kind_delay["live_copy"] = 0.05
    copying = asyncio.create_task(sup.save_files())
    await _until(lambda: len(uploads.files) >= 2)
    sup.note_stop()
    await copying
    [ev] = _saved_events(sent)
    assert ev["stopped"] is True and ev["files"] < 20
    await sup.stop("user")


async def test_save_files_on_a_run_not_up_says_so():
    sup, runner, harness, uploads, sent, log = _make(outputs=[("a.txt", b"1")])
    await sup.save_files()  # never started
    [ev] = _saved_events(sent)
    assert ev["error"] == "the run is not up" and uploads.files == {}


async def test_host_agent_runs_save_files_off_the_queue_and_one_at_a_time():
    from host_agent.main import HostAgent, _Run

    sup, runner, harness, uploads, sent, log = _make(outputs=[("a.txt", b"1")])
    await sup.start()
    uploads.kind_delay["live_copy"] = 0.3
    agent = HostAgent("h", "tok", "ws://cp", 4, 0, runner=None)
    agent.runs[sup.run_id] = _Run(sup)
    msg = SaveFiles(req_id="q1", run_id=sup.run_id).model_dump_json()
    assert (await agent.handle(msg)).ok
    await _until(lambda: sup.saving_files)
    again = await agent.handle(SaveFiles(req_id="q2", run_id=sup.run_id).model_dump_json())
    assert not again.ok and "already saving" in again.error
    await _until(lambda: _saved_events(sent))
    unknown = await agent.handle(SaveFiles(req_id="q3", run_id="00000000-0000-0000-0000-000000000000").model_dump_json())
    assert not unknown.ok and unknown.error == "unknown run"
    await sup.stop("user")


async def test_added_files_send_files_in_once_they_are_in():
    sup, runner, harness, sent, log = await _started_with({"teams/ab12cd34/x/pic.jpg": b"A"}, [("teams/ab12cd34/x/pic.jpg", 1, 10.0)])
    await sup.add_files(["teams/ab12cd34/x/pic.jpg"])
    [ev] = [m for m in sent if isinstance(m, RunEventMsg) and m.kind == "files_in"]
    assert ev.payload == {"paths": ["teams/ab12cd34/x/pic.jpg"]}
    assert runner.files["/home/agent/files/teams/ab12cd34/x/pic.jpg"] == b"A"
    await sup.stop("user")


# -- one file (core.hostproto.SaveFile, ws-p) -------------------------------------------------------

VIDEO = "/home/agent/team/final/PREVIEW_first_cut_with_sound.mp4"


class OneFileRunner(TeamRunner):
    """A computer whose files are `disk` (absolute path -> bytes): the plain-file check and `tar -C parent name`. The tar
    also yields a neighbour first, so a copy that took more than its one file would show."""

    disk: dict[str, bytes] = {}

    def exec_wait(self, c, cmd, user="", workdir="/home/agent"):
        if cmd[:3] == ["sh", "-c", ONE_FILE]:
            self.log.append(("exec_wait", cmd))
            return (0, b"") if cmd[4] in self.disk else (1, b"")
        return super().exec_wait(c, cmd, user, workdir)

    def iter_tar(self, c, parent, names, user=""):
        if parent.startswith(("/home/agent/team", "/home/agent/output")):
            self.log.append(("iter_tar", parent, tuple(names)))
            yield "neighbour.txt", 3, io.BytesIO(b"nnn")
            for name in names:
                data = self.disk.get(f"{parent}/{name}")
                if data is not None:
                    yield name, len(data), io.BytesIO(data)
            return
        yield from super().iter_tar(c, parent, names, user)


def _one_sup(lead=True, disk=None, output_limit_bytes=10**12):
    sup, runner, harness, uploads, sent, log = _make(outputs=[("a.txt", b"1")], output_limit_bytes=output_limit_bytes)
    sup.msg = sup.msg.model_copy(update={"team_id": "t1", "team_lead": lead})
    one = OneFileRunner(log, outputs=[("a.txt", b"1")])
    one.team_files = [("plan.md", b"PLAN"), ("final/PREVIEW_first_cut_with_sound.mp4", b"MOVIE")]
    one.disk = disk if disk is not None else {VIDEO: b"MOVIE", "/home/agent/output/r.txt": b"report"}
    sup.runner = one
    return sup, one, uploads, sent


def _file_events(sent):
    return [m.payload for m in sent if isinstance(m, RunEventMsg) and m.kind == "file_saved"]


async def test_save_file_copies_exactly_that_one_file():
    sup, runner, uploads, sent = _one_sup()
    await sup.start()
    await sup.save_file(VIDEO)
    assert uploads.files == {("live_copy", "team/final/PREVIEW_first_cut_with_sound.mp4"): b"MOVIE"}
    assert ("iter_tar", "/home/agent/team/final", ("PREVIEW_first_cut_with_sound.mp4",)) in runner.log
    assert _file_events(sent) == [{"path": "team/final/PREVIEW_first_cut_with_sound.mp4", "bytes": 5}]
    assert _saved_events(sent) == [] and not sup.saving_files  # not a Save files now
    await sup.save_file("/home/agent/output/r.txt")
    assert uploads.files[("live_copy", "r.txt")] == b"report"
    assert not sup.finished
    await sup.stop("user")


def test_live_copy_names_match_save_files_now():
    sup, *_ = _one_sup(lead=True)
    assert sup.live_copy_name(VIDEO) == "team/final/PREVIEW_first_cut_with_sound.mp4"
    assert sup.live_copy_name("/home/agent/output/a/b.txt") == "a/b.txt"
    for bad in ("/home/agent/team/.scrutifai-transfer/ab/x", "/home/agent/files/from-W1/x", "/home/agent/output/../x",
                "/etc/passwd", "/home/agent/output/", "/home/agent/output//x", "relative/x"):
        assert sup.live_copy_name(bad) is None, bad
    worker, *_ = _one_sup(lead=False)
    assert worker.live_copy_name(VIDEO) is None  # a worker's stop does not keep the shared folder either
    assert worker.live_copy_name("/home/agent/output/x") == "x"


async def test_save_now_has_no_cap_when_none_is_set(monkeypatch):
    monkeypatch.setattr(settings, "max_output_bytes", 0)
    sup, runner, harness, uploads, sent, log = _make(outputs=[("a.txt", b"1"), ("big.bin", b"x" * 50)], output_limit_bytes=None)
    await sup.start()
    await sup.save_files()
    assert set(uploads.files) == {("live_copy", "a.txt"), ("live_copy", "big.bin")}
    [ev] = _saved_events(sent)
    assert ev == {"files": 2, "bytes": 51, "skipped": 0, "stopped": False}


async def test_save_one_file_has_no_cap_when_none_is_set(monkeypatch):
    monkeypatch.setattr(settings, "max_output_bytes", 0)
    sup, runner, uploads, sent = _one_sup(output_limit_bytes=None)
    await sup.start()
    await sup.save_file(VIDEO)
    assert _file_events(sent) == [{"path": "team/final/PREVIEW_first_cut_with_sound.mp4", "bytes": 5}]
    monkeypatch.setattr(settings, "max_output_bytes", 3)  # a cap set on the host still holds
    await sup.save_file("/home/agent/output/r.txt")
    assert "error" in _file_events(sent)[-1]


async def test_save_file_errors_are_said_and_never_fail_the_run():
    sup, runner, uploads, sent = _one_sup(disk={VIDEO: b"MOVIE"}, output_limit_bytes=3)
    await sup.start()
    await sup.save_file("/home/agent/output/missing.bin")  # gone, a link or a folder: the check refuses it
    await sup.save_file(VIDEO)  # over the storage cap
    [gone, big] = _file_events(sent)
    assert gone == {"path": "missing.bin", "error": "the file is not there, or is not a plain file (a link or a folder)"}
    assert big == {"path": "team/final/PREVIEW_first_cut_with_sound.mp4", "error": "the file is bigger than the storage left for this computer's files"}
    assert uploads.files == {} and not sup.finished
    await sup.stop("user")


async def test_save_file_on_a_run_not_up_says_so():
    sup, runner, uploads, sent = _one_sup()
    await sup.save_file(VIDEO)
    assert _file_events(sent) == [{"path": "team/final/PREVIEW_first_cut_with_sound.mp4", "error": "the run is not up"}]


async def test_host_agent_runs_save_file_beside_a_whole_save_and_once_per_file():
    from host_agent.main import HostAgent, _Run

    sup, runner, uploads, sent = _one_sup()
    await sup.start()
    uploads.kind_delay["live_copy"] = 0.2
    agent = HostAgent("h", "tok", "ws://cp", 4, 0, runner=None)
    agent.runs[sup.run_id] = _Run(sup)
    assert (await agent.handle(SaveFiles(req_id="w", run_id=sup.run_id).model_dump_json())).ok
    await _until(lambda: sup.saving_files)
    one = SaveFile(req_id="f1", run_id=sup.run_id, path=VIDEO)
    assert (await agent.handle(one.model_dump_json())).ok  # a whole copy going does not refuse it
    await _until(lambda: sup.saving_file("team/final/PREVIEW_first_cut_with_sound.mp4"))
    assert (await agent.handle(one.model_copy(update={"req_id": "f2"}).model_dump_json())).ok  # the same file: no second copy
    await _until(lambda: _file_events(sent) and _saved_events(sent))
    await asyncio.sleep(0.3)
    assert len(_file_events(sent)) == 1 and len(_saved_events(sent)) == 1
    assert _saved_events(sent)[0]["files"] == 3  # the whole copy's own count, untouched by the one file
    bad = await agent.handle(SaveFile(req_id="f3", run_id=sup.run_id, path="/home/agent/files/from-W1/x").model_dump_json())
    assert not bad.ok and "not among" in bad.error
    await sup.stop("user")
