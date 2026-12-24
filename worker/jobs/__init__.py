"""Job handlers. Each module registers its kinds with `worker.jobs_registry.handler` on import."""

from worker.jobs import stale_jobs  # noqa: F401
