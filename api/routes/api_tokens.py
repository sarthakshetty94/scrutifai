"""/me/api-tokens: the personal tokens a person adds to their own Claude Code (core/apitokens.py).

Only a signed-in person (`account_user`) manages tokens. An API token is not a sign-in (`current_user` never takes
one), so a token cannot make, list or revoke tokens. The token itself is returned once, by the POST, with the
`claude mcp add` command that uses it.
"""

import uuid

import pydantic
from fastapi import APIRouter, Depends, HTTPException
from sqlalchemy.ext.asyncio import AsyncSession

from api.auth import account_user
from core import apitokens
from core.settings import settings
from db.models import ApiToken, User
from db.session import get_db

router = APIRouter()


class TokenIn(pydantic.BaseModel):
    name: str = pydantic.Field(default="", max_length=apitokens.NAME_MAX)


def _iso(dt):
    return dt.isoformat() if dt is not None else None


def mcp_url() -> str:
    return settings.web_url.rstrip("/") + "/mcp"


def setup_command(token: str) -> str:
    """The one command that adds ScrutifAI to the person's own Claude Code, for every project (user scope)."""
    return f'claude mcp add --transport http --scope user scrutifai {mcp_url()} --header "Authorization: Bearer {token}"'


def _row(t: ApiToken) -> dict:
    return {
        "id": str(t.id),
        "name": t.name,
        "last4": t.last4,
        "created_at": _iso(t.created_at),
        "last_used_at": _iso(t.last_used_at),
        "expires_at": _iso(t.expires_at),
    }


@router.post("/me/api-tokens", status_code=201)
async def make_token(body: TokenIn, user: User = Depends(account_user), db: AsyncSession = Depends(get_db)):
    try:
        row, token = await apitokens.create(db, user, body.name)
    except apitokens.TooManyTokens:
        raise HTTPException(409, f"you have {apitokens.MAX_LIVE} tokens: revoke one first") from None
    return {**_row(row), "token": token, "command": setup_command(token), "mcp_url": mcp_url()}


@router.get("/me/api-tokens")
async def list_tokens(user: User = Depends(account_user), db: AsyncSession = Depends(get_db)):
    return {"tokens": [_row(t) for t in await apitokens.list_for(db, user.id)], "mcp_url": mcp_url()}


@router.delete("/me/api-tokens/{token_id}")
async def revoke_token(token_id: str, user: User = Depends(account_user), db: AsyncSession = Depends(get_db)):
    try:
        tid = uuid.UUID(token_id)
    except ValueError:
        raise HTTPException(404, "token not found") from None
    if not await apitokens.revoke(db, user.id, tid):
        raise HTTPException(404, "token not found")
    return {"id": token_id, "revoked": True}
