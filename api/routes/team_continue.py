"""Team saving routes (api/team_continue.py). Open edition only: with an add-on loaded every route here is a 404.

- `POST /teams/{id}/start-again` (token, like `POST /teams/{id}/stop`): start a stopped team again on its kept files.
  200 {"id", "name", "watch_url", "members"}. A refusal is {"detail": {"code", "message", ...}}: 409 `running`,
  `saving`, `not_kept`, `files_missing` (with `labels`), `no_room` (with `needed` and `free`), `pc_full` (with
  `needed` and `pc`: the team is bigger than this PC runs at once), `disk_low` (with `free_gb` and `min_gb`: Docker's
  disk is nearly full); 503 `host_away`, `host_old`, `start_failed`. `not_kept` carries `kept_days` when the files
  were kept that long and then ended by themselves (SCRUTIFAI_KEEP_DAYS).
- `GET /teams/{id}/kept` (token): {"kept", "bytes", "can_start", "why", "message", "needed", "free", "pc",
  "days_left", "kept_until", "kept_days"}: what the stopped team's page shows next to Start again.
- `GET /kept-teams` (token): {"teams": {id: {"kept", "bytes", "can_start", "why", "days_left", "kept_days"}}} for the
  user's teams with no computer running (Your teams).
- `GET /teams/{id}/recordings`: the recordings kept from before each start again, with signed links to
  `GET /teams/{id}/recordings/{label}/{n}` (Range support for the page's player, `?download=1` saves it as a file).
- `DELETE /teams/{id}`: delete a stopped team with its kept files. The signed-in owner only, never a token: every
  agent of a team holds the owner's token.
"""

from fastapi import APIRouter, Depends, HTTPException, Request
from sqlalchemy.ext.asyncio import AsyncSession

from api import team_continue
from api import teams as team_api
from api.auth import account_user
from api.file_links import file_user
from api.routes.runs import get_hub
from api.routes.teams import signed_in_owner, token_or_account_user
from db.models import User
from db.session import get_db


def _open_only() -> None:
    if not team_api.open_edition():
        raise HTTPException(404, "Not Found")


router = APIRouter(dependencies=[Depends(_open_only)])


@router.post("/teams/{team_id}/start-again")
async def start_again(
    team_id: str, user: User = Depends(token_or_account_user), db: AsyncSession = Depends(get_db), hub=Depends(get_hub)
):
    team = await team_api.own_team(db, user, team_id)
    return await team_continue.start_again(db, hub, user.id, team)


@router.get("/teams/{team_id}/kept")
async def kept(
    team_id: str, user: User = Depends(token_or_account_user), db: AsyncSession = Depends(get_db), hub=Depends(get_hub)
):
    team = await team_api.own_team(db, user, team_id)
    return await team_continue.kept_of(db, hub, team)


@router.get("/kept-teams")
async def kept_teams(user: User = Depends(token_or_account_user), db: AsyncSession = Depends(get_db), hub=Depends(get_hub)):
    team_api._enabled()
    return await team_continue.kept_teams(db, hub, user.id)


@router.get("/teams/{team_id}/recordings")
async def recordings(team_id: str, user: User = Depends(account_user), db: AsyncSession = Depends(get_db)):
    team = await team_api.own_team(db, user, team_id)
    return await team_continue.recordings(db, team, user.id)


@router.get("/teams/{team_id}/recordings/{label}/{n}")
async def recording_file(
    request: Request, team_id: str, label: str, n: int, download: bool = False,
    user: User = Depends(file_user), db: AsyncSession = Depends(get_db),
):
    team = await team_api.own_team(db, user, team_id)
    return await team_continue.recording_file(request, db, team, label, n, download)


@router.delete("/teams/{team_id}")
async def delete_team(
    team_id: str, user: User = Depends(signed_in_owner), db: AsyncSession = Depends(get_db), hub=Depends(get_hub)
):
    team = await team_api.own_team(db, user, team_id)
    return await team_continue.delete_team(db, hub, team)
