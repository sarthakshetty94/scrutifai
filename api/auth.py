"""Who is signed in: the core asks `ext.identity or LOCAL_IDENTITY` (core/extensions.py).

The open edition has `LOCAL_IDENTITY`: the one local owner, signed in by the session cookie that
`GET /auth/local?code=` sets (api/local_auth.py, api/routes/local_signin.py). The cookie signs in HTTP requests
and websockets alike.

The dev sign-in is for the prototype only (scripts/proto.ps1), never for an install: while `settings.dev_auth`
(SCRUTIFAI_DEV_AUTH) is on, a user is named by an email:
- HTTP: header `X-Dev-User`, or query `?dev_user=` (download links and the video player cannot set
  headers). The header wins when both are present.
- Websockets: query `?dev_user=` only, because browsers cannot set headers on websockets.
The user row is created on first sight. With dev auth off and no cookie every request is unauthenticated (401).
An add-on sets `ext.identity` to bring its own sign-in and its own admins.
"""

import uuid

from fastapi import Depends, HTTPException, Request, WebSocket
from sqlalchemy import select
from sqlalchemy.dialects.postgresql import insert as pg_insert
from sqlalchemy.ext.asyncio import AsyncSession

from api import local_auth
from core.extensions import emit_account_created
from core.extensions import ext
from core.settings import settings
from db.models import User
from db.session import get_db

MAX_EMAIL = 254

CLOSED = "this account is closed"


def _clean(email: str | None) -> str | None:
    if not email:
        return None
    email = email.strip().lower()
    local, at, domain = email.partition("@")
    if not at or not local or not domain or len(email) > MAX_EMAIL or any(c.isspace() for c in email):
        return None
    return email


async def user_for_email(db: AsyncSession, email: str) -> User:
    """The dev user with this email, created if missing and counted as verified."""
    user = (await db.execute(select(User).where(User.email == email))).scalar_one_or_none()
    if user is None:
        new_id = uuid.uuid4()
        made = await db.execute(
            pg_insert(User).values(id=new_id, email=email, email_verified=True).on_conflict_do_nothing(index_elements=["email"])
        )
        if made.rowcount == 1:
            await emit_account_created(db, new_id)
        user = (await db.execute(select(User).where(User.email == email))).scalar_one()
        await db.commit()
    return user


class DevHeaderIdentity:
    """Sign in by `X-Dev-User` (or `?dev_user=`), only while `settings.dev_auth` is on. Nobody is an admin."""

    async def user_for_request(self, request: Request, db: AsyncSession) -> User | None:
        if not settings.dev_auth:
            return None
        email = _clean(request.headers.get("x-dev-user") or request.query_params.get("dev_user"))
        if email is None:
            return None
        user = await user_for_email(db, email)
        if not self.may_sign_in(user):
            raise HTTPException(403, CLOSED)
        return user

    async def user_for_websocket(self, websocket: WebSocket, db: AsyncSession) -> User | None:
        if not settings.dev_auth:
            return None
        email = _clean(websocket.query_params.get("dev_user"))
        if email is None:
            return None
        user = await user_for_email(db, email)
        return user if self.may_sign_in(user) else None

    def may_sign_in(self, user: User) -> bool:
        return user.closed_at is None

    def is_admin(self, user: User) -> bool:
        return False


DEV_IDENTITY = DevHeaderIdentity()


class LocalIdentity:
    """The open edition's sign-in: the local owner by session cookie, and the dev header while `settings.dev_auth`
    is on. The owner is the admin of the install. A request that changes something with the cookie, and every
    websocket, must come from this app's own pages (`local_auth.from_this_app`, the Origin rule)."""

    async def cookie_owner(self, cookies, db: AsyncSession) -> User | None:
        """The owner a valid session cookie names, whatever page sent it. None after sign-out of that session."""
        session = local_auth.session_of(cookies.get(local_auth.SESSION_COOKIE))
        if session is None or await local_auth.session_ended(db, session.id):
            return None
        user = await db.get(User, session.user_id)
        return user if user is not None and self.may_sign_in(user) else None

    def _dev_needs_own_page(self) -> bool:
        # The prototype with a local token as well (it also runs the host helper): the query form of the dev sign-in
        # must not be open to a page on another site. Without a token the prototype is as it was.
        return local_auth.local_token() is not None

    async def user_for_request(self, request: Request, db: AsyncSession) -> User | None:
        own_page = request.method in local_auth.SAFE_METHODS or local_auth.from_this_app(request.headers, request.url.scheme)
        user = await DEV_IDENTITY.user_for_request(request, db)
        if user is not None:
            if not own_page and self._dev_needs_own_page():
                raise HTTPException(403, local_auth.OTHER_SITE)
            return user
        user = await self.cookie_owner(request.cookies, db)
        if user is not None and not own_page:
            # Said plainly, not as "not signed in": the owner is signed in, and the address is what is wrong.
            raise HTTPException(403, local_auth.OTHER_SITE)
        return user

    async def user_for_websocket(self, websocket: WebSocket, db: AsyncSession) -> User | None:
        own_page = local_auth.from_this_app(websocket.headers, websocket.url.scheme)
        user = await DEV_IDENTITY.user_for_websocket(websocket, db)
        if user is not None:
            return user if own_page or not self._dev_needs_own_page() else None
        return await self.cookie_owner(websocket.cookies, db) if own_page else None

    def may_sign_in(self, user: User) -> bool:
        return user.closed_at is None

    def is_admin(self, user: User) -> bool:
        """The local owner, on an install. Nobody while the dev sign-in is on: a header could name the owner."""
        return local_auth.local_token() is not None and not settings.dev_auth and user.email == local_auth.LOCAL_OWNER_EMAIL


LOCAL_IDENTITY = LocalIdentity()


def identity():
    return ext.identity or LOCAL_IDENTITY


async def current_user(request: Request, db: AsyncSession = Depends(get_db)) -> User:
    user = await identity().user_for_request(request, db)
    if user is None:
        raise HTTPException(401, "not signed in")
    return user


async def account_user(user: User = Depends(current_user)) -> User:
    """`current_user`. The name stays: there are no guests, so every caller gets the user."""
    return user


async def optional_user(request: Request, db: AsyncSession = Depends(get_db)) -> User | None:
    """`current_user`, or None for a visitor. An expired token or a sign-in outage still gets the public pages."""
    try:
        return await current_user(request, db)
    except HTTPException:
        return None


async def websocket_user(websocket: WebSocket, db: AsyncSession) -> User | None:
    """The user of a browser websocket, or None. The caller closes the socket with 4401 on None."""
    return await identity().user_for_websocket(websocket, db)


def is_admin(user: User) -> bool:
    return identity().is_admin(user)


def admitted(user: User) -> User:
    """`user`, for a sign-in that does not pass through `current_user` (an API token, a signed file link). An
    add-on's identity may refuse the user with an HTTPException of its own (`Identity.admit`, optional). The open
    edition admits everyone."""
    admit = getattr(identity(), "admit", None)
    if admit is not None:
        admit(user)
    return user


def queue_owner_ids():
    """The users whose waiting computers the queue loop may start, as a subquery of user ids, or None for everyone
    (the open edition). An add-on's identity may narrow it (`Identity.queue_owner_ids`, optional)."""
    ids = getattr(identity(), "queue_owner_ids", None)
    return None if ids is None else ids()
