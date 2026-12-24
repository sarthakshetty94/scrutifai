"""Pick a host for a new run.

Every started LIVE run on a host uses one of its `total_slots` (RAM limits a host, so CPU and GPU runs share
the total). A GPU run also needs a free GPU slot: fewer than `gpu_slots` started GPU runs on that host.
Across all hosts, at most `settings.max_cpu_runs` CPU runs and `settings.max_gpu_runs` GPU runs are started at once
(0 for either: no cap besides the hosts' slots). A `queued` run has no host yet and uses no slot.
"""

import uuid

from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

import core.slots  # noqa: F401  (registers options)
from core import registry
from core.registry import UnknownOption
from core.sessions.lifecycle import LIVE, Status
from core.settings import settings
from core.slots.hardware.profiles import HardwareProfile
from db.models import Host, Run

STARTED = [s.value for s in LIVE if s != Status.queued]


def is_gpu(config: dict | None) -> bool:
    name = (config or {}).get("hardware", "cpu")
    try:
        return bool(registry.get("hardware", name).gpu)
    except UnknownOption:
        return False


async def pick_host(db: AsyncSession, hardware: HardwareProfile) -> Host | None:
    """The online host with the most free total slots that can take a run on `hardware`, or None when no host
    can or the CPU or GPU cap across all hosts is reached. A CPU run prefers hosts without GPU slots (so the GPU
    host's slots and hourly cost stay for GPU runs) and uses a GPU host only when no CPU-only host has a free slot."""
    started = (await db.execute(select(Run.host_id, Run.config).where(Run.status.in_(STARTED)))).all()
    gpu_total = sum(1 for _, config in started if is_gpu(config))
    if hardware.gpu:
        if settings.max_gpu_runs and gpu_total >= settings.max_gpu_runs:
            return None
    elif settings.max_cpu_runs and len(started) - gpu_total >= settings.max_cpu_runs:
        return None

    hosts = (await db.execute(select(Host).where(Host.online.is_(True)))).scalars().all()
    used: dict[uuid.UUID, int] = {}
    gpu_used: dict[uuid.UUID, int] = {}
    for host_id, config in started:
        used[host_id] = used.get(host_id, 0) + 1
        if is_gpu(config):
            gpu_used[host_id] = gpu_used.get(host_id, 0) + 1

    best: Host | None = None
    best_key = (False, 0)  # (CPU run on a host without GPU slots, free slots)
    for h in sorted(hosts, key=lambda h: h.name):
        free = h.total_slots - used.get(h.id, 0)
        if free <= 0:
            continue
        if hardware.gpu and gpu_used.get(h.id, 0) >= h.gpu_slots:
            continue
        key = (not hardware.gpu and h.gpu_slots == 0, free)
        if key > best_key:
            best, best_key = h, key
    return best


async def unavailable_hardware(db: AsyncSession) -> list[str]:
    """Hardware no online host can run right now. GPU desktops run only on a host with GPU slots (the owner's PC),
    which comes and goes, so `gpu` is listed while no such host is online. CPU runs simply wait for a host."""
    gpu_hosts = (
        await db.execute(select(Host.id).where(Host.online.is_(True), Host.gpu_slots > 0).limit(1))
    ).scalar_one_or_none()
    return [] if gpu_hosts is not None else [name for name in registry.options("hardware") if registry.get("hardware", name).gpu]
