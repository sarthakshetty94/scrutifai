"""Sign-in on the user's own PC (the open edition, docs/superpowers/specs/2026-12-20-open-source-edition-design.md 6.3).

The install has one secret, `settings.local_token` (SCRUTIFAI_LOCAL_TOKEN, made at install, 32 characters or more).
Three different values are made from it, so none of them gives the others away:
- The sign-in link `GET /auth/local?code=<code>` (api/routes/local_signin.py). The command-line tool holds the token and
  makes the code itself (`make_sign_in_code`): it works once and for a few minutes, so the link in the browser's
  history or on the screen is worth nothing later. The token is never in a link.
- The session cookie that sign-in sets, signed with `session_key(token)`. A new token ends every session.
- The host helper's `Authorization: Bearer <token>`: the dependency `local_helper`.
With no token set (or one that is too short), none of the three accepts anything.

What locks people out:
- A changed token ends every link and every cookie by itself, and `end_what_an_old_secret_made` ends every API
  token when the server starts with another token than at its last start (it keeps a fingerprint to compare).
- Sign-out ends the session on the server (`end_session`): the same cookie is refused afterwards, also after a restart.
- A restart forgets the used codes, so the server takes no code made before it started (`STARTED`).

Two rules keep a web page the owner happens to visit from driving the install (S5):
- the Host rule (`LocalHostsOnly`): the server answers only under the PC's own names and the install's own addresses;
- the Origin rule (`from_this_app`): a request that changes something with the owner's cookie, and every websocket,
  must come from the app's own pages.
"""

import base64
import hashlib
import hmac
import logging
import re
import time
import uuid
from collections.abc import Mapping
from datetime import datetime, timezone
from typing import NamedTuple
from urllib.parse import urlsplit

from fastapi import HTTPException, Request
from sqlalchemy import delete, select, update
from sqlalchemy.dialects.postgresql import insert as pg_insert
from sqlalchemy.ext.asyncio import AsyncSession
from starlette.responses import PlainTextResponse

from core.extensions import ext
from core.settings import Settings, settings
from db.models import ApiToken, LocalEndedSession, LocalInstall, OAuthCode, OAuthDeviceCode

log = logging.getLogger(__name__)

LOCAL_OWNER_EMAIL = "owner@localhost"  # the one account of an open install
MIN_TOKEN_CHARS = 32
SESSION_COOKIE = "scrutifai_session"
SESSION_SECONDS = 365 * 24 * 3600  # the owner signs in again from a fresh link at most once a year
SAFE_METHODS = frozenset({"GET", "HEAD", "OPTIONS"})
OTHER_SITE = "This request came from another site. Open ScrutifAI at the address the start window shows."
_VERSION = "v2"
_CLOCK_SLACK_SECONDS = 60
STARTED = time.time()  # when this server process began, by its own clock


# -- the token ---------------------------------------------------------------------------------------


def local_token() -> str | None:
    """The install's token. None when it is not set or shorter than MIN_TOKEN_CHARS: a short one is never used."""
    token = (settings.local_token or "").strip()
    return token if len(token) >= MIN_TOKEN_CHARS else None


def check_start() -> None:
    """Called once when the open edition starts (api/main.py). A token that is set but too short stops the start."""
    token = (settings.local_token or "").strip()
    if token and len(token) < MIN_TOKEN_CHARS:
        raise RuntimeError(
            f"SCRUTIFAI_LOCAL_TOKEN is too short. It needs at least {MIN_TOKEN_CHARS} characters. "
            "Use a long random value, for example 64 hex characters."
        )
    if token and settings.dev_auth:
        log.warning(
            "SCRUTIFAI_DEV_AUTH is on: anyone who reaches this port can act as any user. It is for the prototype only. "
            "Turn it off on an install."
        )


def token_matches(given: str | None) -> bool:
    """Whether `given` is the install's token, compared in constant time. Never true when no token is set."""
    token = local_token()
    if token is None or not given:
        return False
    return hmac.compare_digest(given.encode(), token.encode())


def _bearer(request: Request) -> str | None:
    scheme, _, value = request.headers.get("authorization", "").partition(" ")
    return value.strip() or None if scheme.lower() == "bearer" else None


async def local_helper(request: Request) -> None:
    """The host helper's requests (`/local/helper/...`): 401 unless the Bearer is the install's token."""
    if not token_matches(_bearer(request)):
        raise HTTPException(401, "not the local helper")


