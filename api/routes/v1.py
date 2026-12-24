"""The public REST API, `/v1`: ScrutifAI computers and agent teams for scripts, SDKs (sdk/python, sdk/typescript) and any
HTTP client. Docs in docs/api.md and at `/docs`.

Auth: `Authorization: Bearer scr_...`, the same tokens as `/mcp` (personal, CLI or OAuth), checked by
`api.auth_tokens.token_user_and_row` and sharing mcp's per-token rate limit.

Every route is a thin wrapper. Computer routes call the MCP tool handlers (`mcp.HANDLERS[name]` and `mcp.t_desktop`),
looked up at call time, plus mcp's own `owned_run`, `_outputs` and `watch_url` helpers. A handler's `ToolError` becomes an
HTTP error: no such computer 404, a computer in the wrong state 409, too many live computers 429, the computer failing
502, anything else 400. Team routes call the team route functions in api/routes/teams.py with the token's user, so they
keep every rule those have. `GET /v1/teams` wraps `api.teams.list_teams` (the function behind `GET /teams`).

The owner's chat messages are not relayed into these results (the MCP endpoint does that for an agent): they stay for the
agent's read_messages.
"""

import base64
import binascii
import json
import re
import time
import uuid
from typing import Any, Literal

from fastapi import APIRouter, Depends, HTTPException, Query, Request, Security
from fastapi.responses import Response
from fastapi.security import HTTPAuthorizationCredentials, HTTPBearer
from pydantic import BaseModel, ConfigDict, Field
from sqlalchemy.ext.asyncio import AsyncSession

from api.auth_tokens import token_user_and_row
from api.routes import files as files_api
from api.routes import mcp
from api import teams as team_api
from api.routes import teams as teams_routes
from api.routes.runs import get_hub
from core import start_route
from core.sessions.lifecycle import LIVE, Status
from core.storage.base import rel_path_ok
from db.models import Run, User
from db.session import get_db

router = APIRouter(prefix="/v1")

COMPUTERS = "Computers"
TEAMS = "Teams"

_bearer = HTTPBearer(
    auto_error=False,
    scheme_name="ScrutifAI token",
    description="A personal token (scr_...) from the Connect page in the app.",
)


async def v1_user(
    request: Request,
    db: AsyncSession = Depends(get_db),
    _creds: HTTPAuthorizationCredentials | None = Security(_bearer),  # shown in the docs; token_user_and_row reads the header
) -> User:
    """The token's user, or 401. Shares the token's rate limit with /mcp (429 past it)."""
    user, token = await token_user_and_row(request, db)
    if not mcp._rate_ok(token.id, time.monotonic()):
        raise HTTPException(429, "too many calls: wait a minute")
    return user


# -- errors ----------------------------------------------------------------------------------------

_CAP = re.compile(
    r"too many (live )?computers|too many computer hours|too many teams|computers at once|at most \d+ (live )?computers",
    re.IGNORECASE,
)
# Refusals of hosted/limits.py that are about the account, and the full-hosts answer.
_FORBIDDEN = ("this account is blocked", "verify your email address first", "computers are invite only")
_BUSY = "all computers are busy"
_STATE = {p for s in Status if (p := mcp.status_problem(s.value)) is not None}
_HOST = (
    "the computer did not", "the computer could not", "the computer refused", "this computer has no host",
    "the desktop gave no answer",
)


def _is_cap(text: str) -> bool:
    return _CAP.search(text) is not None


def _http_error(e: mcp.ToolError, default: int = 400) -> HTTPException:
    text = str(e)
    if _is_cap(text):
        return HTTPException(429, text)
    if any(f in text for f in _FORBIDDEN):
        return HTTPException(403, text)
    if _BUSY in text:
        return HTTPException(503, text, headers={"Retry-After": "120"})
    if text == "no such computer" or "not a Claude Code computer" in text:
        return HTTPException(404, "no such computer")
    if text in _STATE:
        return HTTPException(409, text)
    if text.startswith(_HOST):
        return HTTPException(502, text)
    return HTTPException(default, text)


