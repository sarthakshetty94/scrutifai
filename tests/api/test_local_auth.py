"""Sign-in on the user's own PC (open edition): the sign-in code of GET /auth/local, the session cookie, the one
local owner, the Host and Origin rules, and the helper's Bearer check (api/local_auth.py)."""

import asyncio
import contextlib
import hashlib
import hmac
import logging
import secrets
import socket
import time
import uuid
from datetime import datetime, timedelta, timezone

import httpx
import pytest
import uvicorn
from fastapi import Depends, FastAPI
from sqlalchemy import func, select
from sqlalchemy.ext.asyncio import async_sessionmaker
from websockets.asyncio.client import connect
from websockets.exceptions import ConnectionClosed, InvalidStatus

from api import auth, local_auth
from core.extensions import ext
from core.settings import Settings, settings
from db.models import LocalEndedSession, User
from tests.api.test_auth import ws_server

TOKEN = "t2-test-local-token-0123456789abcdef"
NO_RUN = "00000000-0000-0000-0000-000000000000"
REFUSED = 401


@pytest.fixture(autouse=True)
def _open_install(monkeypatch):
    """What an open install has: a local token, its own address, and no dev sign-in."""
    monkeypatch.setattr(settings, "local_token", TOKEN)
    monkeypatch.setattr(settings, "dev_auth", False)
    monkeypatch.setattr(settings, "web_url", "http://localhost:5199")
    local_auth.USED_CODES.clear()


def new_code(token: str = TOKEN, ahead: int = 300) -> str:
    return local_auth.make_sign_in_code(token, int(time.time()) + ahead, secrets.token_hex(16))


async def users(db) -> int:
    return (await db.execute(select(func.count()).select_from(User))).scalar_one()


async def sign_in(client) -> httpx.Response:
    r = await client.get("/auth/local", params={"code": new_code()})
    assert r.status_code == 303, r.text
    return r


# -- the sign-in code (contract C2) ------------------------------------------------------------------

EXAMPLE_TOKEN = "example-local-token-0123456789abcdef0123456789abcdef"
EXAMPLE_EXP = 1798761600  # 2027-01-01 00:00:00 UTC
EXAMPLE_NONCE = "000102030405060708090a0b0c0d0e0f"
EXAMPLE_CODE = "1798761600.000102030405060708090a0b0c0d0e0f.dee82faa793c305e466d27a0cab925bd2fc54c16c793dd5dd3aaff460a2be0e0"


def test_the_worked_example_of_a_sign_in_code():
    """The fixed example the CLI's own copy of the algorithm is tested against."""
    assert local_auth.make_sign_in_code(EXAMPLE_TOKEN, EXAMPLE_EXP, EXAMPLE_NONCE) == EXAMPLE_CODE
    message = f"scrutifai-local-sign-in:{EXAMPLE_EXP}.{EXAMPLE_NONCE}".encode("ascii")
    assert EXAMPLE_CODE.rsplit(".", 1)[1] == hmac.new(EXAMPLE_TOKEN.encode(), message, hashlib.sha256).hexdigest()
    assert local_auth.check_sign_in_code(EXAMPLE_TOKEN, EXAMPLE_CODE, EXAMPLE_EXP - 300) == (EXAMPLE_EXP, EXAMPLE_NONCE)


def test_a_code_is_good_only_in_its_time():
    now = EXAMPLE_EXP - 300
    check = local_auth.check_sign_in_code
    assert check(EXAMPLE_TOKEN, EXAMPLE_CODE, EXAMPLE_EXP - 1) == (EXAMPLE_EXP, EXAMPLE_NONCE)
    assert check(EXAMPLE_TOKEN, EXAMPLE_CODE, EXAMPLE_EXP) is None  # the time is up
    assert check(EXAMPLE_TOKEN, EXAMPLE_CODE, EXAMPLE_EXP + 1) is None
    assert check(EXAMPLE_TOKEN, EXAMPLE_CODE, EXAMPLE_EXP - 600) == (EXAMPLE_EXP, EXAMPLE_NONCE)
    assert check(EXAMPLE_TOKEN, EXAMPLE_CODE, EXAMPLE_EXP - 601) is None  # more than 600 s ahead: not from the CLI
    assert check(EXAMPLE_TOKEN + "x", EXAMPLE_CODE, now) is None  # another install's token


@pytest.mark.parametrize(
    "code",
    [
        "",
        "x",
        "1798761600.000102030405060708090a0b0c0d0e0f",  # no signature
        EXAMPLE_CODE + ".x",
        EXAMPLE_CODE.upper(),  # the signature is lower-case hex
        EXAMPLE_CODE[:-1] + ("0" if EXAMPLE_CODE[-1] != "0" else "1"),
        EXAMPLE_CODE.replace("1798761600", "1798761601"),  # another time under the same signature
        EXAMPLE_CODE.replace("000102", "ff0102"),  # another nonce under the same signature
        " " + EXAMPLE_CODE,
        "١٧٩٨٧٦١٦٠٠.000102030405060708090a0b0c0d0e0f.00",  # digits that are not ASCII
    ],
)
def test_a_changed_or_broken_code_is_no_code(code):
    assert local_auth.check_sign_in_code(EXAMPLE_TOKEN, code, EXAMPLE_EXP - 300) is None


@pytest.mark.parametrize("nonce", ["", "abc", "0" * 31, "0" * 33, "g" * 32, "0" * 31 + " "])
def test_the_nonce_is_32_hex_characters(nonce):
    code = local_auth.make_sign_in_code(EXAMPLE_TOKEN, EXAMPLE_EXP, nonce)  # rightly signed, wrongly shaped
    assert local_auth.check_sign_in_code(EXAMPLE_TOKEN, code, EXAMPLE_EXP - 300) is None


