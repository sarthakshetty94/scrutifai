"""The open edition's sign-in link: GET /auth/local?code=<code> (api/local_auth.py, contract C2).

The command-line tool holds SCRUTIFAI_LOCAL_TOKEN and makes the code itself, with no call to the server. The code
works once and for a few minutes, and not after a restart of the server. A good code makes or finds the one local
owner, sets the session cookie and sends the browser to `/`. Every other code gets the same plain answer, whatever is
wrong with it. The token itself is not taken here. Sign-out ends that session on the server and clears the cookie.
With an add-on loaded (the hosted service has its own sign-in) these routes answer 404.
"""

from fastapi import APIRouter, Depends, HTTPException, Request, Response
from fastapi.responses import PlainTextResponse, RedirectResponse
from sqlalchemy.ext.asyncio import AsyncSession

from api import local_auth
from api.auth import LOCAL_IDENTITY, user_for_email
from core.extensions import ext
from db.session import get_db

REFUSED = (
    "This sign-in link does not work any more. A link works one time and only for a few minutes.\n"
    "To get a new one, type this in a terminal on this PC: npx scrutifai open\n"
)
# The address holds the code: the answer is not kept by the browser's cache and the address is not passed on.
PRIVATE = {"Cache-Control": "no-store", "Referrer-Policy": "no-referrer"}


async def open_edition() -> None:
    if ext.loaded is not None or ext.identity is not None:
        raise HTTPException(404, "Not Found")


router = APIRouter(dependencies=[Depends(open_edition)])
local_auth.hide_link_in_access_log()


@router.get("/auth/local")
async def sign_in(request: Request, code: str = "", db: AsyncSession = Depends(get_db)) -> Response:
    if not local_auth.take_sign_in_code(code):
        if await LOCAL_IDENTITY.cookie_owner(request.cookies, db) is not None:
            return RedirectResponse("/", status_code=303, headers=PRIVATE)  # already signed in: the app, not an error
        return PlainTextResponse(REFUSED, status_code=401, headers=PRIVATE)
    owner = await user_for_email(db, local_auth.LOCAL_OWNER_EMAIL)
    if not LOCAL_IDENTITY.may_sign_in(owner):
        raise HTTPException(403, "this account is closed")
    response = RedirectResponse("/", status_code=303, headers=PRIVATE)
    response.set_cookie(
        local_auth.SESSION_COOKIE,
        local_auth.make_session(owner.id),
        max_age=local_auth.SESSION_SECONDS,
        path="/",
        httponly=True,
        samesite="lax",
        secure=request.url.scheme == "https",
    )
    return response


@router.post("/auth/local/sign-out", status_code=204)
async def sign_out(request: Request, db: AsyncSession = Depends(get_db)) -> Response:
    if not local_auth.from_this_app(request.headers, request.url.scheme):
        raise HTTPException(403, local_auth.OTHER_SITE)  # another site cannot sign the owner out
    await local_auth.end_session(db, request.cookies.get(local_auth.SESSION_COOKIE))  # a copy of the cookie ends too
    response = Response(status_code=204)
    response.delete_cookie(local_auth.SESSION_COOKIE, path="/", httponly=True, samesite="lax")
    return response
