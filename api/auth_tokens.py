"""`token_user`: the user of a `scr_` bearer token, for every route that takes one (/mcp, /teams, /v1).

A token is an `api_tokens` row (core/apitokens.py): a personal token made on the Connect page, a CLI token from the
device flow, or an MCP client's OAuth access token (api/oauth.py). An OAuth access token also ends at its grant's
`access_expires_at`, an hour after it was issued, though its row lives on with the refresh token so the Connect page
keeps showing the connection.

An API token is never a web sign-in: `api.auth.current_user` does not take one.
"""

from datetime import datetime, timezone

from fastapi import Depends, HTTPException, Request
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from api import oauth
from api.auth import admitted
from core import apitokens
from db.models import ApiToken, OAuthGrant, User
from db.session import get_db


def bearer(request: Request) -> str:
    header = request.headers.get("authorization", "")
    return header[7:].strip() if header.lower().startswith("bearer ") else ""


async def user_for_bearer(db: AsyncSession, token: str) -> tuple[User, ApiToken] | None:
    """The user and row of a live token, or None."""
    found = await apitokens.user_for_token(db, token)
    if found is None:
        return None
    grant_ends = (await db.execute(select(OAuthGrant.access_expires_at).where(OAuthGrant.api_token_id == found[1].id))).scalar_one_or_none()
    if grant_ends is not None and grant_ends <= datetime.now(timezone.utc):
        await db.rollback()
        return None
    return found


def unauthorized(message: str, token_sent: bool) -> HTTPException:
    """A 401 that tells an MCP client where to sign in (RFC 9728 5.1). `error` only when a token was sent (RFC 6750 3.1)."""
    error = ', error="invalid_token"' if token_sent else ""
    challenge = f'Bearer realm="scrutifai", resource_metadata="{oauth.resource_metadata_url()}", scope="{oauth.SCOPE}"{error}'
    return HTTPException(401, message, headers={"WWW-Authenticate": challenge})


async def token_user_and_row(request: Request, db: AsyncSession = Depends(get_db)) -> tuple[User, ApiToken]:
    token = bearer(request)
    found = await user_for_bearer(db, token)
    if found is None:
        raise unauthorized("a valid ScrutifAI token is required: sign in, or add a token from the Connect page", bool(token))
    admitted(found[0])  # an add-on may refuse the user (hosted admin_only: a token of anyone but an admin is a 403)
    return found


async def token_user(found: tuple[User, ApiToken] = Depends(token_user_and_row)) -> User:
    """FastAPI dependency: the `User` of a valid `scr_` bearer token, or a 401 with the sign-in hint."""
    return found[0]