def test_used_codes_are_remembered_until_their_time_is_up():
    used = local_auth.UsedCodes()
    assert used.use("a" * 32, exp=1000, now=900) is True
    assert used.use("a" * 32, exp=1000, now=901) is False
    assert used.use("b" * 32, exp=1200, now=999) is True
    assert len(used) == 2
    assert used.use("c" * 32, exp=1300, now=1000) is True  # the first one's time is up: forgotten
    assert len(used) == 2
    used.clear()
    assert len(used) == 0


# -- a code made before the server started (L2) ------------------------------------------------------
#
# The used codes are in the server's memory. After a restart a used code would work once more inside its five
# minutes, so the server takes no code made before it started. A code is made at `exp` - 300.


def test_a_code_made_before_the_server_started_is_refused():
    started = 1_800_000_000.7  # the server's clock when the process began

    def code(made: int) -> str:
        return local_auth.make_sign_in_code(TOKEN, made + local_auth.SIGN_IN_SECONDS, secrets.token_hex(16))

    take = local_auth.take_sign_in_code
    assert take(code(1_799_999_999), now=started + 5, started=started) is False  # made one second before the start
    assert take(code(1_799_999_701), now=started + 5, started=started) is False  # made minutes before, still in its time
    # The command-line tool reads the server's clock in whole seconds (the Date header): the start's own second counts.
    assert take(code(1_800_000_000), now=started + 5, started=started) is True
    assert take(code(1_800_000_004), now=started + 5, started=started) is True


def test_the_server_knows_when_it_started():
    assert 0 < local_auth.STARTED <= time.time()
    code = new_code()
    assert local_auth.take_sign_in_code(code) is True  # the default is this process's own start


async def test_a_used_code_does_not_work_again_after_a_restart(client, monkeypatch):
    used = new_code()
    assert (await client.get("/auth/local", params={"code": used})).status_code == 303
    unused = new_code()
    client.cookies.clear()
    # the restart: the memory of used codes is empty, and the process began a moment after those codes were made
    local_auth.USED_CODES.clear()
    monkeypatch.setattr(local_auth, "STARTED", time.time() + 1)
    for old in (used, unused):
        r = await client.get("/auth/local", params={"code": old})
        assert r.status_code == REFUSED and "set-cookie" not in r.headers
        assert r.text == local_signin_refused()  # the same plain answer as for any refused code
    # the link `npx scrutifai open` makes after the start works
    after = local_auth.make_sign_in_code(TOKEN, int(local_auth.STARTED) + 1 + local_auth.SIGN_IN_SECONDS, secrets.token_hex(16))
    assert (await client.get("/auth/local", params={"code": after})).status_code == 303
    assert (await client.get("/me")).status_code == 200


def local_signin_refused() -> str:
    from api.routes import local_signin

    return local_signin.REFUSED


# -- GET /auth/local ---------------------------------------------------------------------------------


async def test_a_fresh_code_signs_in_the_local_owner(client, db):
    r = await sign_in(client)
    assert r.headers["location"] == "/"
    cookie = r.headers["set-cookie"].lower()
    assert cookie.startswith(f"{local_auth.SESSION_COOKIE}=")
    assert "httponly" in cookie and "samesite=lax" in cookie and "path=/" in cookie and "max-age=" in cookie
    assert "secure" not in cookie  # the install is plain http on the PC itself
    assert r.headers["cache-control"] == "no-store" and r.headers["referrer-policy"] == "no-referrer"

    me = await client.get("/me")
    assert me.status_code == 200
    assert me.json()["email"] == local_auth.LOCAL_OWNER_EMAIL and me.json()["is_admin"] is True
    owner = (await db.execute(select(User))).scalar_one()
    assert owner.email_verified


async def test_a_second_sign_in_finds_the_same_owner(client, db):
    await sign_in(client)
    first = (await client.get("/me")).json()["id"]
    client.cookies.clear()
    await sign_in(client)
    assert (await client.get("/me")).json()["id"] == first
    assert await users(db) == 1


async def test_a_code_works_once(client, db):
    code = new_code()
    assert (await client.get("/auth/local", params={"code": code})).status_code == 303
    client.cookies.clear()
    again = await client.get("/auth/local", params={"code": code})
    assert again.status_code == REFUSED and "set-cookie" not in again.headers
    assert (await client.get("/me")).status_code == 401


async def test_a_used_code_from_a_signed_in_browser_just_opens_the_app(client):
    code = new_code()
    await client.get("/auth/local", params={"code": code})
    again = await client.get("/auth/local", params={"code": code})  # the browser asked twice, the cookie is there
    assert again.status_code == 303 and again.headers["location"] == "/" and "set-cookie" not in again.headers


