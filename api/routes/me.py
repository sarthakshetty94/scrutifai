"""The signed-in user's own profile: GET /me is the core fields plus what the add-on contributes (`ext.me_fields`)."""

from fastapi import APIRouter, Depends
from sqlalchemy.ext.asyncio import AsyncSession

from api.auth import current_user, is_admin
from core.extensions import ext
from db.models import User
from db.session import get_db

router = APIRouter()


def _iso(dt) -> str | None:
    return dt.isoformat() if dt is not None else None


def _me(user: User) -> dict:
    out = {
        "id": str(user.id),
        "email": user.email,
        "is_admin": is_admin(user),
        "joined": _iso(user.created_at),
    }
    for fields in ext.me_fields:
        out.update(fields(user))
    return out


@router.get("/me")
async def get_me(user: User = Depends(current_user), db: AsyncSession = Depends(get_db)):
    return _me(user)