# -- the sign-in code of the link (contract C2) ------------------------------------------------------
#
#   code  = "<exp>.<nonce>.<sig>"
#   exp   = Unix seconds when the code stops working, in decimal digits. The maker sets now + 300.
#   nonce = 32 hex characters, random.
#   sig   = lower-case hex of HMAC-SHA256(key = the token's bytes, message = "scrutifai-local-sign-in:<exp>.<nonce>")
#
# The command-line tool has its own copy of `make_sign_in_code`. Both are tested against one fixed example
# (tests/api/test_local_auth.py, test_the_worked_example_of_a_sign_in_code).

SIGN_IN_LABEL = "scrutifai-local-sign-in:"
SIGN_IN_SECONDS = 300  # what the maker adds to now
SIGN_IN_MAX_AHEAD_SECONDS = 600  # the furthest `exp` the checker takes: the maker's 300 plus room for two clocks
_NONCE = re.compile(r"[0-9a-fA-F]{32}")
_EXP = re.compile(r"[0-9]{1,12}")


def _sign_in_sig(token: str, exp: str, nonce: str) -> str:
    return hmac.new(token.encode(), f"{SIGN_IN_LABEL}{exp}.{nonce}".encode(), hashlib.sha256).hexdigest()


def make_sign_in_code(token: str, exp: int, nonce: str) -> str:
    """The code for a sign-in link. Pure: the same token, time and nonce always give the same code."""
    return f"{exp}.{nonce}.{_sign_in_sig(token, str(exp), nonce)}"


def check_sign_in_code(token: str, code: str, now: float) -> tuple[int, str] | None:
    """`(exp, nonce)` of a code this token signed and that is in its time at `now`, otherwise None. Pure: whether
    the nonce was used before is `UsedCodes`' job. The signature is compared first, in constant time."""
    parts = code.split(".")
    exp_text, nonce, sig = parts if len(parts) == 3 else ("", "", "")
    signed = hmac.compare_digest(sig.encode(), _sign_in_sig(token, exp_text, nonce).encode())
    if not signed or not token or not _EXP.fullmatch(exp_text) or not _NONCE.fullmatch(nonce):
        return None
    exp = int(exp_text)
    if not now < exp <= now + SIGN_IN_MAX_AHEAD_SECONDS:
        return None
    return exp, nonce


class UsedCodes:
    """The nonces of the codes that signed someone in, each kept until its code's time is up. In this process's
    memory: the open edition runs one server process. A restart forgets them, so `take_sign_in_code` takes no code
    made before the process began."""

    def __init__(self) -> None:
        self._until: dict[str, int] = {}

    def use(self, nonce: str, exp: int, now: float) -> bool:
        """Marks the nonce used. False when it was used before."""
        for old in [n for n, until in self._until.items() if until <= now]:
            del self._until[old]
        if nonce in self._until:
            return False
        self._until[nonce] = exp
        return True

    def clear(self) -> None:
        self._until.clear()

    def __len__(self) -> int:
        return len(self._until)


USED_CODES = UsedCodes()


def take_sign_in_code(code: str | None, now: float | None = None, started: float | None = None) -> bool:
    """Whether `code` signs someone in now: rightly signed by the install's token, in its time, made after this
    server process began (`started`, default `STARTED`) and not used before. A code that passes is used up.

    A code is made at `exp` - SIGN_IN_SECONDS by the server's own clock in whole seconds (the command-line tool reads
    the Date header of GET /health), so the second the process began in counts as after the start. There is no
    other slack: every second of slack is a second in which a used code would work again after a restart."""
    token = local_token()
    now = time.time() if now is None else now
    found = check_sign_in_code(token or "", code or "", now)
    if token is None or found is None:
        return False
    if found[0] - SIGN_IN_SECONDS < int(STARTED if started is None else started):
        return False  # from before a restart: whether it was used is forgotten
    return USED_CODES.use(found[1], found[0], now)


# -- the session cookie ------------------------------------------------------------------------------


def _b64(raw: bytes) -> str:
    return base64.urlsafe_b64encode(raw).decode().rstrip("=")


def session_key(token: str) -> bytes:
    """The key that signs session cookies: made from the token with its own label, never the token itself."""
    return hmac.new(token.encode(), b"scrutifai local session", hashlib.sha256).digest()


def _sign(token: str, text: str) -> str:
    return _b64(hmac.new(session_key(token), text.encode(), hashlib.sha256).digest())


class Session(NamedTuple):
    user_id: uuid.UUID
    id: uuid.UUID  # this sign-in's own id: what sign-out ends
    expires_at: datetime  # when the cookie stops working by itself