async def test_every_refused_code_gets_the_same_plain_answer(client, db, monkeypatch):
    used = new_code()
    await client.get("/auth/local", params={"code": used})
    client.cookies.clear()
    exp, nonce = int(time.time()) + 300, secrets.token_hex(16)
    refused = {
        "missing": {},
        "empty": {"code": ""},
        "not a code": {"code": "hello"},
        "used": {"code": used},
        "its time is up": {"code": new_code(ahead=-1)},
        # 900, not 601: the clock moves between making this code and checking it, and a code made 601 s ahead is
        # 600 s ahead one tick later, which is allowed. The exact edge has its own test with a fixed clock.
        "too far ahead": {"code": new_code(ahead=900)},
        "another install": {"code": new_code(token="another-install-token-0123456789abcdef")},
        "changed": {"code": f"{exp + 1}.{nonce}.{local_auth.make_sign_in_code(TOKEN, exp, nonce).rsplit('.', 1)[1]}"},
        "the token itself": {"code": TOKEN},
        "the old link": {"token": TOKEN},
    }
    answers = set()
    for why, params in refused.items():
        r = await client.get("/auth/local", params=params)
        assert r.status_code == REFUSED, why
        assert "set-cookie" not in r.headers, why
        answers.add((r.status_code, r.headers["content-type"], r.text))
    assert len(answers) == 1
    text = answers.pop()[2]
    assert "npx scrutifai open" in text and TOKEN not in text
    for word in ("used", "expired", "signature", "time is up", "too late", "too early", "clock"):
        assert word not in text.lower()  # the answer never says which check failed
    assert (await client.get("/me")).status_code == 401
    assert await users(db) == 1  # only the one sign-in at the top made the owner


@pytest.mark.parametrize("unset", [None, "", "   "])
async def test_no_token_set_means_nobody_signs_in(client, db, monkeypatch, unset):
    monkeypatch.setattr(settings, "local_token", unset)
    for params in ({}, {"code": ""}, {"code": local_auth.make_sign_in_code("", int(time.time()) + 300, "0" * 32)}):
        assert (await client.get("/auth/local", params=params)).status_code == REFUSED
    assert await users(db) == 0


async def test_the_signature_is_compared_in_constant_time(client, monkeypatch):
    seen = []
    real = local_auth.hmac.compare_digest
    monkeypatch.setattr(local_auth.hmac, "compare_digest", lambda a, b: seen.append((a, b)) or real(a, b))
    exp, nonce = int(time.time()) + 300, secrets.token_hex(16)
    await client.get("/auth/local", params={"code": f"{exp}.{nonce}.{'0' * 64}"})
    right = local_auth.make_sign_in_code(TOKEN, exp, nonce).rsplit(".", 1)[1].encode()
    assert seen and all(right in pair for pair in seen)


# -- a short token -----------------------------------------------------------------------------------


@pytest.mark.parametrize("short", ["1", "t", "a" * 31])
async def test_a_short_token_is_no_token(client, db, monkeypatch, short):
    monkeypatch.setattr(settings, "local_token", short)
    assert local_auth.local_token() is None
    code = local_auth.make_sign_in_code(short, int(time.time()) + 300, secrets.token_hex(16))
    assert (await client.get("/auth/local", params={"code": code})).status_code == REFUSED
    assert (await client.get("/auth/local", params={"token": short})).status_code == REFUSED
    assert await _claim({"Authorization": f"Bearer {short}"}) == 401
    assert await users(db) == 0


def test_a_short_token_stops_the_start_with_a_plain_message(monkeypatch):
    monkeypatch.setattr(settings, "local_token", "a" * 31)
    with pytest.raises(RuntimeError) as e:
        local_auth.check_start()
    assert "SCRUTIFAI_LOCAL_TOKEN" in str(e.value) and "32" in str(e.value) and "a" * 31 not in str(e.value)
    for fine in ("a" * 32, TOKEN, None, ""):
        monkeypatch.setattr(settings, "local_token", fine)
        local_auth.check_start()


def test_the_start_warns_when_the_dev_sign_in_is_on_with_a_token(monkeypatch, caplog):
    monkeypatch.setattr(settings, "dev_auth", True)
    with caplog.at_level(logging.WARNING, logger="api.local_auth"):
        local_auth.check_start()
    assert "SCRUTIFAI_DEV_AUTH" in caplog.text


# -- the session cookie ------------------------------------------------------------------------------


async def test_a_made_up_or_changed_cookie_is_refused(client, db):
    await sign_in(client)
    good = client.cookies[local_auth.SESSION_COOKIE]
    owner = (await db.execute(select(User))).scalar_one()
    head, _, sig = good.rpartition(".")
    for bad in (
        "",
        "x",
        f"v2.{owner.id.hex}.{int(time.time())}.{uuid.uuid4().hex}.AAAA",
        f"v2.{uuid.uuid4().hex}.{'.'.join(head.split('.')[2:])}.{sig}",  # another user id under the owner's signature
        f"{'.'.join(head.split('.')[:3])}.{uuid.uuid4().hex}.{sig}",  # another session id under the same signature
        good[:-2] + ("AA" if not good.endswith("AA") else "BB"),
    ):
        client.cookies.clear()
        r = await client.get("/me", headers={"Cookie": f"{local_auth.SESSION_COOKIE}={bad}"})
        assert r.status_code == 401, bad


async def test_the_link_the_cookie_key_and_the_bearer_are_three_different_values(client, db):
    await sign_in(client)
    good = client.cookies[local_auth.SESSION_COOKIE]
    text, _, sig = good.rpartition(".")
    raw = hmac.new(TOKEN.encode(), text.encode(), hashlib.sha256)  # what the token itself as the key would give
    assert sig not in (raw.hexdigest(), local_auth._b64(raw.digest()))
    key = local_auth.session_key(TOKEN)
    assert key != TOKEN.encode() and TOKEN.encode() not in key
    assert sig == local_auth._b64(hmac.new(key, text.encode(), hashlib.sha256).digest())
    code = new_code()
    assert await _claim({"Authorization": f"Bearer {code}"}) == 401  # a link's code is not the helper's Bearer
    client.cookies.clear()
    assert (await client.get("/me", headers={"Cookie": f"{local_auth.SESSION_COOKIE}={code}"})).status_code == 401
    assert (await client.get("/me", headers={"Cookie": f"{local_auth.SESSION_COOKIE}={TOKEN}"})).status_code == 401


