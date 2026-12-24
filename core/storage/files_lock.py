"""What the core needs of a user's files whatever the add-on: the lock that serializes changes to one user's files,
and the count of their stored bytes (files plus run outputs, videos are free)."""

import uuid

from sqlalchemy import func, select
from sqlalchemy.ext.asyncio import AsyncSession

from db.models import Run, RunFile, UserFile

FILES_LOCK = 0x5C12_0002  # advisory lock class: (FILES_LOCK, hashtext(user_id)) serializes a user's file changes


async def used_bytes(db: AsyncSession, user_id: uuid.UUID) -> int:
    files = await db.scalar(select(func.coalesce(func.sum(UserFile.size_bytes), 0)).where(UserFile.user_id == user_id))
    outputs = await db.scalar(
        select(func.coalesce(func.sum(RunFile.size_bytes), 0))
        .join(Run, Run.id == RunFile.run_id)
        .where(Run.user_id == user_id, RunFile.kind == "output")
    )
    return int(files) + int(outputs)


async def lock_files(db: AsyncSession, user_id: uuid.UUID) -> None:
    """Held until commit, so two changes to one user's files never pass the quota or the name check together."""
    await db.execute(select(func.pg_advisory_xact_lock(FILES_LOCK, func.hashtext(str(user_id)))))
