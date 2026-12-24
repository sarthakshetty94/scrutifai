"""The screen recording belongs to another user, so the agent cannot alter or stop it. Run with `pytest -m docker`."""

import json
import subprocess
import time
import uuid

import pytest

import core.slots  # noqa: F401  (registers options)
from core.hostproto import StartRun
from core.registry import get
from host_agent.docker_runner import DockerRunner
from host_agent.supervisor import (
    FREEZE,
    REC_RESERVE,
    RECORDER_PAUSE,
    RECORDER_START,
    RECORDER_USER,
    REC_DIR,
    RunSupervisor,
    recorder_stop_cmd,
)

pytestmark = pytest.mark.docker


@pytest.fixture
def desk():
    r = DockerRunner(wsl_gpu=False)
    run_id = f"t1-{uuid.uuid4().hex[:8]}"
    c = r.create(run_id, get("hardware", "cpu"))
    yield r, c
    r.destroy(run_id)


def _start(r, c) -> str:
    code, out = r.exec_wait(c, RECORDER_START, user=RECORDER_USER, workdir=REC_DIR)
    assert code == 0, out
    time.sleep(2)
    code, out = r.exec_wait(c, ["cat", "/rec/screenrec.pid"], user=RECORDER_USER, workdir=REC_DIR)
    assert code == 0, out
    return out.decode().strip()


def _alive(r, c, pid: str) -> bool:
    return r.exec_wait(c, ["test", "-d", f"/proc/{pid}"])[0] == 0


def test_agent_cannot_touch_recording(desk):
    r, c = desk
    pid = _start(r, c)
    assert r.exec_wait(c, ["ls", "/rec"])[0] != 0
    assert r.exec_wait(c, ["rm", "/rec/part-001.mkv"])[0] != 0
    assert r.exec_wait(c, ["bash", "-c", f"kill -9 {pid}"])[0] != 0
    assert r.exec_wait(c, ["bash", "-c", "pkill -9 ffmpeg"])[0] != 0
    assert _alive(r, c, pid)
    assert r.exec_wait(c, ["test", "-e", "/rec/part-001.mkv"], user=RECORDER_USER)[0] == 0


def test_recording_survives_and_uploads(desk):
    r, c = desk
    _start(r, c)
    time.sleep(5)
    video = f"video-{uuid.uuid4().hex}.mp4"
    code, out = r.exec_wait(c, recorder_stop_cmd(video), user=RECORDER_USER, workdir=REC_DIR)
    assert code == 0, out
    got = [(size, f.read()) for _path, size, f in r.iter_tar(c, REC_DIR, [video], user=RECORDER_USER)]
    assert len(got) == 1
    size, data = got[0]
    assert size > 0 and len(data) == size
    probe = subprocess.run(
        ["docker", "exec", "-i", c.name, "ffprobe", "-v", "error", "-show_entries", "stream=codec_type",
         "-of", "json", "-"],
        input=data, capture_output=True, check=True,
    )
    assert "video" in [s["codec_type"] for s in json.loads(probe.stdout)["streams"]]


def test_freeze_ignores_recorder(desk):
    r, c = desk
    pid = _start(r, c)
    code, out = r.exec_wait(c, [*FREEZE, "baseline"])
    assert code == 0, out
    baseline = json.loads(out.splitlines()[-1])
    code, out = r.exec_wait(c, [*FREEZE, "final", ",".join(baseline), "20"])
    assert code == 0, out
    code, out = r.exec_wait(c, ["bash", "-c", f"awk '{{print $3}}' /proc/{pid}/stat"], user=RECORDER_USER)
    assert code == 0 and out.decode().strip() != "T", out


def _rec(r, c, cmd):
    code, out = r.exec_wait(c, cmd, user=RECORDER_USER, workdir=REC_DIR)
    assert code == 0, out