async def test_a_cookie_from_another_install_is_refused(client, monkeypatch):
    await sign_in(client)
    monkeypatch.setattr(settings, "local_token", "another-install-token-0123456789abcdef")
    assert (await client.get("/me")).status_code == 401
    monkeypatch.setattr(settings, "local_token", None)
    assert (await client.get("/me")).status_code == 401


async def test_the_session_ends_after_its_time(db):
    owner_id = uuid.uuid4()
    now = 1_800_000_000
    value = local_auth.make_session(owner_id, now=now)
    assert local_auth.read_session(value, now=now + local_auth.SESSION_SECONDS - 1) == owner_id
    assert local_auth.read_session(value, now=now + local_auth.SESSION_SECONDS + 1) is None
    assert local_auth.read_session(value, now=now - 3600) is None  # dated in the future: not ours


async def test_a_closed_owner_is_not_signed_in(client, db):
    await sign_in(client)
    owner = (await db.execute(select(User))).scalar_one()
    owner.closed_at = owner.created_at
    await db.commit()
    assert (await client.get("/me")).status_code == 401


async def test_sign_out_clears_the_cookie(client):
    await sign_in(client)
    r = await client.post("/auth/local/sign-out", headers={"Origin": "http://test"})
    assert r.status_code == 204
    assert (await client.get("/me")).status_code == 401


async def test_another_site_cannot_sign_the_owner_out(client):
    await sign_in(client)
    r = await client.post("/auth/local/sign-out", headers={"Origin": "http://evil.example"})
    assert r.status_code == 403 and "set-cookie" not in r.headers
    assert (await client.get("/me")).status_code == 200


# -- sign-out ends the session on the server (L3) ----------------------------------------------------


async def test_after_sign_out_the_same_cookie_is_refused(client, db):
    await sign_in(client)
    copy = client.cookies[local_auth.SESSION_COOKIE]  # a copy kept somewhere else
    assert (await client.get("/me", headers={"Cookie": f"{local_auth.SESSION_COOKIE}={copy}"})).status_code == 200
    assert (await client.post("/auth/local/sign-out", headers={"Origin": "http://test"})).status_code == 204
    client.cookies.clear()
    r = await client.get("/me", headers={"Cookie": f"{local_auth.SESSION_COOKIE}={copy}"})
    assert r.status_code == 401
    # a fresh link signs in again at once, also in the same second
    await sign_in(client)
    assert (await client.get("/me")).status_code == 200
    assert client.cookies[local_auth.SESSION_COOKIE] != copy


async def test_an_ended_session_stays_ended_after_a_restart(client, db):
    """Nothing of it is in the server's memory: the ended session is a row in the database."""
    await sign_in(client)
    copy = client.cookies[local_auth.SESSION_COOKIE]
    assert (await client.post("/auth/local/sign-out", headers={"Origin": "http://test"})).status_code == 204
    rows = (await db.execute(select(LocalEndedSession))).scalars().all()
    assert len(rows) == 1
    assert rows[0].expires_at > datetime.now(timezone.utc) + timedelta(days=360)  # kept as long as the cookie could live
    maker = async_sessionmaker(db.bind, expire_on_commit=False)  # another connection, as a new process has
    async with maker() as fresh:
        assert await auth.LOCAL_IDENTITY.cookie_owner({local_auth.SESSION_COOKIE: copy}, fresh) is None


async def test_sign_out_ends_that_browser_s_session_only(client, db):
    await sign_in(client)
    laptop = client.cookies[local_auth.SESSION_COOKIE]
    client.cookies.clear()
    await sign_in(client)
    assert client.cookies[local_auth.SESSION_COOKIE] != laptop  # each sign-in is its own session
    assert (await client.post("/auth/local/sign-out", headers={"Origin": "http://test"})).status_code == 204
    client.cookies.clear()
    assert (await client.get("/me", headers={"Cookie": f"{local_auth.SESSION_COOKIE}={laptop}"})).status_code == 200


async def test_sign_out_without_a_good_cookie_keeps_nothing(client, db):
    for cookie in (None, "x", f"v2.{uuid.uuid4().hex}.{int(time.time())}.{uuid.uuid4().hex}.AAAA"):
        headers = {"Origin": "http://test", **({"Cookie": f"{local_auth.SESSION_COOKIE}={cookie}"} if cookie else {})}
        assert (await client.post("/auth/local/sign-out", headers=headers)).status_code == 204
    assert (await db.execute(select(func.count()).select_from(LocalEndedSession))).scalar_one() == 0


async def test_a_refused_sign_out_ends_nothing(client, db):
    await sign_in(client)
    r = await client.post("/auth/local/sign-out", headers={"Origin": "http://evil.example"})
    assert r.status_code == 403
    assert (await db.execute(select(func.count()).select_from(LocalEndedSession))).scalar_one() == 0


async def test_signing_out_twice_is_fine_and_old_rows_are_cleared(client, db):
    db.add(LocalEndedSession(id=uuid.uuid4(), expires_at=datetime.now(timezone.utc) - timedelta(seconds=1)))  # its cookie is dead anyway
    await db.commit()
    await sign_in(client)
    copy = {"Origin": "http://test", "Cookie": f"{local_auth.SESSION_COOKIE}={client.cookies[local_auth.SESSION_COOKIE]}"}
    client.cookies.clear()
    assert (await client.post("/auth/local/sign-out", headers=copy)).status_code == 204
    assert (await client.post("/auth/local/sign-out", headers=copy)).status_code == 204
    rows = (await db.execute(select(LocalEndedSession).execution_options(populate_existing=True))).scalars().all()
    assert len(rows) == 1 and rows[0].expires_at > datetime.now(timezone.utc)  # the dead row went, this session's stays