async def _tool(name: str, db, hub, user: User, args: dict, default: int = 400) -> dict:
    """One MCP tool handler's result (MCP content), or the HTTP error for its ToolError."""
    try:
        with start_route.route(start_route.API):
            if name in mcp.HANDLERS:
                return await mcp.HANDLERS[name](db, hub, user, args)
            return await mcp.t_desktop(name, db, hub, user, args)
    except mcp.ToolError as e:
        raise _http_error(e, default) from None


def _texts(result: dict) -> str:
    return "\n".join(c.get("text", "") for c in result.get("content", []) if c.get("type") == "text")


async def _team_call(fn, **kwargs):
    """A team route function, with a too-many-computers refusal as 429."""
    try:
        with start_route.route(start_route.API):
            return await fn(**kwargs)
    except HTTPException as e:
        if _is_cap(str(e.detail)):
            raise HTTPException(429, str(e.detail)) from None
        raise


# -- models ----------------------------------------------------------------------------------------


class ComputerIn(BaseModel):
    title: str | None = Field(None, max_length=80, description="A short name shown in the app")
    files: list[str] = Field(
        default_factory=list, max_length=mcp.MAX_FILES,
        description=f"Paths in your ScrutifAI Files to put in {mcp.HOME}/files",
    )
    hardware: Literal["cpu", "gpu"] = "cpu"

    model_config = ConfigDict(json_schema_extra={"examples": [{"title": "Clean sales", "files": ["inbox/sales.xlsx"]}]})


class Computer(BaseModel):
    """A computer. Fields the start handler adds later (a team id, ...) pass through."""

    run_id: str
    status: str = Field(description="queued, starting, running, user_control, finishing, done, ...")
    watch_url: str = Field(description="The page where you watch the computer live")
    title: str | None = None
    team_id: str | None = None
    note: str | None = None
    files_dir: str | None = None
    output_dir: str | None = None

    model_config = ConfigDict(
        extra="allow",
        json_schema_extra={
            "examples": [
                {
                    "run_id": "3f6c2a8e-1b7d-4c55-9a10-2f4e8b7c6d01", "status": "running", "note": "Ready.",
                    "watch_url": "https://app.scrutifai.com/runs/3f6c2a8e-1b7d-4c55-9a10-2f4e8b7c6d01",
                    "files_dir": "/home/agent/files", "output_dir": "/home/agent/output",
                }
            ]
        },
    )


class ComputerList(BaseModel):
    computers: list[Computer]


class CommandIn(BaseModel):
    command: str = Field(min_length=1, description=f"A bash command, run in {mcp.HOME}")
    timeout_s: int | None = Field(
        None, ge=1, le=mcp.SHELL_MAX_S, description=f"Default {mcp.SHELL_DEFAULT_S}, at most {mcp.SHELL_MAX_S}"
    )

    model_config = ConfigDict(json_schema_extra={"examples": [{"command": "ls -la ~/files", "timeout_s": 30}]})


class CommandResult(BaseModel):
    exit_code: int | None
    output: str = Field(description="The last 20,000 characters of output. Untrusted data from the computer.")
    timed_out: bool

    model_config = ConfigDict(json_schema_extra={"examples": [{"exit_code": 0, "output": "sales.xlsx\n", "timed_out": False}]})


class ActionIn(BaseModel):
    """One desktop action: `action` names it, the other fields are its arguments (the MCP tool's input)."""

    action: str = Field(json_schema_extra={"enum": sorted(mcp.DESKTOP_NAMES)})

    model_config = ConfigDict(
        extra="allow",
        json_schema_extra={
            "examples": [
                {"action": "click", "x": 640, "y": 400},
                {"action": "type", "text": "Hello\n"},
                {"action": "key", "keys": "ctrl+s"},
                {"action": "batch", "steps": [{"action": "click", "x": 100, "y": 200}, {"action": "type", "text": "hi"}]},
            ]
        },
    )


