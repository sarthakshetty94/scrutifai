"""Signed links for the two file download routes, for what cannot send a header (download links, the video player).

A link is `<path>?uid=<user id>&exp=<unix time>&sig=<signature>`, and the signature covers the user, the decoded
path and the expiry. A link only says who is asking: the routes still check that the user owns the file, so a
file deleted behind a good link is a 404. A request with `sig` in its query is judged by the link alone, so a bad
link is a 401 even alongside a valid login. An unset or empty secret never signs and never verifies.

An upload link (`signed_url(..., method="put")`, for `PUT /files/{path}`) adds `m=put`, and its signature also covers
the method, so an upload link cannot download and a download link cannot upload.
"""

import hashlib
import hmac
import time
import uuid
from urllib.parse import quote

from fastapi import Depends, HTTPException, Request
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from api.auth import admitted, current_user, optional_user
from core.settings import settings
from db.models import User
from db.session import get_db

FILE_LINK_TTL_SECONDS = 3600


UPLOAD = "put"


def _signature(secret: str, uid: str, path: str, exp: str, method: str = "") -> str:
    text = f"{uid}\n{path}\n{exp}" + (f"\n{method}" if method else "")
    return hmac.new(secret.encode(), text.encode(), hashlib.sha256).hexdigest()


def signed_url(user_id: uuid.UUID, path: str, ttl_s: int = FILE_LINK_TTL_SECONDS, method: str = "") -> str:
    """A relative URL to the decoded `path`, good for ttl_s seconds (an hour by default; job emails use longer).
    `method` UPLOAD makes an upload link. Raises 503 without a secret."""
    secret = settings.file_link_secret
    if not secret:
        raise HTTPException(503, "file links are not configured")
    uid = str(user_id)
    exp = str(int(time.time()) + ttl_s)
    tail = f"&m={method}" if method else ""
    return f"{quote(path, safe='/')}?uid={uid}&exp={exp}&sig={_signature(secret, uid, path, exp, method)}{tail}"


async def _link_user(request: Request, db: AsyncSession, method: str = "") -> User:
    """The user a signed link names. A bad, expired or unknown link is a 401. `method`: the link must be one made for
    it (UPLOAD), else a download link."""
    query = request.query_params
    secret, uid, exp = settings.file_link_secret, query.get("uid"), query.get("exp")
    if not secret or uid is None or exp is None or query.get("m", "") != method:
        raise HTTPException(401, "invalid file link")
    # request.scope["path"] is the decoded path, the same text signed_url signed. Bytes, because compare_digest
    # raises on a non-ASCII str.
    expected = _signature(secret, uid, request.scope["path"], exp, method)
    if not hmac.compare_digest(expected.encode(), query["sig"].encode()):
        raise HTTPException(401, "invalid file link")
    try:
        expires, user_id = int(exp), uuid.UUID(uid)
    except ValueError:
        raise HTTPException(401, "invalid file link") from None
    if time.time() >= expires:
        raise HTTPException(401, "file link expired")
    user = (await db.execute(select(User).where(User.id == user_id))).scalar_one_or_none()
    if user is None:
        raise HTTPException(401, "invalid file link")
    return admitted(user)  # an add-on may refuse the user (hosted admin_only: only an admin's link is taken)


async def file_user(request: Request, db: AsyncSession = Depends(get_db)) -> User:
    """The user a signed link names, or the signed-in user when the request carries no link."""
    if "sig" not in request.query_params:
        return await current_user(request, db)
    return await _link_user(request, db)


async def upload_user(request: Request, db: AsyncSession = Depends(get_db)) -> User:
    """The user an upload link names, or the signed-in user when the request carries no link."""
    if "sig" not in request.query_params:
        return await current_user(request, db)
    return await _link_user(request, db, UPLOAD)


async def optional_file_user(request: Request, db: AsyncSession = Depends(get_db)) -> User | None:
    """`file_user` for public files: a request with `sig` is judged by the link alone, any other is the signed-in
    user or None for a visitor."""
    if "sig" not in request.query_params:
        return await optional_user(request, db)
    return await _link_user(request, db)