async def test_a_websocket_with_an_ended_session_is_refused(db):
    owner = await auth.user_for_email(db, local_auth.LOCAL_OWNER_EMAIL)
    value = local_auth.make_session(owner.id)
    cookies = {local_auth.SESSION_COOKIE: value}
    assert (await auth.LOCAL_IDENTITY.cookie_owner(cookies, db)).id == owner.id
    await local_auth.end_session(db, value)
    assert await auth.LOCAL_IDENTITY.cookie_owner(cookies, db) is None  # the one check both HTTP and websockets use


async def test_a_cookie_in_the_shape_from_before_sessions_had_an_id_is_refused(client, db):
    await sign_in(client)
    owner = (await db.execute(select(User))).scalar_one()
    client.cookies.clear()
    text = f"v1.{owner.id.hex}.{int(time.time())}"
    old = f"{text}.{local_auth._sign(TOKEN, text)}"  # rightly signed, but it names no session to end
    assert (await client.get("/me", headers={"Cookie": f"{local_auth.SESSION_COOKIE}={old}"})).status_code == 401



# -- a page on another site cannot use the session (the Origin rule) ---------------------------------

OTHER_SITE = "This request came from another site"


async def test_a_change_from_another_web_origin_is_refused(client):
    await sign_in(client)
    for origin in ("http://evil.example", "http://test.evil.example", "null", "https://test", "http://test:8000"):
        r = await client.post("/me/api-tokens", json={"name": "x"}, headers={"Origin": origin})
        assert r.status_code == 403 and OTHER_SITE in r.json()["detail"], origin


async def test_a_change_from_the_app_itself_is_accepted(client):
    await sign_in(client)
    for origin in ("http://test", "http://TEST", "http://localhost:5199"):  # the address asked, and settings.web_url
        r = await client.post("/me/api-tokens", json={"name": "x"}, headers={"Origin": origin})
        assert r.status_code == 201, origin
    assert (await client.post("/me/api-tokens", json={"name": "x"})).status_code == 201  # no Origin: not a browser


async def test_the_web_address_counts_only_when_the_install_set_it(client, monkeypatch):
    await sign_in(client)
    monkeypatch.setattr(settings, "web_url", local_auth.DEFAULT_WEB_URL)  # SCRUTIFAI_WEB_URL not set
    r = await client.post("/me/api-tokens", json={"name": "x"}, headers={"Origin": local_auth.DEFAULT_WEB_URL})
    assert r.status_code == 403
    monkeypatch.setattr(settings, "web_url", "https://localhost:5199")
    r = await client.post("/me/api-tokens", json={"name": "x"}, headers={"Origin": "http://localhost:5199"})
    assert r.status_code == 403  # the scheme is part of the address


async def test_reading_needs_no_origin_check(client):
    await sign_in(client)
    assert (await client.get("/me", headers={"Origin": "http://evil.example"})).status_code == 200


async def test_the_origin_rule_covers_put_delete_and_the_approve_forms(client, monkeypatch, tmp_path):
    monkeypatch.setattr(settings, "storage_dir", str(tmp_path / "storage"))
    await sign_in(client)
    evil = {"Origin": "http://evil.example"}
    own = {"Origin": "http://test"}
    form = {"user_code": "ABCD-EFGH"}
    asks = [
        ("PUT", "/files/a.txt", {"content": b"x"}),
        ("DELETE", "/files/a.txt", {}),
        ("DELETE", f"/me/api-tokens/{uuid.uuid4()}", {}),
        ("POST", "/oauth/device/approve", {"data": form}),
        ("POST", "/oauth/device/deny", {"data": form}),
        ("POST", "/oauth/authorize/approve", {"data": {"client_id": "x"}}),
    ]
    for method, path, body in asks:
        r = await client.request(method, path, headers=evil, **body)
        assert r.status_code == 403 and OTHER_SITE in r.json()["detail"], (method, path)
        r = await client.request(method, path, headers=own, **body)
        assert r.status_code not in (401, 403), (method, path, r.status_code)


# -- the address asked for (the Host rule, S5) -------------------------------------------------------


@pytest.mark.parametrize(
    "host",
    ["evil.example:8000", "evil.example", "localhost.evil.example", "127.0.0.1.evil.example:80", "", "localhost:8000@evil.example", "a b"],
)
async def test_another_host_name_is_refused_everywhere(client, db, host):
    h = {"Host": host}
    assert (await client.get("/health", headers=h)).status_code == 400
    assert (await client.post("/oauth/device", headers=h, data={"client_name": "Claude Code"})).status_code == 400
    r = await client.get("/auth/local", params={"code": new_code()}, headers=h)
    assert r.status_code == 400 and "set-cookie" not in r.headers
    assert (await client.get("/me", headers={**h, "X-Dev-User": "a@example.com"})).status_code == 400
    assert await users(db) == 0


@pytest.mark.parametrize(
    "host",
    ["localhost", "localhost:8000", "LOCALHOST:8642", "127.0.0.1:8642", "[::1]:8642", "[::1]", "host.docker.internal:8110", "test"],
)
async def test_the_pc_itself_and_the_install_s_own_names_pass(client, host):
    # host.docker.internal is the host of settings.public_url, "test" is in SCRUTIFAI_ALLOWED_HOSTS (tests/conftest.py)
    assert (await client.get("/health", headers={"Host": host})).status_code == 200