def test_password_pause_leaves_a_gap_and_parts_join(desk):
    """A pause ends the part and no ffmpeg runs until the restart. The paused time is not in the video, and an
    empty part (a pause right after a start) does not break the join."""
    r, c = desk
    _start(r, c)
    time.sleep(4)
    _rec(r, c, RECORDER_PAUSE)
    assert r.exec_wait(c, ["bash", "-c", "pgrep -u 1001 ffmpeg"])[0] != 0  # nothing records the password
    _rec(r, c, RECORDER_PAUSE)  # a second pause is a no-op
    time.sleep(6)
    _rec(r, c, RECORDER_START)
    time.sleep(3)
    _rec(r, c, RECORDER_PAUSE)
    _rec(r, c, RECORDER_START)
    _rec(r, c, RECORDER_PAUSE)  # at once: a part with no frame
    code, out = r.exec_wait(c, ["ls", "/rec"], user=RECORDER_USER)
    assert [n for n in out.decode().split() if n.startswith("part-")] == ["part-001.mkv", "part-002.mkv", "part-003.mkv"]
    video = f"video-{uuid.uuid4().hex}.mp4"
    _rec(r, c, recorder_stop_cmd(video))
    [(size, f)] = [(size, f.read()) for _path, size, f in r.iter_tar(c, REC_DIR, [video], user=RECORDER_USER)]
    probe = subprocess.run(
        ["docker", "exec", "-i", c.name, "ffprobe", "-v", "error", "-show_entries", "format=duration",
         "-of", "json", "-"],
        input=f, capture_output=True, check=True,
    )
    duration = float(json.loads(probe.stdout)["format"]["duration"])
    assert 5 < duration < 11, duration  # about 4 s + 3 s recorded. With the 6 s pause it would be 13 s or more


# -- recordings too large to join in /rec, on a computer whose /rec holds 96 MB ----------------------------------------

MB = 1024 * 1024
# Noise over the whole screen, as the agent: the recording then grows by about 1 MB a second.
MOVING = ["bash", "-c", 'exec ffplay -loglevel error -f lavfi -i "testsrc2=s=1280x800:r=10,noise=alls=60:allf=t+u" '
          "-noborder -left 0 -top 0 >/dev/null 2>&1"]


@pytest.fixture
def small_desk():
    r = DockerRunner(wsl_gpu=False, rec_size="96m")
    run_id = f"t1-{uuid.uuid4().hex[:8]}"
    c = r.create(run_id, get("hardware", "cpu"))
    r.exec_detached(c, MOVING)
    yield r, c
    r.destroy(run_id)


def _sh(r, c, script: str) -> str:
    """The output of a bash script run as the recorder's user."""
    code, out = r.exec_wait(c, ["bash", "-c", script], user=RECORDER_USER, workdir=REC_DIR)
    assert code == 0, out
    return out.decode().strip()


def _wait(cond, seconds: float, what: str) -> None:
    deadline = time.monotonic() + seconds
    while not cond():
        assert time.monotonic() < deadline, f"{what} not within {seconds} s"
        time.sleep(2)


def _part_bytes(r, c, part: str) -> int:
    return int(_sh(r, c, f"stat -c %s /rec/{part} 2>/dev/null || echo 0"))


def _part_frames(r, c, part: str) -> int:
    return int(_sh(r, c, "ffprobe -v error -count_packets -show_entries stream=nb_read_packets -of csv=p=0 "
                         f"/rec/{part} 2>/dev/null"))


def _frame_times(c, video: bytes) -> list[float]:
    """When each frame of the video is shown, in seconds. ffprobe reads it from a pipe, as it is not in the computer."""
    probe = subprocess.run(
        ["docker", "exec", "-i", c.name, "ffprobe", "-v", "error", "-show_entries", "packet=pts_time", "-of", "csv=p=0",
         "-"],
        input=video, capture_output=True, check=True,
    )
    return [float(line) for line in probe.stdout.decode().split()]


