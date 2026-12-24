"""Host agent: dials out to the control plane, runs one supervisor per run, relays VNC tunnels.

Env: HOST_NAME, HOST_TOKEN, CONTROL_URL (ws:// or wss://), TOTAL_SLOTS, GPU_SLOTS, WSL_GPU (1 = pass
the WSL GPU into GPU runs), SNAPSHOT_DIR (the session snapshot spool, default /spool/snapshots), SCRUTIFAI_RUN_NOEXEC
(0 = a run may run programs saved in /tmp and /home/agent; on by default). It listens on no port.

Every command gets a `Reply` at once. `ok` means the command was accepted for a live run. What happens
next is reported through `RunStatus` and `RunEventMsg`. Commands for one run execute in order.
Messages sent while the control plane is unreachable wait in an outbox and go out after the next Hello.

RunExec (the Claude Code connector) is the one exception: it runs in a task of its own, off this command loop and off
the run's command queue, and its `Reply` (with the result in `data`) goes out through the outbox when it is done.
SaveFiles (Save now) also runs in a task of its own, off the queue, but replies at once; its `files_saved` event says
when the copy is done. SaveFile (one file of Save now) does the same for one file, with a `file_saved` event.
"""

import asyncio
import collections
import contextlib
import logging
import os
import re
import time
from pathlib import Path

import pydantic
from pydantic import BaseModel
from websockets.asyncio.client import connect

import core.slots  # noqa: F401  (registers options)
from core.hostproto import (
    AddFiles,
    HandBack,
    Hello,
    HoldRun,
    OpenTunnel,
    PasswordPause,
    Reply,
    ReleaseRun,
    RunEventMsg,
    RetryModel,
    RunExec,
    RunStatus,
    SaveFile,
    SaveFiles,
    SendMessage,
    StartRun,
    StopRun,
    TakeControl,
    parse,
)
from core.registry import get
from host_agent.cpu_watch import SAMPLE_SECONDS, WINDOW_SECONDS, CpuWatch
from host_agent.docker_runner import DockerRunner, container_name, run_noexec
from host_agent.snapshots import SnapshotUploader
from host_agent.supervisor import (
    HttpDownloader,
    HttpSnapshotDownloader,
    ExecRefused,
    HttpUploader,
    RunSupervisor,
    safe_output_path,
)

log = logging.getLogger("host_agent")

VNC_PORT = 5900
BACKOFF_MIN, BACKOFF_MAX = 1.0, 10.0  # reconnect within 10 s of the network coming back (ws-l)
TUNNEL_CHUNK = 64 * 1024
TEAM_STOP_WAIT = 300.0  # s a stopping Lead waits for its workers before it saves the team folder anyway
RUN_ID = re.compile(r"^[A-Za-z0-9][A-Za-z0-9_.-]{0,62}$")


def harness_factory(cfg):
    return get("harness", cfg.harness)(cfg)


class Outbox:
    """Messages to the control plane. A message that fails to send goes back to the front."""

    def __init__(self):
        self._items: collections.deque[BaseModel] = collections.deque()
        self._ready = asyncio.Event()

    def put(self, msg: BaseModel) -> None:
        self._items.append(msg)
        self._ready.set()

    def put_front(self, msg: BaseModel) -> None:
        self._items.appendleft(msg)
        self._ready.set()

    async def get(self) -> BaseModel:
        while not self._items:
            self._ready.clear()
            await self._ready.wait()
        return self._items.popleft()


class _Run:
    def __init__(self, sup: RunSupervisor):
        self.sup = sup
        self.queue: asyncio.Queue = asyncio.Queue()
        self.busy = False  # a command is running: a finishing stop still has to destroy and send its status
        self.worker = asyncio.create_task(self._work())

    async def _work(self) -> None:
        while True:
            fn = await self.queue.get()
            self.busy = True
            try:
                await fn()
            except Exception:  # supervisors handle their own errors; this is a last resort
                log.exception("run %s: command crashed", self.sup.run_id)
            finally:
                self.busy = False

    def idle_and_finished(self) -> bool:
        return self.sup.finished and self.sup.reported and self.queue.empty() and not self.busy