async def test_allowed_hosts_names_the_extra_ones(client, monkeypatch):
    h = {"Host": "server:8000"}
    monkeypatch.setattr(settings, "allowed_hosts", "")
    assert (await client.get("/health", headers=h)).status_code == 400
    assert (await client.get("/health", headers={"Host": "test"})).status_code == 400
    monkeypatch.setattr(settings, "allowed_hosts", " server , Other.Name,[fd00::1] ,")
    assert (await client.get("/health", headers=h)).status_code == 200
    assert (await client.get("/health", headers={"Host": "other.name"})).status_code == 200
    assert (await client.get("/health", headers={"Host": "[fd00::1]:8000"})).status_code == 200
    assert (await client.get("/health", headers={"Host": "evil.example"})).status_code == 400


async def test_the_web_and_public_addresses_are_allowed_hosts(client, monkeypatch):
    monkeypatch.setattr(settings, "allowed_hosts", "")
    monkeypatch.setattr(settings, "web_url", "http://my-pc.example:8642")
    monkeypatch.setattr(settings, "public_url", "http://cp.example:8000")
    assert (await client.get("/health", headers={"Host": "my-pc.example:8642"})).status_code == 200
    assert (await client.get("/health", headers={"Host": "cp.example"})).status_code == 200
    assert (await client.get("/health", headers={"Host": "host.docker.internal:8000"})).status_code == 400


def test_allowed_hosts_is_empty_unless_set(monkeypatch):
    monkeypatch.delenv("SCRUTIFAI_ALLOWED_HOSTS", raising=False)  # tests/conftest.py sets it for the suite
    assert Settings(_env_file=None).allowed_hosts == ""
    monkeypatch.setenv("SCRUTIFAI_ALLOWED_HOSTS", "server,worker")
    assert Settings(_env_file=None).allowed_hosts == "server,worker"


async def test_with_an_addon_any_host_name_is_answered(client, monkeypatch):
    monkeypatch.setattr(ext, "loaded", "hosted")
    assert (await client.get("/health", headers={"Host": "app.scrutifai.example"})).status_code == 200


# -- the owner's tokens for agents -------------------------------------------------------------------


async def test_the_owner_makes_an_mcp_token_and_it_works(client, db):
    from core import apitokens

    await sign_in(client)
    made = await client.post("/me/api-tokens", json={"name": "my agent"})
    assert made.status_code == 201 and made.json()["token"].startswith("scr_")
    client.cookies.clear()
    found = await apitokens.user_for_token(db, made.json()["token"])
    assert found is not None and found[0].email == local_auth.LOCAL_OWNER_EMAIL


# -- the dev header (F3) -----------------------------------------------------------------------------


async def test_the_dev_header_and_query_are_refused_on_an_open_install(client, db):
    assert (await client.get("/me", headers={"X-Dev-User": "a@example.com"})).status_code == 401
    assert (await client.get("/me?dev_user=a@example.com")).status_code == 401
    assert (await client.get("/me", headers={"X-Dev-User": local_auth.LOCAL_OWNER_EMAIL})).status_code == 401
    assert await users(db) == 0


async def test_the_dev_header_is_off_unless_the_prototype_setting_is_on(monkeypatch):
    monkeypatch.delenv("SCRUTIFAI_DEV_AUTH")  # tests/conftest.py turns it on for the suite
    assert Settings(_env_file=None).dev_auth is False


async def test_the_dev_header_works_with_the_prototype_setting(client, monkeypatch):
    monkeypatch.setattr(settings, "dev_auth", True)
    monkeypatch.setattr(settings, "local_token", None)  # scripts/proto.ps1 sets no local token
    r = await client.get("/me", headers={"X-Dev-User": "a@example.com"})
    assert r.status_code == 200 and r.json()["email"] == "a@example.com" and r.json()["is_admin"] is False
    assert (await client.get("/me?dev_user=b@example.com")).json()["email"] == "b@example.com"
    # The prototype's own page (vite keeps the browser's Host) and its scripts (no Origin) still change things.
    for headers in ({"X-Dev-User": "a@example.com"}, {"X-Dev-User": "a@example.com", "Origin": "http://test"}):
        assert (await client.post("/me/api-tokens", json={"name": "x"}, headers=headers)).status_code == 201


async def test_the_prototype_cannot_name_itself_the_admin(client, monkeypatch):
    monkeypatch.setattr(settings, "dev_auth", True)
    monkeypatch.setattr(settings, "local_token", None)
    r = await client.get("/me", headers={"X-Dev-User": local_auth.LOCAL_OWNER_EMAIL})
    assert r.status_code == 200 and r.json()["is_admin"] is False


async def test_the_dev_sign_in_with_a_token_set_names_no_admin_and_takes_no_other_site(client, monkeypatch):
    """Both settings on (a prototype that also runs the host helper): the header still signs in, but it cannot name
    the admin, and the query form cannot be used by a page on another site."""
    monkeypatch.setattr(settings, "dev_auth", True)
    r = await client.get("/me", headers={"X-Dev-User": local_auth.LOCAL_OWNER_EMAIL})
    assert r.status_code == 200 and r.json()["is_admin"] is False
    r = await client.post("/me/api-tokens?dev_user=owner@localhost", json={"name": "p"}, headers={"Origin": "http://evil.example"})
    assert r.status_code == 403
    r = await client.post("/me/api-tokens?dev_user=a@example.com", json={"name": "p"}, headers={"Origin": "http://test"})
    assert r.status_code == 201
    await sign_in(client)  # and the owner's own cookie is no admin either while the dev sign-in is on
    assert (await client.get("/me")).json()["is_admin"] is False


# -- websockets --------------------------------------------------------------------------------------


async def _cookie(port: int) -> str:
    async with httpx.AsyncClient(base_url=f"http://127.0.0.1:{port}") as c:
        r = await c.get("/auth/local", params={"code": new_code()})
        assert r.status_code == 303
        return f"{local_auth.SESSION_COOKIE}={c.cookies[local_auth.SESSION_COOKIE]}"


