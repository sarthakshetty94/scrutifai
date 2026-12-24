"""CPU flag: tell the control plane when a CPU computer has sat at its CPU cap for 30 minutes with a still screen
and no activity. It only flags. It never stops a computer."""

from collections.abc import Callable

WINDOW_SECONDS = 1800.0  # how long the pattern must hold
AT_CAP = 0.9  # a sample at or above this share of the CPU limit is "at cap"
SAMPLE_SECONDS = 60.0  # how often the host samples


class CpuWatch:
    """One computer's watch. `observe` takes one sample and returns True exactly once, when the pattern is met."""

    def __init__(self, window_s: float = WINDOW_SECONDS, at_cap: float = AT_CAP):
        self.window_s = window_s
        self.at_cap = at_cap
        self._prev: tuple[float, float] | None = None  # (time, cpu seconds) of the last sample
        self._streak_start: float | None = None
        self._streak_screen: str | None = None
        self._flagged = False

    def observe(
        self, now: float, cpu_seconds: float, limit_cpus: float, last_activity: float, screen: Callable[[], str | None]
    ) -> bool:
        prev = self._prev
        self._prev = (now, cpu_seconds)
        if prev is None:
            return False
        prev_now, prev_cpu = prev
        elapsed = (now - prev_now) * limit_cpus
        if elapsed <= 0 or (cpu_seconds - prev_cpu) / elapsed < self.at_cap:
            self._streak_start = None
            return False
        h = screen()
        if h is None:
            self._streak_start = None
            return False
        if self._streak_start is None or h != self._streak_screen or last_activity > self._streak_start:
            self._streak_start = prev_now
            self._streak_screen = h
            return False
        if not self._flagged and now - self._streak_start >= self.window_s:
            self._flagged = True
            return True
        return False
