"""Run events: stored as RunEvent rows and published to an in-process per-run broker.

`record_event` is the one way to add an event, and `record_events` the way to add several in one commit: they
store the rows, commit, then publish. Every status change is recorded as kind `status` with payload
{"status": ..., "reason": ...}.
"""

import asyncio
import collections
import uuid
from collections.abc import AsyncIterator

from sqlalchemy.ext.asyncio import AsyncSession

from db.models import Run, RunEvent


def event_dict(ev: RunEvent) -> dict:
    """The shape every subscriber (and the events websocket) sees."""
    return {
        "id": ev.id,
        "run_id": str(ev.run_id),
        "ts": ev.ts.isoformat() if ev.ts is not None else None,
        "kind": ev.kind,
        "payload": ev.payload,
    }


class Subscription:
    """Receives every event published for one run after it was created. Close it when done."""

    def __init__(self, broker: "Broker", run_id: str):
        self._broker = broker
        self.run_id = run_id
        self._queue: asyncio.Queue[dict] = asyncio.Queue()

    def __aiter__(self) -> "Subscription":
        return self

    async def __anext__(self) -> dict:
        return await self._queue.get()

    def put(self, event: dict) -> None:
        self._queue.put_nowait(event)

    async def aclose(self) -> None:
        self._broker._remove(self)

    async def __aenter__(self) -> "Subscription":
        return self

    async def __aexit__(self, *exc) -> None:
        await self.aclose()


class Broker:
    def __init__(self):
        self._subs: dict[str, set[Subscription]] = collections.defaultdict(set)

    def publish(self, run_id: str | uuid.UUID, event: dict) -> None:
        for sub in list(self._subs.get(str(run_id), ())):
            sub.put(event)

    def subscribe(self, run_id: str | uuid.UUID) -> AsyncIterator[dict]:
        """Registers at once, so nothing published after this call is missed."""
        sub = Subscription(self, str(run_id))
        self._subs[sub.run_id].add(sub)
        return sub

    def _remove(self, sub: Subscription) -> None:
        subs = self._subs.get(sub.run_id)
        if subs is not None:
            subs.discard(sub)
            if not subs:
                del self._subs[sub.run_id]


broker = Broker()


async def record_event(db: AsyncSession, run: Run, kind: str, payload: dict) -> dict:
    """Store a RunEvent for `run`, commit (with any pending change to the run), then publish it."""
    ev = RunEvent(run_id=run.id, kind=kind, payload=payload)
    db.add(ev)
    await db.commit()
    await db.refresh(ev)
    event = event_dict(ev)
    broker.publish(run.id, event)
    return event


async def record_events(db: AsyncSession, run: Run, items: list[tuple[str, dict]]) -> None:
    """Store (kind, payload) events for `run` in one commit (with any pending change to the run), then publish
    each in order."""
    events = [RunEvent(run_id=run.id, kind=kind, payload=payload) for kind, payload in items]
    db.add_all(events)
    await db.commit()
    for ev in events:
        await db.refresh(ev)
    for ev in events:
        broker.publish(run.id, event_dict(ev))
