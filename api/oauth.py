"""OAuth sign-in for MCP clients and the CLI (routes in api/routes/oauth.py).

Two ways in, so nobody pastes a token:
- MCP clients (Claude Code, Codex, Cursor, VS Code, claude.ai, ChatGPT) follow the MCP authorization spec: OAuth 2.1
  authorization code with PKCE S256, RFC 9728 protected resource metadata, RFC 8414 server metadata and RFC 7591
  dynamic client registration. The person sees the web app's /authorize page once and presses Allow.
- The `scrutifai` CLI uses the device flow (RFC 8628): it shows a code, the person opens /device and presses Allow.

Every access token is an `api_tokens` row (core/apitokens.py, prefix `scr_`), so every route that takes a personal token
takes these, the Connect page lists them by client name, and Revoke there ends them. An MCP client's row is one grant
(OAuthGrant): a refresh puts a new token on the same row, so one connected tool is one line on the Connect page. Its
access token lasts ACCESS_TTL_S (checked by api/auth_tokens.py); the row lasts as long as the refresh token. A CLI token
is a plain 90-day row, like a personal token, because the CLI writes it into tools that take a fixed header.

Security: codes, refresh tokens, device codes and user codes are stored as SHA-256 only. Codes and refresh tokens are
single use, taken with one conditional UPDATE so two racing requests cannot both win. A code used twice revokes what it
made, and a refresh token used twice revokes its grant (OAuth 2.1 4.1.3, 4.3.1). Redirect URIs match exactly, except
the port of a loopback URI (RFC 8252 7.3). All clients are public: there is no client secret to leak.

The issuer and the MCP resource are `settings.web_url` (and `<web_url>/mcp`): in production the app and the API share
that origin, and on the prototype Vite forwards /mcp, /oauth and /.well-known to the API.
"""

import base64
import hashlib
import re
import secrets
import uuid
from dataclasses import dataclass
from datetime import datetime, timedelta, timezone
from urllib.parse import urlencode, urlsplit

from sqlalchemy import func, select, update
from sqlalchemy.ext.asyncio import AsyncSession

from api.auth import DEV_IDENTITY
from core import apitokens
from core.extensions import ext
from core.settings import settings
from db.models import ApiToken, OAuthClient, OAuthCode, OAuthDeviceCode, OAuthGrant, OAuthRefreshToken, User

CODE_TTL_S = 600
ACCESS_TTL_S = 3600
REFRESH_TTL = timedelta(days=60)
DEVICE_TTL_S = 900
DEVICE_INTERVAL_S = 5
SLOW_DOWN_S = 5
DEVICE_GRANT = "urn:ietf:params:oauth:grant-type:device_code"
SCOPE = "computers"
NAME_MAX = apitokens.NAME_MAX
MAX_REDIRECTS = 10
MAX_URI = 2000
MAX_STATE = 2000
DEFAULT_CLIENT_NAME = "MCP client"
CLI_NAME = "ScrutifAI CLI"
# RFC 8628 6.1: no vowels (no words) and no look-alikes. 20^8 codes.
USER_CODE_ALPHABET = "BCDFGHJKLMNPQRSTVWXZ"
LOOPBACK = {"localhost", "127.0.0.1", "::1"}
BAD_SCHEMES = {"javascript", "data", "file", "vbscript", "about", "blob", "filesystem", "ftp", "ws", "wss", "mailto", "tel", "view-source"}
_UNRESERVED = re.compile(r"^[A-Za-z0-9\-._~]{43,128}$")
_SCHEME = re.compile(r"^[a-z][a-z0-9+.\-]*$")


class OAuthError(Exception):
    """An RFC 6749 error: `error` code, a plain description, the HTTP status."""

    def __init__(self, error: str, description: str, status: int = 400):
        super().__init__(description)
        self.error, self.description, self.status = error, description, status

    def body(self) -> dict:
        return {"error": self.error, "error_description": self.description}


def now() -> datetime:
    return datetime.now(timezone.utc)


def digest(value: str) -> str:
    return apitokens.hash_token(value)