def make_session(user_id: uuid.UUID, now: float | None = None) -> str:
    """The cookie value for a signed-in owner: `v2.<user id>.<made at>.<session id>.<signature>`. Each sign-in gets
    a random session id, so sign-out can end that one session (`end_session`)."""
    token = local_token()
    if token is None:
        raise RuntimeError("SCRUTIFAI_LOCAL_TOKEN is not set")
    text = f"{_VERSION}.{user_id.hex}.{int(time.time() if now is None else now)}.{uuid.uuid4().hex}"
    return f"{text}.{_sign(token, text)}"


def session_of(value: str | None, now: float | None = None) -> Session | None:
    """The session of a cookie this install signed and that is still in its time, otherwise None. Pure: whether the
    session was signed out is `session_ended`'s job."""
    token = local_token()
    if token is None or not value:
        return None
    text, _, signature = value.rpartition(".")
    if not hmac.compare_digest(signature.encode(), _sign(token, text).encode()):
        return None
    try:
        version, user_hex, made, session_hex = text.split(".")
        user_id, made_at, session_id = uuid.UUID(hex=user_hex), int(made), uuid.UUID(hex=session_hex)
    except ValueError:
        return None
    age = (time.time() if now is None else now) - made_at
    if version != _VERSION or age < -_CLOCK_SLACK_SECONDS or age > SESSION_SECONDS:
        return None
    return Session(user_id, session_id, datetime.fromtimestamp(made_at + SESSION_SECONDS, timezone.utc))


def read_session(value: str | None, now: float | None = None) -> uuid.UUID | None:
    """The user id of a cookie this install signed and that is still in its time, otherwise None."""
    found = session_of(value, now)
    return found.user_id if found is not None else None


async def session_ended(db: AsyncSession, session_id: uuid.UUID) -> bool:
    """Whether the owner signed out of this session. Asked of the database each time, so it holds after a restart."""
    return await db.scalar(select(LocalEndedSession.id).where(LocalEndedSession.id == session_id)) is not None


async def end_session(db: AsyncSession, value: str | None) -> bool:
    """Sign-out: the session this cookie names is refused from now on, in every copy of the cookie. False (and nothing
    kept) for a cookie that is not a live session of this install. Rows whose cookie has ended by itself are removed."""
    found = session_of(value)
    if found is None:
        return False
    await db.execute(delete(LocalEndedSession).where(LocalEndedSession.expires_at <= datetime.now(timezone.utc)))
    await db.execute(
        pg_insert(LocalEndedSession).values(id=found.id, expires_at=found.expires_at).on_conflict_do_nothing(index_elements=["id"])
    )
    await db.commit()
    return True


# -- a changed token ends every API token ------------------------------------------------------------

_FINGERPRINT_LABEL = b"scrutifai local secret fingerprint"
_INSTALL_ROW = 1


def secret_fingerprint(token: str) -> str:
    """What the database keeps to see that the token changed: an HMAC of it with its own label, never the token."""
    return hmac.new(token.encode(), _FINGERPRINT_LABEL, hashlib.sha256).hexdigest()


async def end_what_an_old_secret_made(db: AsyncSession) -> int:
    """Called once when the open edition starts (api/main.py). When the token is another one than at the last start,
    every API token ends (the Connect page's, "This PC", "Agents on this PC", every connected tool's), and so does
    every sign-in of a tool that was under way. The owner changes the token to lock everything out. Links and
    cookies end by themselves, tokens are rows. Returns how many tokens ended.

    The first start keeps the fingerprint and ends nothing. With no usable token nothing is compared."""
    token = local_token()
    if token is None:
        return 0
    mark = secret_fingerprint(token)
    row = await db.get(LocalInstall, _INSTALL_ROW, with_for_update=True, populate_existing=True)
    if row is None:
        await db.execute(
            pg_insert(LocalInstall).values(id=_INSTALL_ROW, secret_fingerprint=mark).on_conflict_do_nothing(index_elements=["id"])
        )
        await db.commit()
        return 0
    if hmac.compare_digest(row.secret_fingerprint.encode(), mark.encode()):
        await db.commit()  # nothing changed: this only lets go of the row
        return 0
    now = datetime.now(timezone.utc)
    ended = await db.execute(update(ApiToken).where(ApiToken.revoked_at.is_(None)).values(revoked_at=now))
    # A code a tool has not exchanged yet would become a fresh token after the change.
    await db.execute(update(OAuthCode).where(OAuthCode.used_at.is_(None), OAuthCode.expires_at > now).values(expires_at=now))
    await db.execute(
        update(OAuthDeviceCode).where(OAuthDeviceCode.used_at.is_(None), OAuthDeviceCode.expires_at > now).values(expires_at=now)
    )
    row.secret_fingerprint = mark
    await db.commit()  # one transaction: the tokens end and the new fingerprint is kept, or neither
    log.warning("SCRUTIFAI_LOCAL_TOKEN changed since the last start: every API token was ended (%d).", ended.rowcount)
    return ended.rowcount


