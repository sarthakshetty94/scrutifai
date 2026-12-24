"""The user's own files and their quota (`ext.storage`: none in the open edition, the plan's in the hosted add-on).

Every upload writes its own new object under `users/{user_id}/blobs/`, and a file's row names the object that
holds its bytes (`object_key`), so publishing a file is a database change only. A row from before objects had
their own keys names `users/{user_id}/files/{path}` until that file is replaced.

Uploads are raw bodies with a `Content-Length`. The declared length is checked against the remaining quota
first; the body is then counted while it streams and the upload aborts once it passes the remaining quota, so
a lying `Content-Length` cannot overrun it. Storage `put` removes its partial object on any failure. The
remaining quota of an overwrite counts the old file's size as freed. After the object is written, the file and
folder check and the quota check run again under a per-user advisory lock (a concurrent upload may have taken
the path or the space). An upload that fails them drops only its own object, so the file it would have replaced
is untouched. One that passes upserts the row, commits, and then drops the object the row used to name.
"""

import logging
import mimetypes
import uuid

import pydantic
from fastapi import APIRouter, Depends, HTTPException, Request
from fastapi.responses import StreamingResponse
from sqlalchemy import func, or_, select
from sqlalchemy.dialects.postgresql import insert
from sqlalchemy.ext.asyncio import AsyncSession

from api.auth import current_user
from api.file_links import file_user, signed_url, upload_user
from api.routes.runs import _disposition
from core.extensions import ext
from core.storage import files_lock, get_storage, user_blob_key
from core.storage.base import rel_path_ok
from db.models import User, UserFile
from db.session import get_db

log = logging.getLogger("api.files")
router = APIRouter()



class _OverQuota(Exception):
    pass


class FileLinkIn(pydantic.BaseModel):
    path: str


def _iso(dt):
    return dt.isoformat() if dt is not None else None


def _check_path(path: str) -> None:
    if not rel_path_ok(path):
        raise HTTPException(422, "invalid file path")


async def _row(db: AsyncSession, user_id: uuid.UUID, path: str) -> UserFile | None:
    return (
        await db.execute(
            select(UserFile).where(UserFile.user_id == user_id, UserFile.path == path).execution_options(populate_existing=True)
        )
    ).scalar_one_or_none()


async def _lock_files(db: AsyncSession, user_id: uuid.UUID) -> None:
    await files_lock.lock_files(db, user_id)


async def path_clash(db: AsyncSession, path_col, scope, path: str) -> bool:
    """True if a row matching `scope` is a parent of `path` or sits under it: a file cannot also be a folder.
    `path_col` is the table's path column."""
    parents = ["/".join(path.split("/")[:i]) for i in range(1, path.count("/") + 1)]
    clash = await db.scalar(
        select(path_col).where(scope, or_(path_col.in_(parents), path_col.startswith(path + "/", autoescape=True))).limit(1)
    )
    return clash is not None


async def _path_clash(db: AsyncSession, user_id: uuid.UUID, path: str) -> bool:
    return await path_clash(db, UserFile.path, UserFile.user_id == user_id, path)


def declared_length(request: Request) -> int:
    """The upload's Content-Length: 411 when missing, 400 when not a whole number."""
    declared = request.headers.get("content-length")
    if declared is None:
        raise HTTPException(411, "Content-Length is required")
    if not (declared.isascii() and declared.isdigit()):
        raise HTTPException(400, "invalid Content-Length")
    return int(declared)


async def _drop_object(key: str) -> None:
    """Delete an object no row names. Best effort: a failure is logged and leaves an unused object, so it can
    never change the result of the request."""
    try:
        await get_storage().delete_prefix(key)
    except Exception:
        log.exception("could not delete object %s", key)


async def _counted(stream, limit: int | None):
    n = 0
    async for chunk in stream:
        n += len(chunk)
        if limit is not None and n > limit:
            raise _OverQuota()
        yield chunk


@router.get("/files")
async def list_files(user: User = Depends(current_user), db: AsyncSession = Depends(get_db)):
    rows = (
        await db.execute(
            select(UserFile).where(UserFile.user_id == user.id).order_by(UserFile.path).execution_options(populate_existing=True)
        )
    ).scalars().all()
    return {
        "files": [{"path": f.path, "size_bytes": f.size_bytes, "updated_at": _iso(f.updated_at)} for f in rows],
        "used": await files_lock.used_bytes(db, user.id),
        "quota": await ext.storage.quota_bytes(db, user.id),
    }


