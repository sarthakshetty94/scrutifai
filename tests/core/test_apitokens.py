"""Personal API tokens (core/apitokens.py): made, listed, revoked, and looked up by the MCP endpoint."""

import uuid
from datetime import datetime, timedelta, timezone

import pytest

from core import apitokens
from db.models import ApiToken, User


async def _user(db, email="a@example.com", **kw) -> User:
    u = User(id=uuid.uuid4(), email=email, email_verified=True, **kw)
    db.add(u)
    await db.commit()
    return u


def test_new_token_shape_and_hash():
    token, token_hash, last4 = apitokens.new_token()
    assert token.startswith("scr_")
    assert len(token) > 40
    assert token_hash == apitokens.hash_token(token)
    assert token_hash != token and len(token_hash) == 64
    assert last4 == token[-4:]
    assert apitokens.new_token()[0] != token


async def test_create_stores_only_the_hash(db):
    u = await _user(db)
    row, token = await apitokens.create(db, u, "laptop")
    stored = await db.get(ApiToken, row.id)
    assert stored.user_id == u.id
    assert stored.token_hash == apitokens.hash_token(token)
    assert token not in (stored.token_hash, stored.name, stored.last4)
    assert stored.name == "laptop"
    assert stored.expires_at - stored.created_at >= timedelta(days=apitokens.EXPIRY_DAYS) - timedelta(seconds=5)


async def test_lookup_finds_the_owner_and_marks_use(db):
    u = await _user(db)
    row, token = await apitokens.create(db, u, "x")
    found = await apitokens.user_for_token(db, token)
    assert found is not None
    user, tok = found
    assert user.id == u.id and tok.id == row.id
    assert (await db.get(ApiToken, row.id, populate_existing=True)).last_used_at is not None


@pytest.mark.parametrize("token", ["", "scr_nope", "sgw_abc", "Bearer x"])
async def test_unknown_tokens_find_nobody(db, token):
    await _user(db)
    assert await apitokens.user_for_token(db, token) is None


async def test_revoked_token_finds_nobody(db):
    u = await _user(db)
    row, token = await apitokens.create(db, u, "x")
    assert await apitokens.revoke(db, u.id, row.id) is True
    assert await apitokens.user_for_token(db, token) is None


async def test_only_the_owner_can_revoke(db):
    a = await _user(db, "a@example.com")
    b = await _user(db, "b@example.com")
    row, token = await apitokens.create(db, a, "x")
    assert await apitokens.revoke(db, b.id, row.id) is False
    assert await apitokens.user_for_token(db, token) is not None


async def test_expired_token_finds_nobody(db):
    u = await _user(db)
    row, token = await apitokens.create(db, u, "x")
    row.expires_at = datetime.now(timezone.utc) - timedelta(seconds=1)
    await db.commit()
    assert await apitokens.user_for_token(db, token) is None


async def test_closed_account_is_refused(db):
    closed = await _user(db, "c@example.com", closed_at=datetime.now(timezone.utc))
    _, t1 = await apitokens.create(db, closed, "x")
    assert await apitokens.user_for_token(db, t1) is None


async def test_list_shows_live_tokens_newest_first(db):
    u = await _user(db)
    other = await _user(db, "b@example.com")
    first, _ = await apitokens.create(db, u, "one")
    second, _ = await apitokens.create(db, u, "two")
    await apitokens.create(db, other, "theirs")
    gone, _ = await apitokens.create(db, u, "gone")
    await apitokens.revoke(db, u.id, gone.id)
    rows = await apitokens.list_for(db, u.id)
    assert [r.name for r in rows] == ["two", "one"]


async def test_live_token_limit(db):
    u = await _user(db)
    for i in range(apitokens.MAX_LIVE):
        await apitokens.create(db, u, f"t{i}")
    with pytest.raises(apitokens.TooManyTokens):
        await apitokens.create(db, u, "one more")
