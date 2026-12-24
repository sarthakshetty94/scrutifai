from dataclasses import dataclass, replace

from core.registry import register


@dataclass(frozen=True)
class HardwareProfile:
    """Caps, not reservations."""

    name: str
    cpus: float
    memory: str
    gpu: bool
    pids: int = 4096


_UNITS = {"": 1, "b": 1, "k": 1024, "m": 1024**2, "g": 1024**3}


def memory_bytes(value: str) -> int:
    """Docker's memory form ("3g", "512m", "1024") in bytes. ValueError for anything else."""
    v = str(value).strip().lower()
    unit = v[-1] if v and v[-1] in _UNITS else ""
    number = v[: len(v) - len(unit)] if unit else v
    if not number.replace(".", "", 1).isdigit():
        raise ValueError(f"not a memory size: {value!r}")
    return int(float(number) * _UNITS[unit])


def with_caps(profile: HardwareProfile, cpus: float | None = None, memory: str | None = None,
              pids: int | None = None) -> HardwareProfile:
    """The profile with lower caps (a free computer's, core/abuse.py). A cap never raises the profile's own; a
    memory cap Docker could not read is ignored."""
    out = profile
    if cpus is not None and 0 < cpus < out.cpus:
        out = replace(out, cpus=cpus)
    if memory is not None:
        try:
            if memory_bytes(memory) < memory_bytes(out.memory):
                out = replace(out, memory=memory)
        except ValueError:
            pass
    if pids is not None and 0 < pids < out.pids:
        out = replace(out, pids=pids)
    return out


# A CPU desktop averaged 1.1 GB and grows with every model call (New Product/Session Technical Requirements.md,
# 2026-11-17). 3 GB leaves room for a long run with a heavy app and stops one runaway desktop taking the host.
register("hardware", "cpu")(HardwareProfile("cpu", 8, "3g", False))
register("hardware", "gpu")(HardwareProfile("gpu", 8, "8g", True))