@router.put("/files/{path:path}")
async def put_file(path: str, request: Request, user: User = Depends(upload_user), db: AsyncSession = Depends(get_db)):
    """Sign-in, or an upload link (`m=put`) the Claude Code connector made (api/routes/mcp.py `upload_link`)."""
    return await store_user_file(db, user.id, path, request)


async def store_user_file(db: AsyncSession, user_id: uuid.UUID, path: str, request: Request) -> dict:
    """Write the request body as the user's file at `path`, within their remaining quota (see the module doc).
    Also used by the host's write-back of a run's files."""
    _check_path(path)
    declared = declared_length(request)
    if await _path_clash(db, user_id, path):
        await db.rollback()
        raise HTTPException(409, "a file and a folder cannot share a path")
    old = await _row(db, user_id, path)
    limit = await ext.storage.remaining(db, user_id, freed=old.size_bytes if old is not None else 0)
    await db.commit()  # no connection held while the body streams
    if limit is not None and declared > limit:
        raise HTTPException(413, {"message": "not enough storage", "remaining": limit})

    key = user_blob_key(str(user_id))
    try:
        written = await get_storage().put(key, _counted(request.stream(), limit))
    except _OverQuota:
        raise HTTPException(413, {"message": "not enough storage", "remaining": limit}) from None

    try:
        await _lock_files(db, user_id)
        if await _path_clash(db, user_id, path):
            raise HTTPException(409, "a file and a folder cannot share a path")
        old = await _row(db, user_id, path)
        previous = old.object_key if old is not None else None
        after = await ext.storage.remaining(db, user_id, freed=old.size_bytes if old is not None else 0)
        if after is not None and written > after:
            raise HTTPException(413, {"message": "not enough storage"})
        row = (
            await db.execute(
                insert(UserFile)
                .values(id=uuid.uuid4(), user_id=user_id, path=path, object_key=key, size_bytes=written)
                .on_conflict_do_update(
                    constraint="uq_user_files_user_path",
                    set_={"object_key": key, "size_bytes": written, "updated_at": func.now()},
                )
                .returning(UserFile.path, UserFile.size_bytes, UserFile.updated_at)
            )
        ).one()
        # Built here: once committed, the row may already be replaced or deleted by another request.
        stored = {"path": row.path, "size_bytes": row.size_bytes, "updated_at": _iso(row.updated_at)}
    except Exception:
        # Nothing was published, so no row names the new object. The rollback also releases the lock.
        await db.rollback()
        await _drop_object(key)
        raise
    # Outside the try: a commit that fails may still have applied, and then the new object is the file.
    await db.commit()
    if previous is not None:
        await _drop_object(previous)
    return stored


@router.post("/files/links")
async def file_link(body: FileLinkIn, user: User = Depends(current_user), db: AsyncSession = Depends(get_db)):
    _check_path(body.path)
    row = await _row(db, user.id, body.path)
    if row is None:
        raise HTTPException(404, "file not found")
    return {"url": signed_url(user.id, f"/files/{row.path}")}


@router.get("/files/{path:path}")
async def download_file(path: str, user: User = Depends(file_user), db: AsyncSession = Depends(get_db)):
    _check_path(path)
    row = await _row(db, user.id, path)
    await db.commit()  # no connection held while the body streams
    if row is None:
        raise HTTPException(404, "file not found")
    return await user_file_response(row.object_key, row.path)


async def user_file_response(key: str, path: str) -> StreamingResponse:
    """Stream the object at `key` as the file named `path`, or 404 when the object is missing."""
    chunks = get_storage().open(key)
    try:
        first = await anext(chunks)
    except StopAsyncIteration:
        first = b""
    except (FileNotFoundError, ValueError):
        raise HTTPException(404, "file not found") from None

    async def body():
        try:
            yield first
            async for chunk in chunks:
                yield chunk
        finally:
            await chunks.aclose()

    media_type = mimetypes.guess_type(path)[0] or "application/octet-stream"
    headers = {"Content-Disposition": _disposition("output", path), "X-Content-Type-Options": "nosniff"}
    return StreamingResponse(body(), media_type=media_type, headers=headers)


@router.delete("/files/{path:path}")
async def delete_file(path: str, user: User = Depends(current_user), db: AsyncSession = Depends(get_db)):
    _check_path(path)
    await _lock_files(db, user.id)
    row = await _row(db, user.id, path)
    if row is None:
        await db.rollback()
        raise HTTPException(404, "file not found")
    # Object first: if the delete fails the row stays and the user can retry.
    await get_storage().delete_prefix(row.object_key)
    await db.delete(row)
    await db.commit()
    return {"path": path, "deleted": True}