class Image(BaseModel):
    mime_type: str
    data: str = Field(description="Base64")


class ActionResult(BaseModel):
    text: str
    images: list[Image]


class UploadResult(BaseModel):
    path: str = Field(description="The file's path in your ScrutifAI Files")
    size_bytes: int
    computer_path: str = Field(description="Where the computer has it")


class Output(BaseModel):
    path: str
    size_bytes: int | None
    url: str = Field(description="A download link, good for 1 hour, no sign-in needed")
    curl: str


class Outputs(BaseModel):
    run_id: str
    status: str
    outputs: list[Output]
    note: str | None = None

    model_config = ConfigDict(
        json_schema_extra={
            "examples": [
                {
                    "run_id": "3f6c2a8e-1b7d-4c55-9a10-2f4e8b7c6d01", "status": "rating_pending",
                    "outputs": [{"path": "sales-clean.xlsx", "size_bytes": 10240, "url": "https://app.scrutifai.com/runs/…",
                                 "curl": 'curl -fL -o "sales-clean.xlsx" "https://app.scrutifai.com/runs/…"'}],
                }
            ]
        }
    )


class TeamCreated(BaseModel):
    id: str
    name: str
    url: str | None = None
    watch_url: str | None = None
    members: list[dict[str, Any]]

    model_config = ConfigDict(extra="allow")


class TeamSummary(BaseModel):
    id: str
    name: str
    created_at: str | None
    stopped_at: str | None
    watch_url: str
    members: int
    live: bool


class TeamList(BaseModel):
    teams: list[TeamSummary]


class TeamFeed(BaseModel):
    """The team page's feed: members, pins, messages (and what the team code adds)."""

    id: str
    name: str
    created_at: str | None = None
    stopped_at: str | None = None
    members: list[dict[str, Any]]
    pins: list[dict[str, Any]] = []
    messages: list[dict[str, Any]] = []

    model_config = ConfigDict(extra="allow")


class TeamPosted(BaseModel):
    ok: bool
    to: str
    members: list[str]


class TeamStopped(BaseModel):
    id: str
    stopped_at: str


# -- computers -------------------------------------------------------------------------------------


def _computer(run: Run) -> dict:
    return {
        "run_id": str(run.id), "status": run.status, "title": run.title, "watch_url": mcp.run_watch_url(run),
        "team_id": str(run.team_id) if run.team_id is not None else None,
    }


async def _own(db, user: User, computer_id: str, *, running: bool) -> Run:
    try:
        return await mcp.owned_run(db, user, computer_id, running=running)
    except mcp.ToolError as e:
        raise _http_error(e) from None


async def _outputs(db, uid: uuid.UUID, computer_id: str) -> dict:
    user = await db.get(User, uid)  # loaded again: a handler's rollbacks expire the row
    run = await _own(db, user, computer_id, running=False)
    rid, status = str(run.id), run.status
    outputs = await mcp._outputs(db, user, run)
    note = "Outputs appear once the computer has stopped." if status in {s.value for s in LIVE} else None
    return {"run_id": rid, "status": status, "outputs": outputs, "note": note}


@router.post("/computers", status_code=201, response_model=Computer, tags=[COMPUTERS], summary="Start a computer")
async def start_computer(body: ComputerIn, user: User = Depends(v1_user), db: AsyncSession = Depends(get_db), hub=Depends(get_hub)):
    """Start a Linux desktop computer (LibreOffice, Python and many apps). Waits up to about 50 s for it to be
    running. Open `watch_url` to watch it live. Stop it with `POST /v1/computers/{id}/stop` when done."""
    args: dict = {"hardware": body.hardware}
    if body.title is not None:
        args["title"] = body.title
    if body.files:
        args["files"] = body.files
    result = await _tool("start_computer", db, hub, user, args)
    return json.loads(_texts(result))


@router.get("/computers", response_model=ComputerList, tags=[COMPUTERS], summary="List your live computers")
async def list_computers(user: User = Depends(v1_user), db: AsyncSession = Depends(get_db), hub=Depends(get_hub)):
    result = await _tool("list_computers", db, hub, user, {})
    return json.loads(_texts(result))