async def _ws_code(url: str, headers: dict, **to) -> int:
    """The close code of a socket the server took and closed, or the HTTP status when it refused the handshake.
    `host` and `port` name where to connect when the address is another name for this PC."""
    try:
        async with connect(url, additional_headers=headers, proxy=None, **to) as ws:
            with pytest.raises(ConnectionClosed) as e:
                await ws.recv()
            return e.value.rcvd.code
    except InvalidStatus as e:
        return e.response.status_code


async def test_a_websocket_is_signed_in_by_the_cookie(db):
    async with ws_server(db) as (port, _):
        cookie = await _cookie(port)
        url = f"ws://127.0.0.1:{port}/runs/{NO_RUN}/events"
        assert await _ws_code(url, {}) == 4401
        assert await _ws_code(url, {"Cookie": cookie}) == 403  # signed in, and there is no such run
        assert await _ws_code(url, {"Cookie": cookie, "Origin": f"http://127.0.0.1:{port}"}) == 403
        assert await _ws_code(url, {"Cookie": cookie, "Origin": "http://localhost:5199"}) == 403  # settings.web_url
        assert await _ws_code(url, {"Cookie": cookie, "Origin": "http://evil.example"}) == 4401
        assert await _ws_code(url, {"Cookie": cookie, "Origin": "null"}) == 4401
        assert await _ws_code(url, {"Cookie": cookie, "Origin": f"https://127.0.0.1:{port}"}) == 4401
        assert await _ws_code(url + "?dev_user=a@example.com", {}) == 4401


async def test_a_websocket_under_another_host_name_is_refused(db):
    async with ws_server(db) as (port, _):
        cookie = await _cookie(port)
        here = {"host": "127.0.0.1", "port": port}  # the name below is only what the Host header says
        path = f"/runs/{NO_RUN}/events"
        evil = f"ws://evil.example:{port}{path}"
        assert await _ws_code(evil, {"Origin": f"http://evil.example:{port}", "Cookie": cookie}, **here) == 403
        assert await _ws_code(evil, {}, **here) == 403  # refused before the app sees it
        assert await _ws_code(f"ws://localhost:{port}{path}", {}, **here) == 4401  # allowed name, nobody signed in
        assert await _ws_code(f"ws://localhost:{port}{path}", {"Cookie": cookie}, **here) == 403  # signed in, no such run


# -- hosted ------------------------------------------------------------------------------------------


class Nobody:
    """An add-on's sign-in that knows nobody: the local cookie must not get past it."""

    async def user_for_request(self, request, db):
        return None

    async def user_for_websocket(self, websocket, db):
        return None

    def may_sign_in(self, user):
        return True

    def is_admin(self, user):
        return False


async def test_with_an_addon_there_is_no_local_sign_in(client, db, monkeypatch):
    await sign_in(client)
    monkeypatch.setattr(ext, "loaded", "hosted")
    monkeypatch.setattr(ext, "identity", Nobody())
    r = await client.get("/auth/local", params={"code": new_code()})
    assert r.status_code == 404 and "set-cookie" not in r.headers
    assert (await client.post("/auth/local/sign-out")).status_code == 404
    assert (await client.get("/me")).status_code == 401  # the cookie made before is worth nothing
    assert auth.is_admin((await db.execute(select(User))).scalar_one()) is False


# -- local_helper (contract C3) ----------------------------------------------------------------------


def _helper_app() -> FastAPI:
    app = FastAPI()

    @app.post("/claim", dependencies=[Depends(local_auth.local_helper)])
    async def claim():
        return {"ok": True}

    return app


async def _claim(headers: dict) -> int:
    async with httpx.AsyncClient(transport=httpx.ASGITransport(app=_helper_app()), base_url="http://test") as c:
        return (await c.post("/claim", headers=headers)).status_code


async def test_local_helper_accepts_the_token_as_a_bearer():
    assert await _claim({"Authorization": f"Bearer {TOKEN}"}) == 200
    assert await _claim({"Authorization": f"bearer {TOKEN}"}) == 200


@pytest.mark.parametrize(
    "headers",
    [
        {},
        {"Authorization": "Bearer wrong"},
        {"Authorization": f"Bearer {TOKEN}x"},
        {"Authorization": TOKEN},
        {"Authorization": f"Basic {TOKEN}"},
        {"Authorization": "Bearer "},
        {"Authorization": "Bearer"},
        {"X-Dev-User": "a@example.com"},
    ],
)
async def test_local_helper_refuses_everything_else(headers):
    assert await _claim(headers) == 401


@pytest.mark.parametrize("unset", [None, "", "  "])
async def test_local_helper_refuses_when_no_token_is_set(monkeypatch, unset):
    monkeypatch.setattr(settings, "local_token", unset)
    assert await _claim({"Authorization": "Bearer "}) == 401
    assert await _claim({"Authorization": "Bearer None"}) == 401
    assert await _claim({}) == 401


# -- the link stays out of the access log ------------------------------------------------------------


def _logged(path: str) -> str:
    record = logging.LogRecord(
        "uvicorn.access", logging.INFO, "", 0, '%s - "%s %s HTTP/%s" %d', ("127.0.0.1:1", "GET", path, "1.1", 303), None
    )
    assert local_auth.HideSignInLink().filter(record) is True
    return record.getMessage()