def _finish(r, c, spool) -> bytes:
    """The video that the end of a run uploads (RunSupervisor._finish_files), with nothing left behind on the host."""
    uploads: dict[tuple[str, str], bytes] = {}

    def uploader(run_id, kind, path, f, size):
        uploads[(kind, path)] = f.read()
        assert len(uploads[(kind, path)]) == size

    async def send(msg):
        pass

    msg = StartRun(req_id="q1", run_id="t1", config={}, task_text="t", gateway_url="http://x", gateway_token="t",
                   output_limit_bytes=None)
    sup = RunSupervisor("t1", msg, r, lambda cfg: None, send, uploader=uploader, spool_dir=spool)
    sup.container = c
    assert sup._finish_files() == []
    assert list(spool.iterdir()) == []
    return uploads[("video", "video.mp4")]


def test_small_recording_is_still_joined_in_rec_as_a_plain_mp4(desk, tmp_path):
    r, c = desk
    _start(r, c)
    time.sleep(5)
    video = _finish(r, c, tmp_path)
    assert b"moov" in video[:64 * 1024] and b"moof" not in video  # the index is in front, and it has no fragments
    assert len(_frame_times(c, video)) == _part_frames(r, c, "part-001.mkv") > 16
    assert _sh(r, c, "ls /rec/video-*.mp4 | wc -l") == "1"


def test_recording_over_half_of_rec_is_uploaded_whole(small_desk, tmp_path):
    """The joined copy has no room next to a recording of more than half of /rec. It is streamed out instead."""
    r, c = small_desk
    _start(r, c)
    _wait(lambda: _part_bytes(r, c, "part-001.mkv") > 56 * MB, 240, "56 MB of recording")
    video = _finish(r, c, tmp_path)
    frames = _part_frames(r, c, "part-001.mkv")
    assert len(video) > 56 * MB and frames > 200
    assert len(_frame_times(c, video)) == frames  # every frame of the recording
    assert b"moof" in video[:64 * 1024]  # a fragmented MP4, the kind that can be written to a pipe
    assert _sh(r, c, "ls /rec") == "part-001.mkv\nscreenrec.log"  # nothing was written next to the part
    assert r.exec_wait(c, ["ls", "/rec"])[0] != 0  # and the agent still cannot look


def test_full_rec_keeps_what_was_recorded(small_desk, tmp_path):
    """The recorder ends its part before /rec is full. What it recorded until then is uploaded, and a password pause
    after that neither fails nor starts a recorder."""
    r, c = small_desk
    _start(r, c)
    _wait(lambda: r.exec_wait(c, ["pgrep", "-u", "1001", "ffmpeg"])[0] != 0, 300, "the end of the part")
    size = _part_bytes(r, c, "part-001.mkv")
    free = int(_sh(r, c, "df -B1 --output=avail /rec | tail -1"))
    assert size > 70 * MB and 4 * MB < free < REC_RESERVE + MB, (size, free)
    _rec(r, c, RECORDER_PAUSE)
    _rec(r, c, RECORDER_START)
    time.sleep(2)
    assert r.exec_wait(c, ["pgrep", "-u", "1001", "ffmpeg"])[0] != 0
    assert _sh(r, c, "ls /rec") == "part-001.mkv\nscreenrec.log"  # no second part and no pid of one
    video = _finish(r, c, tmp_path)
    frames = _part_frames(r, c, "part-001.mkv")
    assert frames > 400 and len(_frame_times(c, video)) == frames


def test_big_recording_with_a_password_pause_skips_the_pause(small_desk, tmp_path):
    r, c = small_desk
    _start(r, c)
    _wait(lambda: _part_bytes(r, c, "part-001.mkv") > 30 * MB, 240, "30 MB in the first part")
    _rec(r, c, RECORDER_PAUSE)
    time.sleep(10)  # the password is typed
    _rec(r, c, RECORDER_START)
    _wait(lambda: _part_bytes(r, c, "part-002.mkv") > 26 * MB, 240, "26 MB in the second part")
    video = _finish(r, c, tmp_path)
    first, second = _part_frames(r, c, "part-001.mkv"), _part_frames(r, c, "part-002.mkv")
    times = _frame_times(c, video)
    assert b"moof" in video[:64 * 1024] and len(times) == first + second
    # 8 frames a second with no hole: the 10 s pause is not in the video
    assert max(b - a for a, b in zip(times, times[1:])) < 1.0
    assert abs(times[-1] - (first + second) / 8) < 2.0