class HostAgent:
    def __init__(
        self,
        host: str,
        token: str,
        control_url: str,
        total_slots: int,
        gpu_slots: int,
        runner,
        harness_factory=harness_factory,
        uploader=None,
        downloader=None,
        snapshots: SnapshotUploader | None = None,
        snapshot_downloader=None,
    ):
        self.host = host
        self.token = token
        self.control_url = control_url.rstrip("/")
        self.total_slots = total_slots
        self.gpu_slots = gpu_slots
        self.runner = runner
        self.harness_factory = harness_factory
        self.uploader = uploader or HttpUploader(self.control_url, token)
        self.downloader = downloader or HttpDownloader(self.control_url, token)
        self.snapshots = snapshots  # None: runs take no snapshot
        self.snapshot_downloader = snapshot_downloader or HttpSnapshotDownloader(self.control_url, token)
        self.runs: dict[str, _Run] = {}
        self.outbox = Outbox()
        self._unsent_final: set[str] = set()  # runs whose final RunStatus is in the outbox, not yet sent
        self._tasks: set[asyncio.Task] = set()
        self._cpu_watches: dict[str, CpuWatch] = {}

    # -- connection --------------------------------------------------------------------------------

    async def run_forever(self) -> None:
        if self.snapshots is not None:
            task = asyncio.create_task(self.snapshots.run_forever())
            self._tasks.add(task)
            task.add_done_callback(self._tasks.discard)
        task = asyncio.create_task(self._cpu_watch_loop())
        self._tasks.add(task)
        task.add_done_callback(self._tasks.discard)
        try:
            await asyncio.to_thread(self.runner.remove_orphans, set())
        except Exception:  # noqa: BLE001  (a Docker hiccup must not keep the agent offline)
            log.exception("startup clean-up failed")
        delay = BACKOFF_MIN
        while True:
            try:
                async with connect(f"{self.control_url}/hosts/connect", proxy=None, max_size=None) as ws:
                    delay = BACKOFF_MIN
                    log.info("connected to %s", self.control_url)
                    await self.session(ws)
            except Exception as e:  # noqa: BLE001  (any failure: reconnect)
                log.warning("control plane connection: %s: %s", type(e).__name__, e)
            log.info("reconnecting in %.0f s", delay)
            await asyncio.sleep(delay)
            delay = min(delay * 2, BACKOFF_MAX)

    async def _cpu_watch_loop(self) -> None:
        """Sample every SAMPLE_SECONDS for the CPU flag. An error is logged and the loop goes on."""
        while True:
            await asyncio.sleep(SAMPLE_SECONDS)
            try:
                await self.cpu_watch_once(time.monotonic())
            except asyncio.CancelledError:
                raise
            except Exception:  # noqa: BLE001  (the flag must never disturb the agent)
                log.exception("cpu watch failed")

    async def cpu_watch_once(self, now: float) -> None:
        """One sample for every CPU run that is up (see cpu_watch). Sends one `cpu_flag` event per run, when its
        computer has sat at its CPU cap for 30 minutes with a still screen and no activity.

        The event is sent only when SCRUTIFAI_CPU_FLAG_EVENTS=1: an API older than the cpu_flag handling stores
        an unknown kind as a run event, which its owner sees. The log line is written either way."""
        live = set()
        for run_id, run in list(self.runs.items()):
            sup = run.sup
            if sup.container is None or sup.finished or sup.gpu:
                continue
            live.add(run_id)
            try:
                sample = await asyncio.to_thread(self.runner.cpu_sample, sup.container)
                if sample is None:
                    continue
                cpu_seconds, limit = sample
                watch = self._cpu_watches.setdefault(run_id, CpuWatch())

                def screen(container=sup.container) -> str | None:
                    return self.runner.screen_hash(container)

                # observe is sync and calls `screen` only at cap, so run it in a thread, away from the loop
                flagged = await asyncio.to_thread(watch.observe, now, cpu_seconds, limit, sup.last_activity, screen)
            except Exception:  # noqa: BLE001  (one run's failed sample must not stop the others)
                log.exception("cpu watch: run %s", run_id)
                continue
            if flagged:
                minutes = int(WINDOW_SECONDS // 60)
                log.warning("run %s: at its CPU cap (%s CPUs) for %d minutes with a still screen and no activity",
                            run_id, limit, minutes)
                if os.environ.get("SCRUTIFAI_CPU_FLAG_EVENTS") == "1":
                    await self.send(RunEventMsg(run_id=run_id, kind="cpu_flag",
                                                payload={"minutes": minutes, "cpus": limit}))
        for run_id in set(self._cpu_watches) - live:
            del self._cpu_watches[run_id]

    async def session(self, ws) -> None:
        """One connection: Hello, then send the outbox and handle commands until the socket closes."""
        await ws.send(self.hello().model_dump_json())
        sender = asyncio.create_task(self._send_outbox(ws))
        try:
            async for raw in ws:
                reply = await self.handle(raw)
                if reply is not None:  # None: a RunExec, which replies through the outbox
                    await ws.send(reply.model_dump_json())
        finally:
            sender.cancel()
            with contextlib.suppress(asyncio.CancelledError):
                await sender

    async def _send_outbox(self, ws) -> None:
        while True:
            msg = await self.outbox.get()
            try:
                await ws.send(msg.model_dump_json())
            except BaseException:
                self.outbox.put_front(msg)
                raise
            if _is_final(msg):
                self._unsent_final.discard(msg.run_id)

    def hello(self) -> Hello:
        """A run is active from StartRun until its final RunStatus has gone out on a socket. A run whose
        `done` still waits in the outbox is listed, so the control plane does not fail it as missing."""
        self._prune()
        active = [run_id for run_id, r in self.runs.items() if not r.sup.reported]
        active += sorted(self._unsent_final - set(active))
        return Hello(
            host=self.host, token=self.token, total_slots=self.total_slots, gpu_slots=self.gpu_slots, active_runs=active
        )

    async def send(self, msg: BaseModel) -> None:
        if _is_final(msg):
            self._unsent_final.add(msg.run_id)
        self.outbox.put(msg)

    # -- commands ----------------------------------------------------------------------------------

    def _prune(self) -> None:
        for run_id in [k for k, r in self.runs.items() if r.idle_and_finished()]:
            self.runs.pop(run_id).worker.cancel()

    async def handle(self, raw: str | bytes) -> Reply | None:
        try:
            msg = parse(raw)
        except pydantic.ValidationError as e:
            req_id = _req_id(raw)
            log.warning("bad message: %s", e)
            return Reply(req_id=req_id, ok=False, error="bad message")
        req_id = getattr(msg, "req_id", None)
        if req_id is None:
            return Reply(req_id="", ok=False, error=f"unexpected message {msg.type}")
        if isinstance(msg, RunExec):
            task = asyncio.create_task(self._run_exec(msg))
            self._tasks.add(task)
            task.add_done_callback(self._tasks.discard)
            return None
        try:
            error = await self._dispatch(msg)
        except Exception as e:  # noqa: BLE001
            log.exception("handling %s", msg.type)
            error = f"{type(e).__name__}: {e}"
        return Reply(req_id=req_id, ok=error is None, error=error)

    def _team_workers(self, sup) -> list:
        """The live workers of the team `sup` leads on this host. Nothing for a worker or a run outside a team."""
        team = getattr(sup.msg, "team_id", None)
        if not (team and getattr(sup.msg, "team_lead", False)):
            return []
        return [
            r.sup for r in self.runs.values()
            if r.sup is not sup and getattr(r.sup.msg, "team_id", None) == team and not r.sup.finished
        ]

    async def _stop_after(self, sup, workers: list, reason: str) -> None:
        """Stop `sup` once `workers` have finished (their last writes to the shared folder are in), or after
        TEAM_STOP_WAIT s."""
        deadline = time.monotonic() + TEAM_STOP_WAIT
        while workers and not all(w.finished for w in workers) and time.monotonic() < deadline:
            await asyncio.sleep(0.1)
        await sup.stop(reason)

    async def _dispatch(self, msg) -> str | None:
        self._prune()
        if isinstance(msg, StartRun):
            if not RUN_ID.match(msg.run_id):
                return "bad run id"
            if msg.run_id in self.runs:
                return "run already exists"
            snapshots = self.snapshots
            sup = RunSupervisor(
                msg.run_id,
                msg,
                self.runner,
                self.harness_factory,
                self.send,
                uploader=self.uploader,
                downloader=self.downloader,
                spool_dir=snapshots.spool_dir if snapshots else None,
                snapshot_sink=snapshots.accept if snapshots else None,
                snapshot_downloader=self.snapshot_downloader,
            )
            run = self.runs[msg.run_id] = _Run(sup)
            run.queue.put_nowait(sup.start)
            return None
        run = self.runs.get(msg.run_id)
        if run is None or run.sup.finished:
            return "unknown run"
        sup = run.sup
        if isinstance(msg, SendMessage):
            run.queue.put_nowait(lambda: sup.send_message(msg.text))
        elif isinstance(msg, AddFiles):
            if any(safe_output_path(p) is None for p in msg.files):
                return "bad file path"
            run.queue.put_nowait(lambda: sup.add_files(msg.files))
        elif isinstance(msg, TakeControl):
            sup.note_takeover()
            run.queue.put_nowait(lambda: sup.take_control(private=msg.private))
        elif isinstance(msg, PasswordPause):
            run.queue.put_nowait(sup.password_pause)
        elif isinstance(msg, HandBack):
            run.queue.put_nowait(lambda: sup.hand_back(msg.note))
        elif isinstance(msg, HoldRun):
            sup.note_hold()
            run.queue.put_nowait(sup.hold)
        elif isinstance(msg, ReleaseRun):
            run.queue.put_nowait(lambda: sup.release(msg.text))
        elif isinstance(msg, StopRun):
            sup.note_stop()
            workers = self._team_workers(sup)
            for w in workers:  # the Lead saves the team folder, so its workers stop first, whatever stopped the Lead
                w.note_stop()
                self.runs[w.run_id].queue.put_nowait(lambda w=w: w.stop(msg.reason))
            run.queue.put_nowait(lambda: self._stop_after(sup, workers, msg.reason))
        elif isinstance(msg, RetryModel):
            sup.retry_model()
        elif isinstance(msg, SaveFiles):
            # Off the queue, like RunExec: a long copy must not hold up messages, takeovers or the stop.
            if sup.saving_files:
                return "already saving this computer's files"
            task = asyncio.create_task(sup.save_files())
            self._tasks.add(task)
            task.add_done_callback(self._tasks.discard)
        elif isinstance(msg, SaveFile):
            # Off the queue too, and apart from SaveFiles: one file, beside any whole copy. A second ask for a file
            # already being copied is answered by that copy's `file_saved`.
            name = sup.live_copy_name(msg.path)
            if name is None:
                return "this file is not among the computer's saved files"
            if not sup.saving_file(name):
                task = asyncio.create_task(sup.save_file(msg.path))
                self._tasks.add(task)
                task.add_done_callback(self._tasks.discard)
        elif isinstance(msg, OpenTunnel):
            return await self._open_tunnel(msg)
        else:
            return f"unexpected message {msg.type}"
        return None

    async def _run_exec(self, msg: RunExec) -> None:
        """Run one RunExec and put its Reply in the outbox. Never raises (except cancellation)."""
        run = self.runs.get(msg.run_id)
        try:
            if run is None or run.sup.finished:
                raise ExecRefused("unknown run")
            data = await run.sup.run_exec(
                msg.kind, command=msg.command, tool=msg.tool, arguments=msg.arguments, timeout_s=msg.timeout_s
            )
            reply = Reply(req_id=msg.req_id, ok=True, data=data)
        except ExecRefused as e:
            reply = Reply(req_id=msg.req_id, ok=False, error=str(e))
        except Exception as e:  # noqa: BLE001
            log.warning("run %s: exec failed: %s: %s", msg.run_id, type(e).__name__, e)
            reply = Reply(req_id=msg.req_id, ok=False, error=f"{type(e).__name__}: {e}")
        self.outbox.put(reply)

    # -- VNC tunnel --------------------------------------------------------------------------------

    async def _open_tunnel(self, msg: OpenTunnel) -> str | None:
        try:
            reader, writer = await asyncio.wait_for(
                asyncio.open_connection(container_name(msg.run_id), VNC_PORT), timeout=5
            )
        except (OSError, TimeoutError) as e:
            return f"vnc unreachable: {type(e).__name__}"
        task = asyncio.create_task(self._pipe(msg, reader, writer))
        self._tasks.add(task)
        task.add_done_callback(self._tasks.discard)
        return None

    async def _pipe(self, msg: OpenTunnel, reader: asyncio.StreamReader, writer: asyncio.StreamWriter) -> None:
        url = f"{self.control_url}/hosts/tunnel/{msg.tunnel_id}"
        try:
            async with connect(url, additional_headers={"X-Host-Token": self.token}, proxy=None, max_size=None) as ws:

                async def up():
                    while data := await reader.read(TUNNEL_CHUNK):
                        await ws.send(data)

                async def down():
                    async for m in ws:
                        writer.write(m if isinstance(m, bytes) else m.encode())
                        await writer.drain()

                tasks = [asyncio.create_task(up()), asyncio.create_task(down())]
                _done, pending = await asyncio.wait(tasks, return_when=asyncio.FIRST_COMPLETED)
                for t in pending:
                    t.cancel()
                for t in tasks:
                    with contextlib.suppress(asyncio.CancelledError, Exception):
                        await t
        except Exception as e:  # noqa: BLE001
            log.warning("tunnel %s for run %s: %s: %s", msg.tunnel_id, msg.run_id, type(e).__name__, e)
        finally:
            writer.close()
            with contextlib.suppress(Exception):
                await writer.wait_closed()


def _is_final(msg: BaseModel) -> bool:
    return isinstance(msg, RunStatus) and msg.status in ("done", "failed")


def _req_id(raw) -> str:
    import json

    try:
        value = json.loads(raw).get("req_id")
        return value if isinstance(value, str) else ""
    except Exception:  # noqa: BLE001
        return ""


# Memory a desktop session needs, and what the host itself keeps (API, worker, database, egress proxy, Docker).
# Measured 2026-11-16: about 1.1 GB a desktop, 5 desktops ran an 8 GB host out of memory
# (New Product/Session Technical Requirements.md).
SESSION_MEMORY = int(1.5 * 2**30)
HOST_OVERHEAD = int(1.5 * 2**30)


def memory_slots(host_memory: int) -> int:
    """Desktops that fit in `host_memory` bytes: (memory - overhead) / per-session memory, at least 1."""
    return max(1, (host_memory - HOST_OVERHEAD) // SESSION_MEMORY)


def capped_slots(total: int, gpu: int, host_memory: int | None) -> tuple[int, int]:
    """TOTAL_SLOTS and GPU_SLOTS, lowered to what the host's memory holds. Unknown memory keeps them."""
    if host_memory is None:
        return total, gpu
    cap = memory_slots(host_memory)
    if total > cap:
        log.warning("TOTAL_SLOTS %d is more than %.1f GB of memory holds; using %d", total, host_memory / 2**30, cap)
        total = cap
    return total, min(gpu, total)


def main() -> None:
    logging.basicConfig(level=logging.INFO, format="%(asctime)s %(levelname)s %(name)s: %(message)s")
    env = os.environ
    control_url = env["CONTROL_URL"]
    runner = DockerRunner(wsl_gpu=env.get("WSL_GPU") == "1", noexec=run_noexec(env))
    runner.check_runtime()
    total, gpu = capped_slots(int(env.get("TOTAL_SLOTS", "1")), int(env.get("GPU_SLOTS", "0")), runner.host_memory())
    snapshots = SnapshotUploader(control_url, env["HOST_TOKEN"], Path(env.get("SNAPSHOT_DIR", "/spool/snapshots")))
    agent = HostAgent(
        host=env["HOST_NAME"],
        token=env["HOST_TOKEN"],
        control_url=control_url,
        total_slots=total,
        gpu_slots=gpu,
        runner=runner,
        snapshots=snapshots,
    )
    asyncio.run(agent.run_forever())


if __name__ == "__main__":
    main()