@pytest.mark.parametrize(
    "path",
    [
        "/auth/local?code=SECRET",
        "/auth/local?token=SECRET",
        "/auth/local/?code=SECRET",
        "//auth/local?code=SECRET",
        "/auth/locals?token=SECRET",
        "/auth/local?x=1&code=SECRET&y=2",
        "/auth/local?CODE=SECRET",
        "/auth/local/sign-out?token=SECRET",
    ],
)
def test_the_access_log_does_not_keep_the_link_s_value(path):
    line = _logged(path)
    assert "SECRET" not in line and "***" in line and "/auth/local" in line


def test_the_access_log_keeps_other_addresses_as_they_are():
    assert "/runs/x/live?token=abc" in _logged("/runs/x/live?token=abc")
    assert "/auth/local/sign-out " in _logged("/auth/local/sign-out")
    assert "/oauth/token?code=abc" in _logged("/oauth/token?code=abc")


@contextlib.asynccontextmanager
async def logging_server():
    """The app under uvicorn with its access log on. Yields the port and the access log's records."""
    from api.main import app

    sock = socket.socket()
    sock.bind(("127.0.0.1", 0))
    port = sock.getsockname()[1]
    srv = uvicorn.Server(uvicorn.Config(app, lifespan="off", log_level="info", timeout_graceful_shutdown=2))
    records: list[logging.LogRecord] = []
    handler = logging.Handler()
    handler.emit = records.append
    access = logging.getLogger("uvicorn.access")
    access.addHandler(handler)
    task = asyncio.create_task(srv.serve(sockets=[sock]))
    while not srv.started:
        await asyncio.sleep(0.01)
    try:
        yield port, records
    finally:
        srv.should_exit = True
        await task
        access.removeHandler(handler)
        for name in ("uvicorn", "uvicorn.error", "uvicorn.access"):
            logging.getLogger(name).setLevel(logging.WARNING)


async def test_the_health_answer_needs_no_session_and_carries_the_server_s_clock():
    """The command-line tool reads the `Date` header of GET /health and builds a code's `exp` from it, because
    Docker's clock can fall behind the PC's."""
    from email.utils import parsedate_to_datetime

    async with logging_server() as (port, _):
        async with httpx.AsyncClient(base_url=f"http://127.0.0.1:{port}") as c:
            r = await c.get("/health")
            assert r.status_code == 200 and r.json() == {"ok": True}
            server_now = int(parsedate_to_datetime(r.headers["date"]).timestamp())
            assert abs(server_now - time.time()) < 5
            code = local_auth.make_sign_in_code(TOKEN, server_now + local_auth.SIGN_IN_SECONDS, secrets.token_hex(16))
            assert local_auth.check_sign_in_code(TOKEN, code, time.time()) is not None


async def test_the_first_code_after_a_start_passes_by_the_server_s_own_clock(monkeypatch):
    """`up` and `open` make the code right after the server answers, from the Date header of GET /health. That
    header is in whole seconds and can be a second old, and the code must still count as made after the start."""
    from email.utils import parsedate_to_datetime

    monkeypatch.setattr(local_auth, "STARTED", time.time())  # the process begins, then it serves
    async with logging_server() as (port, _):
        async with httpx.AsyncClient(base_url=f"http://127.0.0.1:{port}") as c:
            r = await c.get("/health")
            server_now = int(parsedate_to_datetime(r.headers["date"]).timestamp())
            code = local_auth.make_sign_in_code(TOKEN, server_now + local_auth.SIGN_IN_SECONDS, secrets.token_hex(16))
            assert local_auth.take_sign_in_code(code) is True


def test_one_plain_name_in_allowed_hosts_is_read_as_it_is(monkeypatch):
    monkeypatch.setenv("SCRUTIFAI_ALLOWED_HOSTS", "server")  # what the Compose file sets: a name, not JSON
    monkeypatch.setattr(settings, "allowed_hosts", Settings(_env_file=None).allowed_hosts)
    assert "server" in local_auth.allowed_hosts() and "test" not in local_auth.allowed_hosts()


async def test_a_real_request_is_logged_without_the_link_s_value():
    async with logging_server() as (port, records):
        async with httpx.AsyncClient(base_url=f"http://127.0.0.1:{port}") as c:
            for path in ("/auth/local", "/auth/local/", "//auth/local", "/auth/locals"):
                # A whole address: joined to a base, "//auth/local" would name a host called "auth".
                await c.get(httpx.URL(f"http://127.0.0.1:{port}{path}?code=1.SECRETSECRET.x&token=SECRETSECRET"))
            await c.get("/health")
    lines = [r.getMessage() for r in records]
    assert len(lines) >= 5 and any("/health" in line for line in lines)
    assert all("SECRETSECRET" not in line for line in lines), lines
    assert sum("***" in line for line in lines) >= 4
    assert any('"GET //auth/local?code=***&token=*** ' in line for line in lines), lines


# -- the listen address (S2) -------------------------------------------------------------------------


def test_the_server_listens_on_this_pc_only_by_default(monkeypatch):
    from api import __main__ as serve

    for name in ("SCRUTIFAI_LISTEN_HOST", "SCRUTIFAI_LISTEN_PORT", "SCRUTIFAI_LOCAL_TOKEN"):
        monkeypatch.delenv(name, raising=False)
    fresh = Settings(_env_file=None)
    assert fresh.listen_host == "127.0.0.1" and fresh.listen_port == 8000 and fresh.local_token is None
    calls = []
    monkeypatch.setattr(serve.uvicorn, "run", lambda app, **kw: calls.append((app, kw)))
    monkeypatch.setattr(settings, "listen_host", "127.0.0.1")
    monkeypatch.setattr(settings, "listen_port", 8123)
    serve.main()
    assert calls == [("api.main:app", {"host": "127.0.0.1", "port": 8123})]