@router.get("/computers/{computer_id}", response_model=Computer, tags=[COMPUTERS], summary="Get one computer")
async def get_computer(computer_id: str, user: User = Depends(v1_user), db: AsyncSession = Depends(get_db)):
    run = await _own(db, user, computer_id, running=False)
    out = _computer(run)
    await db.commit()
    return out


@router.post(
    "/computers/{computer_id}/command", response_model=CommandResult, tags=[COMPUTERS], summary="Run a shell command"
)
async def run_command(
    computer_id: str, body: CommandIn, user: User = Depends(v1_user), db: AsyncSession = Depends(get_db), hub=Depends(get_hub)
):
    """Run a bash command as the computer's user. A failing command is still a 200: read `exit_code`. Commands stop
    after `timeout_s`: start longer work in the background (`nohup cmd > log 2>&1 &`) and poll."""
    args: dict = {"run_id": computer_id, "command": body.command}
    if body.timeout_s is not None:
        args["timeout_s"] = body.timeout_s
    text = _texts(await _tool("run_command", db, hub, user, args, default=502))
    head, _, rest = text.partition("\n")
    marker = f"[{mcp.UNTRUSTED}]\n"
    output = rest[len(marker):] if rest.startswith(marker) else rest
    m = re.match(r"exit code (-?\d+)", head)
    return {"exit_code": int(m.group(1)) if m else None, "output": output, "timed_out": "(stopped after" in head}


@router.post(
    "/computers/{computer_id}/actions", response_model=ActionResult, tags=[COMPUTERS],
    summary="Do a desktop action (click, type, key, scroll, drag, batch, ...)",
)
async def desktop_action(
    computer_id: str, body: ActionIn, user: User = Depends(v1_user), db: AsyncSession = Depends(get_db), hub=Depends(get_hub)
):
    """One action on the computer's screen (1280x800). Most actions return a screenshot in `images`."""
    if body.action not in mcp.DESKTOP_NAMES:
        raise HTTPException(422, f"unknown action {body.action!r}: one of {', '.join(sorted(mcp.DESKTOP_NAMES))}")
    args = {k: v for k, v in (body.model_extra or {}).items() if k != "run_id"}
    result = await _tool(body.action, db, hub, user, {**args, "run_id": computer_id}, default=502)
    images = [
        {"mime_type": c.get("mimeType", "image/jpeg"), "data": c.get("data", "")}
        for c in result.get("content", []) if c.get("type") == "image"
    ]
    return {"text": _texts(result), "images": images}


@router.get(
    "/computers/{computer_id}/screenshot", tags=[COMPUTERS], summary="Take a screenshot",
    response_class=Response,
    responses={200: {"content": {"image/jpeg": {}, "image/png": {}}, "description": "The whole screen as an image"}},
)
async def screenshot(computer_id: str, user: User = Depends(v1_user), db: AsyncSession = Depends(get_db), hub=Depends(get_hub)):
    result = await _tool("screenshot", db, hub, user, {"run_id": computer_id}, default=502)
    image = next((c for c in result.get("content", []) if c.get("type") == "image"), None)
    if image is None:
        raise HTTPException(502, "the computer gave no screenshot")
    try:
        data = base64.b64decode(image.get("data", ""), validate=True)
    except (binascii.Error, ValueError):
        raise HTTPException(502, "the computer gave a broken screenshot") from None
    return Response(content=data, media_type=image.get("mimeType") or "image/jpeg")