# -- addresses and metadata ------------------------------------------------------------------------


def issuer() -> str:
    return settings.web_url.rstrip("/")


def resource_url() -> str:
    return issuer() + "/mcp"


def resource_metadata_url() -> str:
    return issuer() + "/.well-known/oauth-protected-resource"


def resource_ok(resource: str) -> bool:
    """RFC 8707: a token is asked for this server's MCP endpoint (or the server itself), never another one."""
    if not resource:
        return True
    return resource.rstrip("/") in (issuer(), resource_url())


def protected_resource_metadata() -> dict:
    return {
        "resource": resource_url(),
        "authorization_servers": [issuer()],
        "bearer_methods_supported": ["header"],
        "scopes_supported": [SCOPE],
        "resource_name": "ScrutifAI",
    }


def server_metadata() -> dict:
    base = issuer()
    return {
        "issuer": base,
        "authorization_endpoint": f"{base}/authorize",
        "token_endpoint": f"{base}/oauth/token",
        "registration_endpoint": f"{base}/oauth/register",
        "device_authorization_endpoint": f"{base}/oauth/device",
        "scopes_supported": [SCOPE],
        "response_types_supported": ["code"],
        "response_modes_supported": ["query"],
        "grant_types_supported": ["authorization_code", "refresh_token", DEVICE_GRANT],
        "code_challenge_methods_supported": ["S256"],
        "token_endpoint_auth_methods_supported": ["none"],
        "authorization_response_iss_parameter_supported": True,
        "service_documentation": f"{base}/connect",
    }


# -- rules -----------------------------------------------------------------------------------------


def _split(uri: str):
    try:
        parts = urlsplit(uri)
        parts.port  # raises on a bad port
    except ValueError:
        return None
    return parts


def redirect_ok(uri: str) -> bool:
    """A redirect URI a client may register: http on this computer (loopback, any port), https anywhere, or an app's own
    scheme (cursor://..., RFC 8252 7.1). Never a fragment, user info, or a scheme that runs or reads something."""
    if not isinstance(uri, str) or not uri or len(uri) > MAX_URI or any(c.isspace() for c in uri):
        return False
    parts = _split(uri)
    if parts is None or not parts.scheme or parts.fragment or "#" in uri or "@" in parts.netloc:
        return False
    scheme = parts.scheme
    if scheme == "http":
        return parts.hostname in LOOPBACK
    if scheme == "https":
        return bool(parts.hostname)
    if not _SCHEME.match(scheme) or scheme in BAD_SCHEMES:
        return False
    return bool(parts.netloc or parts.path)


def _loopback(parts) -> bool:
    return parts.scheme == "http" and parts.hostname in LOOPBACK


def redirect_matches(registered: list[str], given: str) -> bool:
    """Exact string match, except that a loopback URI may use any port (RFC 8252 7.3, OAuth 2.1 8.4.2)."""
    if not isinstance(given, str) or not given:
        return False
    if given in registered:
        return True
    g = _split(given)
    if g is None or not _loopback(g):
        return False
    for uri in registered:
        r = _split(uri)
        if r is not None and _loopback(r) and (r.hostname, r.path, r.query) == (g.hostname, g.path, g.query):
            return True
    return False


def redirect_host(uri: str) -> str:
    parts = _split(uri)
    if parts is None:
        return ""
    return parts.hostname or parts.scheme


def challenge_ok(challenge: str) -> bool:
    return isinstance(challenge, str) and bool(_UNRESERVED.match(challenge))


def pkce_ok(verifier: str, challenge: str) -> bool:
    """S256 only (RFC 7636 4.6): BASE64URL(SHA256(verifier)) == challenge."""
    if not isinstance(verifier, str) or not _UNRESERVED.match(verifier):
        return False
    computed = base64.urlsafe_b64encode(hashlib.sha256(verifier.encode("ascii")).digest()).rstrip(b"=").decode()
    return secrets.compare_digest(computed, challenge)


