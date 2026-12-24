"""OAuth routes (logic in api/oauth.py).

Public, for MCP clients and the CLI:
- GET  /.well-known/oauth-protected-resource[/mcp]   RFC 9728: where to sign in for /mcp
- GET  /.well-known/oauth-authorization-server        RFC 8414
- POST /oauth/register                                RFC 7591 dynamic client registration (public clients only)
- POST /oauth/token                                   authorization_code + PKCE, refresh_token, device_code
- POST /oauth/device                                  RFC 8628 device authorization

For the web app's pages (/authorize and /device):
- POST /oauth/authorize/check     checks the request and names the app (no sign-in needed)
- POST /oauth/authorize/approve   the signed-in person pressed Allow: returns the redirect with the code
- POST /oauth/authorize/deny      Cancel: returns the redirect with access_denied
- POST /oauth/device/check|approve|deny   the signed-in person's answer to a CLI code

Approving takes the web sign-in (`account_user`) and POST only, so another site cannot approve for the person: an
add-on's bearer token or the dev header cannot be sent by another site, and the open edition's session cookie counts
only for a request from the app's own pages (`api.local_auth.from_this_app`). Rate limits are per IP (or per person for the code pages), kept in this
process like /mcp's.
"""

import json
import time
from collections import deque
from urllib.parse import parse_qsl

from fastapi import APIRouter, Depends, Request
from fastapi.responses import JSONResponse
from sqlalchemy.ext.asyncio import AsyncSession

from api import oauth
from api.client_ip import client_ip
from api.auth import account_user
from db.models import User
from db.session import get_db

router = APIRouter()

REGISTER_PER_MIN = 10
TOKEN_PER_MIN = 60
DEVICE_PER_MIN = 10
AUTHORIZE_PER_MIN = 30
DEVICE_TRIES_PER_MIN = 10  # per person: 20^8 user codes cannot be guessed at this rate
NO_STORE = {"Cache-Control": "no-store", "Pragma": "no-cache"}

_calls: dict[str, deque[float]] = {}


def reset_limits() -> None:
    _calls.clear()


def _rate_ok(key: str, per_min: int) -> bool:
    now = time.monotonic()
    calls = _calls.setdefault(key, deque())
    while calls and calls[0] <= now - 60:
        calls.popleft()
    if len(calls) >= per_min:
        return False
    calls.append(now)
    return True


def _slow() -> JSONResponse:
    return JSONResponse({"error": "slow_down", "error_description": "too many requests: wait a minute"}, 429, headers={"Retry-After": "60"})


def _error(e: oauth.OAuthError, headers: dict | None = None) -> JSONResponse:
    return JSONResponse(e.body(), e.status, headers=headers)


async def _params(request: Request) -> dict | None:
    """A form (application/x-www-form-urlencoded, as OAuth asks) or a JSON object. None when it is neither."""
    raw = await request.body()
    if "application/json" in request.headers.get("content-type", ""):
        try:
            data = json.loads(raw or b"{}")
        except ValueError:
            return None
        return data if isinstance(data, dict) else None
    try:
        return dict(parse_qsl(raw.decode("utf-8"), keep_blank_values=True))
    except UnicodeDecodeError:
        return None


# -- metadata --------------------------------------------------------------------------------------


@router.get("/.well-known/oauth-protected-resource")
@router.get("/.well-known/oauth-protected-resource/mcp")
async def protected_resource():
    return oauth.protected_resource_metadata()


@router.get("/.well-known/oauth-authorization-server")
async def authorization_server():
    return oauth.server_metadata()


# -- registration ----------------------------------------------------------------------------------


@router.post("/oauth/register", status_code=201)
async def register(request: Request, db: AsyncSession = Depends(get_db)):
    if not _rate_ok(f"register:{client_ip(request)}", REGISTER_PER_MIN):
        return _slow()
    meta = await _params(request)
    if meta is None:
        return _error(oauth.OAuthError("invalid_client_metadata", "send the client metadata as a JSON object"))
    try:
        row = await oauth.register(db, meta)
    except oauth.OAuthError as e:
        return _error(e)
    return JSONResponse(oauth.registration_response(row), 201, headers=NO_STORE)


# -- consent (the web app's /authorize page) -------------------------------------------------------


async def _ask(request: Request, db: AsyncSession) -> oauth.Ask | JSONResponse:
    params = await _params(request)
    if params is None:
        return _error(oauth.OAuthError("invalid_request", "send the request as a JSON object"))
    try:
        return await oauth.check_request(db, params)
    except oauth.OAuthError as e:
        return _error(e)
    except oauth.Redirectable as e:
        return JSONResponse({"error": e.error, "error_description": e.description, "redirect": e.redirect}, 400)