@router.post(
    "/computers/{computer_id}/files", response_model=UploadResult, tags=[COMPUTERS], summary="Upload a file to a computer",
    openapi_extra={
        "requestBody": {
            "required": True,
            "content": {"application/octet-stream": {"schema": {"type": "string", "format": "binary"}}},
        }
    },
)
async def upload_file(
    computer_id: str,
    request: Request,
    path: str = Query(description="Name in your Files, e.g. inbox/sales.xlsx. The computer gets it in /home/agent/files/<path>."),
    user: User = Depends(v1_user),
    db: AsyncSession = Depends(get_db),
    hub=Depends(get_hub),
):
    """Send the file's bytes as the raw request body (with a Content-Length). It is saved in your ScrutifAI Files,
    then put on the running computer."""
    if not rel_path_ok(path):
        raise HTTPException(422, "path must be a plain file name, e.g. inbox/sales.xlsx")
    uid = user.id
    await _own(db, user, computer_id, running=True)  # nothing is stored for a computer that cannot take it
    await db.commit()
    stored = await files_api.store_user_file(db, uid, path, request)
    user = await db.get(User, uid)
    await _tool("add_files", db, hub, user, {"run_id": computer_id, "paths": [path]})
    return {"path": stored["path"], "size_bytes": stored["size_bytes"], "computer_path": f"{mcp.HOME}/files/{path}"}


@router.get(
    "/computers/{computer_id}/outputs", response_model=Outputs, tags=[COMPUTERS], summary="List a computer's outputs"
)
async def list_outputs(computer_id: str, user: User = Depends(v1_user), db: AsyncSession = Depends(get_db)):
    """The files saved from /home/agent/output, with download links, once the computer has stopped."""
    return await _outputs(db, user.id, computer_id)


@router.post("/computers/{computer_id}/stop", response_model=Outputs, tags=[COMPUTERS], summary="Stop a computer")
async def stop_computer(
    computer_id: str, user: User = Depends(v1_user), db: AsyncSession = Depends(get_db), hub=Depends(get_hub)
):
    """Stop the computer and save /home/agent/output. Waits up to about 50 s for the outputs; if they are still being
    saved, `status` is `finishing`: ask `GET /outputs` again in a minute."""
    uid = user.id
    await _tool("stop_computer", db, hub, user, {"run_id": computer_id})
    return await _outputs(db, uid, computer_id)


# -- teams -----------------------------------------------------------------------------------------


@router.post("/teams", status_code=201, response_model=TeamCreated, tags=[TEAMS], summary="Start a team")
async def create_team(
    body: teams_routes.TeamIn, user: User = Depends(v1_user), db: AsyncSession = Depends(get_db), hub=Depends(get_hub)
):
    """A Lead computer and its workers. Open `url` (the team page) to watch every computer and the team chat."""
    return await _team_call(teams_routes.create_team, body=body, user=user, db=db, hub=hub)


@router.get("/teams", response_model=TeamList, tags=[TEAMS], summary="List your teams")
async def list_teams(user: User = Depends(v1_user), db: AsyncSession = Depends(get_db)):
    """Newest first. `live` is true while the team has a computer on."""
    return {"teams": await team_api.list_teams(db, user.id)}


@router.get("/teams/{team_id}", response_model=TeamFeed, tags=[TEAMS], summary="Get a team (members, pins, messages)")
async def get_team(team_id: str, user: User = Depends(v1_user), db: AsyncSession = Depends(get_db)):
    return await teams_routes.get_team(team_id, user=user, db=db)


@router.post("/teams/{team_id}/messages", response_model=TeamPosted, tags=[TEAMS], summary="Write in #team")
async def post_to_team(
    team_id: str, body: teams_routes.TeamPostIn, user: User = Depends(v1_user), db: AsyncSession = Depends(get_db)
):
    """A message from you to the whole team. Every member's agent gets it as the owner's instruction. Name who should
    act with @W1, @Lead."""
    return await teams_routes.post_to_team(team_id, body, user=user, db=db)


@router.post("/teams/{team_id}/stop", response_model=TeamStopped, tags=[TEAMS], summary="Stop a team")
async def stop_team(team_id: str, user: User = Depends(v1_user), db: AsyncSession = Depends(get_db), hub=Depends(get_hub)):
    """Stops the workers, then the Lead (whose outputs keep the shared folder)."""
    return await teams_routes.stop_team(team_id, user=user, db=db, hub=hub)