def new_user_code() -> str:
    raw = "".join(secrets.choice(USER_CODE_ALPHABET) for _ in range(8))
    return f"{raw[:4]}-{raw[4:]}"


def normal_user_code(value: str) -> str | None:
    """The code as typed (any case, with or without the dash or spaces) in its XXXX-XXXX form, or None."""
    if not isinstance(value, str):
        return None
    raw = re.sub(r"[\s\-]", "", value).upper()
    if len(raw) != 8 or any(c not in USER_CODE_ALPHABET for c in raw):
        return None
    return f"{raw[:4]}-{raw[4:]}"


def with_query(uri: str, params: dict) -> str:
    sep = "&" if urlsplit(uri).query else "?"
    return uri + sep + urlencode({k: v for k, v in params.items() if v is not None and v != ""})


# -- registration ----------------------------------------------------------------------------------


async def register(db: AsyncSession, meta: dict) -> OAuthClient:
    uris = meta.get("redirect_uris")
    if not isinstance(uris, list) or not uris or len(uris) > MAX_REDIRECTS:
        raise OAuthError("invalid_redirect_uri", f"give 1 to {MAX_REDIRECTS} redirect_uris")
    for uri in uris:
        if not redirect_ok(uri):
            raise OAuthError("invalid_redirect_uri", f"this redirect URI is not allowed: {str(uri)[:200]}")
    name = meta.get("client_name")
    name = name.strip()[:NAME_MAX] if isinstance(name, str) and name.strip() else DEFAULT_CLIENT_NAME
    row = OAuthClient(id="mcp_" + secrets.token_urlsafe(18), name=name, redirect_uris=list(dict.fromkeys(uris)), created_at=now())
    db.add(row)
    await db.commit()
    return row


def registration_response(row: OAuthClient) -> dict:
    return {
        "client_id": row.id,
        "client_id_issued_at": int(row.created_at.timestamp()),
        "client_name": row.name,
        "redirect_uris": row.redirect_uris,
        "grant_types": ["authorization_code", "refresh_token"],
        "response_types": ["code"],
        "token_endpoint_auth_method": "none",
        "scope": SCOPE,
    }


# -- authorization request -------------------------------------------------------------------------


@dataclass
class Ask:
    """A checked authorization request. `redirect_uri` is registered for `client`."""

    client: OAuthClient
    redirect_uri: str
    state: str
    code_challenge: str
    scope: str
    resource: str


class Redirectable(Exception):
    """An error the client hears about at its redirect URI (RFC 6749 4.1.2.1)."""

    def __init__(self, error: str, description: str, redirect: str):
        super().__init__(description)
        self.error, self.description, self.redirect = error, description, redirect


def _s(params: dict, key: str) -> str:
    value = params.get(key)
    return value if isinstance(value, str) else ""


async def check_request(db: AsyncSession, params: dict) -> Ask:
    """OAuthError when the client or the redirect URI is wrong (the page shows it: never redirect to an unchecked URI).
    Redirectable for every other mistake."""
    client = await db.get(OAuthClient, _s(params, "client_id")) if _s(params, "client_id") else None
    if client is None:
        raise OAuthError("invalid_client", "this app is not registered with ScrutifAI")
    redirect_uri = _s(params, "redirect_uri")
    if not redirect_matches(client.redirect_uris, redirect_uri):
        raise OAuthError("invalid_request", "the return address does not match what this app registered")
    state = _s(params, "state")[:MAX_STATE]

    def back(error: str, description: str) -> Redirectable:
        return Redirectable(error, description, with_query(redirect_uri, {"error": error, "error_description": description, "state": state, "iss": issuer()}))

    if _s(params, "response_type") != "code":
        raise back("unsupported_response_type", "only response_type=code is supported")
    if _s(params, "code_challenge_method") != "S256" or not challenge_ok(_s(params, "code_challenge")):
        raise back("invalid_request", "PKCE with code_challenge_method=S256 is required")
    if not resource_ok(_s(params, "resource")):
        raise back("invalid_target", "this server only gives tokens for its own MCP endpoint")
    return Ask(client, redirect_uri, state, _s(params, "code_challenge"), SCOPE, _s(params, "resource"))