# -- the Origin rule ---------------------------------------------------------------------------------

DEFAULT_WEB_URL = Settings.model_fields["web_url"].default
_HTTP_SCHEME = {"ws": "http", "wss": "https"}


def _origin_of(url: str) -> tuple[str, str]:
    parts = urlsplit(url)
    return parts.scheme.lower(), parts.netloc.lower()


def from_this_app(headers: Mapping[str, str], scheme: str) -> bool:
    """Whether a browser request comes from this app's own pages. True with no `Origin` (a browser sends one with
    every request another site can make that changes something, a command-line tool sends none). Otherwise the
    `Origin` must be the address asked (`scheme` and `Host`), or `settings.web_url` when the install set it: the
    default names a dev server's port that any other project could be using."""
    origin = headers.get("origin")
    if origin is None:
        return True
    asked = _origin_of(origin)
    if not asked[1]:
        return False  # "null", or not an address
    if asked == (_HTTP_SCHEME.get(scheme, scheme).lower(), headers.get("host", "").lower()):
        return True
    return settings.web_url != DEFAULT_WEB_URL and asked == _origin_of(settings.web_url)


# -- the Host rule -----------------------------------------------------------------------------------

LOOPBACK_HOSTS = frozenset({"localhost", "127.0.0.1", "::1"})
_HOST_HEADER = re.compile(r"(\[[0-9A-Fa-f:.]+\]|[A-Za-z0-9.-]+)(:[0-9]{1,5})?")


def _host_name(value: str) -> str | None:
    """The name in a `Host` header, lower-case, without the port and the brackets of an IPv6 address."""
    match = _HOST_HEADER.fullmatch(value)
    return match.group(1).strip("[]").lower() if match else None


def allowed_hosts() -> set[str]:
    """The names the open edition answers under: the PC itself, the hosts of `settings.web_url` and
    `settings.public_url`, and the names in `settings.allowed_hosts` (comma separated)."""
    names = set(LOOPBACK_HOSTS)
    for url in (settings.web_url, settings.public_url):
        name = urlsplit(url).hostname
        if name:
            names.add(name.lower())
    names.update(n.strip().strip("[]").lower() for n in settings.allowed_hosts.split(",") if n.strip())
    return names


class LocalHostsOnly:
    """ASGI middleware, open edition only: refuses an HTTP request or a websocket whose `Host` is not one of
    `allowed_hosts()`. A page on another site that makes its own name point at this PC (DNS rebinding) still
    sends its own name as `Host`, so it gets nothing. With an add-on loaded every request passes."""

    def __init__(self, app) -> None:
        self.app = app

    async def __call__(self, scope, receive, send) -> None:
        if scope["type"] in ("http", "websocket") and ext.loaded is None:
            hosts = [value.decode("latin-1") for name, value in scope.get("headers") or [] if name == b"host"]
            if len(hosts) != 1 or _host_name(hosts[0]) not in allowed_hosts():
                if scope["type"] == "websocket":
                    await send({"type": "websocket.close", "code": 1008})
                    return
                answer = PlainTextResponse("This address is not allowed. Open ScrutifAI at the address the start window shows.\n", 400)
                await answer(scope, receive, send)
                return
        await self.app(scope, receive, send)


# -- the access log ----------------------------------------------------------------------------------

_AUTH_PATH = re.compile(r"/+auth/")
_LINK_VALUE = re.compile(r"(?i)([?&](?:code|token)=)[^&\s]*")


class HideSignInLink(logging.Filter):
    """Keeps the value of `code=` (and of the old `token=`) of any `/auth/...` address out of uvicorn's access log."""

    def filter(self, record: logging.LogRecord) -> bool:
        args = record.args
        if isinstance(args, tuple) and len(args) >= 3 and isinstance(args[2], str) and _AUTH_PATH.match(args[2]):
            record.args = (*args[:2], _LINK_VALUE.sub(r"\1***", args[2]), *args[3:])
        return True


def hide_link_in_access_log() -> None:
    access = logging.getLogger("uvicorn.access")
    if not any(isinstance(f, HideSignInLink) for f in access.filters):
        access.addFilter(HideSignInLink())
