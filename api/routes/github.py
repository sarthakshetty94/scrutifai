"""GitHub routes (api/github.py). Open edition only: with an add-on loaded every route here is a 404, as the team
saving routes are (api/routes/team_continue.py).

Every route is for the signed-in owner alone and never takes a `scr_` token (401): every agent of a team holds the
owner's token, and none of them may read, replace or remove the GitHub token or plug in other repositories.

- `PUT /account/github` {"token"}: save the owner's GitHub access token, once GitHub has said whose it is.
- `GET /account/github`: {"connected", "login", "saved_at", "problem"}. Never the token or a part of it.
- `DELETE /account/github`: forget the token.
- `PUT /teams/{id}/repos` {"repos": ["owner/name", ...]}: set a started team's repositories (the app's start form).
After a change of the token, and after repositories are set, the team's running computers are set up in the
background (api.github.set_up).

`PUT /account/github` reads its body by hand: FastAPI's own answer to a body it cannot use repeats what was sent, and
what was sent here is a token.
"""

import json
import typing

import pydantic
from fastapi import APIRouter, Depends, HTTPException, Request
from sqlalchemy.ext.asyncio import AsyncSession

from api import github
from api import teams as team_api
from api.hosts import _sessions
from api.routes.runs import get_hub
from api.routes.teams import signed_in_owner
from db.models import User
from db.session import get_db


def _open_only() -> None:
    if not github.available():
        raise HTTPException(404, "Not Found")


router = APIRouter(dependencies=[Depends(_open_only)])


class ReposIn(pydantic.BaseModel):
    repos: typing.Any  # checked by api.github.clean_repos, in plain words


@router.get("/account/github")
async def github_state(user: User = Depends(signed_in_owner), db: AsyncSession = Depends(get_db)):
    return await github.state(db, user)


@router.put("/account/github")
async def save_github_token(
    request: Request, user: User = Depends(signed_in_owner), db: AsyncSession = Depends(get_db), hub=Depends(get_hub)
):
    try:
        body = json.loads(await request.body())
    except ValueError:
        body = None
    if not isinstance(body, dict) or set(body) != {"token"}:
        raise HTTPException(422, github.BAD_BODY)
    uid = user.id
    out = await github.save_token(db, user, body["token"])
    await github.refresh(db, _sessions(request.app), hub, uid)
    return out


@router.delete("/account/github")
async def remove_github_token(
    request: Request, user: User = Depends(signed_in_owner), db: AsyncSession = Depends(get_db), hub=Depends(get_hub)
):
    uid = user.id
    out = await github.remove_token(db, user)
    await github.refresh(db, _sessions(request.app), hub, uid)
    return out


@router.put("/teams/{team_id}/repos")
async def set_team_repos(
    request: Request, team_id: str, body: ReposIn, user: User = Depends(signed_in_owner),
    db: AsyncSession = Depends(get_db), hub=Depends(get_hub),
):
    team = await team_api.own_team(db, user, team_id)
    return await github.plug(db, _sessions(request.app), hub, team, body.repos)