@router.post("/oauth/authorize/check")
async def authorize_check(request: Request, db: AsyncSession = Depends(get_db)):
    if not _rate_ok(f"authorize:{client_ip(request)}", AUTHORIZE_PER_MIN):
        return _slow()
    ask = await _ask(request, db)
    if isinstance(ask, JSONResponse):
        return ask
    host = oauth.redirect_host(ask.redirect_uri)
    return {"client_name": ask.client.name, "redirect_host": host, "on_this_computer": host in oauth.LOOPBACK}


@router.post("/oauth/authorize/approve")
async def authorize_approve(request: Request, user: User = Depends(account_user), db: AsyncSession = Depends(get_db)):
    if not _rate_ok(f"approve:{user.id}", AUTHORIZE_PER_MIN):
        return _slow()
    ask = await _ask(request, db)
    if isinstance(ask, JSONResponse):
        return ask
    try:
        return {"redirect": await oauth.approve(db, user, ask)}
    except oauth.OAuthError as e:
        return _error(e)


@router.post("/oauth/authorize/deny")
async def authorize_deny(request: Request, db: AsyncSession = Depends(get_db)):
    if not _rate_ok(f"authorize:{client_ip(request)}", AUTHORIZE_PER_MIN):
        return _slow()
    ask = await _ask(request, db)
    if isinstance(ask, JSONResponse):
        return ask
    return {"redirect": oauth.denied(ask)}


# -- token -----------------------------------------------------------------------------------------


@router.post("/oauth/token")
async def token(request: Request, db: AsyncSession = Depends(get_db)):
    if not _rate_ok(f"token:{client_ip(request)}", TOKEN_PER_MIN):
        return _slow()
    form = await _params(request)
    if form is None:
        return _error(oauth.OAuthError("invalid_request", "send the request as a form"), NO_STORE)
    grant = form.get("grant_type")
    try:
        if grant == "authorization_code":
            out = await oauth.redeem_code(db, form)
        elif grant == "refresh_token":
            out = await oauth.refresh_grant(db, form)
        elif grant == oauth.DEVICE_GRANT:
            out = await oauth.poll_device(db, form)
        else:
            raise oauth.OAuthError("unsupported_grant_type", "use authorization_code, refresh_token or the device_code grant")
    except oauth.OAuthError as e:
        headers = dict(NO_STORE)
        if e.status == 401:
            headers["WWW-Authenticate"] = 'Basic realm="scrutifai"'  # RFC 6749 5.2 for invalid_client
        return _error(e, headers)
    return JSONResponse(out, headers=NO_STORE)


# -- device flow -----------------------------------------------------------------------------------


@router.post("/oauth/device")
async def device(request: Request, db: AsyncSession = Depends(get_db)):
    if not _rate_ok(f"device:{client_ip(request)}", DEVICE_PER_MIN):
        return _slow()
    body = await _params(request) or {}
    name = body.get("client_name") if isinstance(body.get("client_name"), str) else ""
    return JSONResponse(await oauth.start_device(db, name), headers=NO_STORE)


def _no_code() -> JSONResponse:
    return JSONResponse({"error": "not_found", "error_description": "this code is not valid or has expired"}, 404)


async def _user_code(request: Request) -> str:
    body = await _params(request) or {}
    value = body.get("user_code")
    return value if isinstance(value, str) else ""


@router.post("/oauth/device/check")
async def device_check(request: Request, user: User = Depends(account_user), db: AsyncSession = Depends(get_db)):
    if not _rate_ok(f"device-try:{user.id}", DEVICE_TRIES_PER_MIN):
        return _slow()
    row = await oauth.waiting_device(db, await _user_code(request))
    if row is None:
        return _no_code()
    return {"client_name": row.client_name}


async def _answer(request: Request, user: User, db: AsyncSession, allow: bool):
    if not _rate_ok(f"device-try:{user.id}", DEVICE_TRIES_PER_MIN):
        return _slow()
    try:
        row = await oauth.answer_device(db, user, await _user_code(request), allow)
    except oauth.OAuthError as e:
        return _error(e)
    if row is None:
        return _no_code()
    return {"ok": True, "client_name": row.client_name}


@router.post("/oauth/device/approve")
async def device_approve(request: Request, user: User = Depends(account_user), db: AsyncSession = Depends(get_db)):
    return await _answer(request, user, db, True)


@router.post("/oauth/device/deny")
async def device_deny(request: Request, user: User = Depends(account_user), db: AsyncSession = Depends(get_db)):
    return await _answer(request, user, db, False)