def denied(ask: Ask) -> str:
    return with_query(ask.redirect_uri, {"error": "access_denied", "state": ask.state, "iss": issuer()})


async def _live_tokens(db: AsyncSession, user_id: uuid.UUID) -> int:
    t = now()
    return await db.scalar(
        select(func.count()).select_from(ApiToken).where(
            ApiToken.user_id == user_id, ApiToken.revoked_at.is_(None), (ApiToken.expires_at.is_(None)) | (ApiToken.expires_at > t)
        )
    )


def too_many() -> OAuthError:
    return OAuthError("access_denied", f"you have {apitokens.MAX_LIVE} connections: revoke one on the Connect page first", 409)


async def _grants_to_replace(db: AsyncSession, user_id: uuid.UUID, client_id: str) -> list[ApiToken]:
    q = select(ApiToken).join(OAuthGrant, OAuthGrant.api_token_id == ApiToken.id).where(
        OAuthGrant.user_id == user_id, OAuthGrant.client_id == client_id, ApiToken.revoked_at.is_(None)
    )
    return list((await db.execute(q)).scalars())


async def approve(db: AsyncSession, user: User, ask: Ask) -> str:
    """Make a code and return the redirect that carries it. A second sign-in of the same app replaces its old one, so it
    does not count against the limit."""
    replacing = await _grants_to_replace(db, user.id, ask.client.id)
    if await _live_tokens(db, user.id) - len(replacing) >= apitokens.MAX_LIVE:
        raise too_many()
    code = secrets.token_urlsafe(32)
    db.add(
        OAuthCode(
            code_hash=digest(code), client_id=ask.client.id, user_id=user.id, redirect_uri=ask.redirect_uri,
            code_challenge=ask.code_challenge, scope=ask.scope, resource=ask.resource, expires_at=now() + timedelta(seconds=CODE_TTL_S),
        )
    )
    await db.commit()
    return with_query(ask.redirect_uri, {"code": code, "state": ask.state, "iss": issuer()})


# -- tokens ----------------------------------------------------------------------------------------


async def _revoke_token(db: AsyncSession, token_id: uuid.UUID) -> None:
    await db.execute(update(ApiToken).where(ApiToken.id == token_id, ApiToken.revoked_at.is_(None)).values(revoked_at=now()))


async def _new_refresh(db: AsyncSession, grant_id: uuid.UUID) -> str:
    token = "scrr_" + secrets.token_urlsafe(32)
    db.add(OAuthRefreshToken(token_hash=digest(token), grant_id=grant_id, expires_at=now() + REFRESH_TTL))
    return token


def _token_response(access: str, refresh: str) -> dict:
    return {"access_token": access, "token_type": "Bearer", "expires_in": ACCESS_TTL_S, "refresh_token": refresh, "scope": SCOPE}


def _usable(user: User | None) -> bool:
    return user is not None and (ext.identity or DEV_IDENTITY).may_sign_in(user)


