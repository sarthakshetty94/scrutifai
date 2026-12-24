"""Personal API tokens for the Claude Code connector (docs/claude-code-connector.md).

A token is `scr_` + 32 random bytes. Only its SHA-256 is stored, and the user sees it once.
Only the MCP endpoint (api/routes/mcp.py) takes it, never `current_user`, so a leaked token can drive the owner's Claude Code computers and nothing else: no billing, payouts or
account settings. A token ends at `expires_at` or when revoked, and a closed or a blocked account's token
finds nobody.
"""

import hashlib
import secrets
import uuid
from datetime import datetime, timedelta, timezone

from sqlalchemy import func, or_, select
from sqlalchemy.ext.asyncio import AsyncSession

from core.extensions import ext
from db.models import ApiToken, User

PREFIX = "scr_"
EXPIRY_DAYS = 90
MAX_LIVE = 10  # live (not revoked, not expired) tokens per user
NAME_MAX = 60


class TooManyTokens(Exception):
    pass


def _may_sign_in(user: User) -> bool:
    from api.auth import DEV_IDENTITY  # api.auth imports core, so the import waits until the call

    return (ext.identity or DEV_IDENTITY).may_sign_in(user)


def hash_token(token: str) -> str:
    return hashlib.sha256(token.encode()).hexdigest()


def new_token() -> tuple[str, str, str]:
    """(token, its hash, its last four characters)."""
    token = PREFIX + secrets.token_urlsafe(32)
    return token, hash_token(token), token[-4:]


def _live(now: datetime):
    return (ApiToken.revoked_at.is_(None), or_(ApiToken.expires_at.is_(None), ApiToken.expires_at > now))


async def list_for(db: AsyncSession, user_id: uuid.UUID) -> list[ApiToken]:
    """The user's live tokens, newest first."""
    now = datetime.now(timezone.utc)
    q = select(ApiToken).where(ApiToken.user_id == user_id, *_live(now)).order_by(ApiToken.created_at.desc(), ApiToken.id)
    return list((await db.execute(q.execution_options(populate_existing=True))).scalars())


async def create(db: AsyncSession, user: User, name: str) -> tuple[ApiToken, str]:
    """Make a token for `user` and commit. Returns the row and the token, which is never stored. TooManyTokens at
    MAX_LIVE live tokens."""
    now = datetime.now(timezone.utc)
    live = await db.scalar(select(func.count()).select_from(ApiToken).where(ApiToken.user_id == user.id, *_live(now)))
    if live >= MAX_LIVE:
        raise TooManyTokens()
    token, token_hash, last4 = new_token()
    row = ApiToken(
        id=uuid.uuid4(),
        user_id=user.id,
        name=(name or "").strip()[:NAME_MAX],
        token_hash=token_hash,
        last4=last4,
        created_at=now,
        expires_at=now + timedelta(days=EXPIRY_DAYS),
    )
    db.add(row)
    await db.commit()
    return row, token


async def revoke(db: AsyncSession, user_id: uuid.UUID, token_id: uuid.UUID) -> bool:
    """Revoke one of the user's tokens and commit. False when the user has no such live token."""
    row = await db.get(ApiToken, token_id, populate_existing=True)
    if row is None or row.user_id != user_id or row.revoked_at is not None:
        await db.rollback()
        return False
    row.revoked_at = datetime.now(timezone.utc)
    await db.commit()
    return True


async def user_for_token(db: AsyncSession, token: str) -> tuple[User, ApiToken] | None:
    """The user and row of a live token, after noting its use (committed). None for anything else."""
    if not token or not token.startswith(PREFIX):
        return None
    now = datetime.now(timezone.utc)
    row = (
        await db.execute(
            select(ApiToken).where(ApiToken.token_hash == hash_token(token), *_live(now)).execution_options(populate_existing=True)
        )
    ).scalar_one_or_none()
    if row is None:
        await db.rollback()
        return None
    user = await db.get(User, row.user_id, populate_existing=True)
    if user is None or not _may_sign_in(user):
        await db.rollback()
        return None
    row.last_used_at = now
    await db.commit()
    return user, row