async def redeem_code(db: AsyncSession, form: dict) -> dict:
    code, client_id, verifier = _s(form, "code"), _s(form, "client_id"), _s(form, "code_verifier")
    redirect_uri = _s(form, "redirect_uri")
    if not code or not client_id or not verifier or not redirect_uri:
        raise OAuthError("invalid_request", "code, redirect_uri, client_id and code_verifier are required")
    client = await db.get(OAuthClient, client_id)
    if client is None:
        raise OAuthError("invalid_client", "unknown client_id", 401)
    if not resource_ok(_s(form, "resource")):
        raise OAuthError("invalid_target", "this server only gives tokens for its own MCP endpoint")
    t = now()
    # Single use: whoever sets used_at first has the code. Every later try fails, and revokes what the first one made.
    row = (
        await db.execute(
            update(OAuthCode).where(OAuthCode.code_hash == digest(code), OAuthCode.used_at.is_(None)).values(used_at=t).returning(OAuthCode)
        )
    ).scalar_one_or_none()
    if row is None:
        used = (await db.execute(select(OAuthCode).where(OAuthCode.code_hash == digest(code)))).scalar_one_or_none()
        if used is not None and used.grant_id is not None:
            grant = await db.get(OAuthGrant, used.grant_id)
            if grant is not None:
                await _revoke_token(db, grant.api_token_id)
        await db.commit()
        raise OAuthError("invalid_grant", "this code is not valid")
    await db.commit()  # the code is spent, whatever happens next
    if row.expires_at <= t or row.client_id != client_id or row.redirect_uri != redirect_uri or not pkce_ok(verifier, row.code_challenge):
        raise OAuthError("invalid_grant", "this code is not valid")
    user = await db.get(User, row.user_id)
    if not _usable(user):
        raise OAuthError("invalid_grant", "this account cannot sign in")
    for old in await _grants_to_replace(db, user.id, client.id):
        old.revoked_at = t
    access, access_hash, last4 = apitokens.new_token()
    token_row = ApiToken(id=uuid.uuid4(), user_id=user.id, name=client.name, token_hash=access_hash, last4=last4, created_at=t, expires_at=t + REFRESH_TTL)
    db.add(token_row)
    await db.flush()
    grant = OAuthGrant(id=uuid.uuid4(), api_token_id=token_row.id, client_id=client.id, user_id=user.id, access_expires_at=t + timedelta(seconds=ACCESS_TTL_S))
    db.add(grant)
    await db.flush()
    refresh = await _new_refresh(db, grant.id)
    await db.execute(update(OAuthCode).where(OAuthCode.id == row.id).values(grant_id=grant.id))
    await db.commit()
    return _token_response(access, refresh)


async def refresh_grant(db: AsyncSession, form: dict) -> dict:
    token, client_id = _s(form, "refresh_token"), _s(form, "client_id")
    if not token or not client_id:
        raise OAuthError("invalid_request", "refresh_token and client_id are required")
    if not resource_ok(_s(form, "resource")):
        raise OAuthError("invalid_target", "this server only gives tokens for its own MCP endpoint")
    t = now()
    row = (
        await db.execute(select(OAuthRefreshToken).where(OAuthRefreshToken.token_hash == digest(token)).execution_options(populate_existing=True))
    ).scalar_one_or_none()
    grant = await db.get(OAuthGrant, row.grant_id) if row is not None else None
    if row is None or grant is None:
        raise OAuthError("invalid_grant", "this refresh token is not valid")
    if grant.client_id != client_id:  # not this client's token: refused, and the owner's copy stays good
        raise OAuthError("invalid_grant", "this refresh token is not valid")
    # Single use: whoever sets used_at first has it. A spent token that comes back means someone has a copy: the whole
    # grant ends (OAuth 2.1 4.3.1).
    taken = await db.execute(
        update(OAuthRefreshToken).where(OAuthRefreshToken.id == row.id, OAuthRefreshToken.used_at.is_(None)).values(used_at=t)
    )
    if taken.rowcount != 1:
        await _revoke_token(db, grant.api_token_id)
        await db.commit()
        raise OAuthError("invalid_grant", "this refresh token is not valid")
    token_row = await db.get(ApiToken, grant.api_token_id, populate_existing=True)
    user = await db.get(User, grant.user_id)
    if row.expires_at <= t or token_row is None or token_row.revoked_at is not None or not _usable(user):
        await db.commit()
        raise OAuthError("invalid_grant", "this refresh token is not valid")
    access, access_hash, last4 = apitokens.new_token()
    token_row.token_hash, token_row.last4, token_row.expires_at = access_hash, last4, t + REFRESH_TTL
    grant.access_expires_at = t + timedelta(seconds=ACCESS_TTL_S)
    refresh = await _new_refresh(db, grant.id)
    await db.commit()
    return _token_response(access, refresh)


# -- device flow -----------------------------------------------------------------------------------


async def start_device(db: AsyncSession, client_name: str) -> dict:
    device_code = secrets.token_urlsafe(32)
    user_code = new_user_code()
    name = client_name.strip()[:NAME_MAX] if isinstance(client_name, str) and client_name.strip() else CLI_NAME
    db.add(
        OAuthDeviceCode(
            device_code_hash=digest(device_code), user_code_hash=digest(user_code), client_name=name,
            expires_at=now() + timedelta(seconds=DEVICE_TTL_S), interval=DEVICE_INTERVAL_S,
        )
    )
    await db.commit()
    page = issuer() + "/device"
    return {
        "device_code": device_code,
        "user_code": user_code,
        "verification_uri": page,
        "verification_uri_complete": with_query(page, {"code": user_code}),
        "interval": DEVICE_INTERVAL_S,
        "expires_in": DEVICE_TTL_S,
    }


async def waiting_device(db: AsyncSession, user_code: str) -> OAuthDeviceCode | None:
    """The device sign-in with this user code that still waits for an answer, or None."""
    code = normal_user_code(user_code)
    if code is None:
        return None
    row = (
        await db.execute(select(OAuthDeviceCode).where(OAuthDeviceCode.user_code_hash == digest(code)).execution_options(populate_existing=True))
    ).scalar_one_or_none()
    if row is None or row.expires_at <= now() or row.approved_at is not None or row.denied_at is not None or row.used_at is not None:
        return None
    return row


async def answer_device(db: AsyncSession, user: User, user_code: str, allow: bool) -> OAuthDeviceCode | None:
    row = await waiting_device(db, user_code)
    if row is None:
        await db.rollback()
        return None
    if allow and await _live_tokens(db, user.id) >= apitokens.MAX_LIVE:
        await db.rollback()
        raise too_many()
    t = now()
    done = await db.execute(
        update(OAuthDeviceCode)
        .where(OAuthDeviceCode.id == row.id, OAuthDeviceCode.approved_at.is_(None), OAuthDeviceCode.denied_at.is_(None))
        .values(user_id=user.id, **({"approved_at": t} if allow else {"denied_at": t}))
    )
    await db.commit()
    return row if done.rowcount == 1 else None


async def poll_device(db: AsyncSession, form: dict) -> dict:
    device_code = _s(form, "device_code")
    if not device_code:
        raise OAuthError("invalid_request", "device_code is required")
    row = (
        await db.execute(select(OAuthDeviceCode).where(OAuthDeviceCode.device_code_hash == digest(device_code)).execution_options(populate_existing=True))
    ).scalar_one_or_none()
    if row is None or row.used_at is not None:
        raise OAuthError("invalid_grant", "this device code is not valid")
    t = now()
    if row.expires_at <= t:
        raise OAuthError("expired_token", "this sign-in timed out: start again")
    if row.denied_at is not None:
        raise OAuthError("access_denied", "the sign-in was cancelled")
    if row.approved_at is None:
        too_soon = row.last_polled_at is not None and (t - row.last_polled_at).total_seconds() < row.interval
        row.last_polled_at = t
        if too_soon:
            row.interval += SLOW_DOWN_S
            await db.commit()
            raise OAuthError("slow_down", f"poll every {row.interval} seconds")
        await db.commit()
        raise OAuthError("authorization_pending", "waiting for the person to press Allow")
    taken = await db.execute(update(OAuthDeviceCode).where(OAuthDeviceCode.id == row.id, OAuthDeviceCode.used_at.is_(None)).values(used_at=t))
    await db.commit()
    if taken.rowcount != 1:
        raise OAuthError("invalid_grant", "this device code is not valid")
    user = await db.get(User, row.user_id, populate_existing=True)
    if not _usable(user):
        raise OAuthError("access_denied", "this account cannot sign in")
    try:
        token_row, token = await apitokens.create(db, user, row.client_name)
    except apitokens.TooManyTokens:
        raise OAuthError("access_denied", too_many().description) from None
    expires_in = int((token_row.expires_at - now()).total_seconds())
    return {"access_token": token, "token_type": "Bearer", "expires_in": expires_in}
