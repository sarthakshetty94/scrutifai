"""A changed install secret locks everything out (open edition, api/local_auth.py `end_what_an_old_secret_made`).

The owner changes SCRUTIFAI_LOCAL_TOKEN to end every way in. Links and cookies end by themselves (they are signed
with it). API tokens are rows in the database, so the server ends them when it starts with another secret than the
one it started with before. It keeps a fingerprint of the secret for that, never the secret."""

import hashlib
import hmac
import uuid
from datetime import datetime, timedelta, timezone

import pytest
from sqlalchemy import select
from sqlalchemy.ext.asyncio import async_sessionmaker

from api import local_auth
from api import main as api_main
from api.auth import user_for_email
from api.routes.local import HELPER_TOKEN_NAME
from core import apitokens
from core.extensions import ext
from core.settings import settings
from db.models import ApiToken, LocalInstall, OAuthClient, OAuthCode, OAuthDeviceCode

OLD = "t2-old-install-secret-0123456789abcdef"
NEW = "t2-new-install-secret-0123456789abcdef"
NO_TEAM = "00000000-0000-0000-0000-000000000000"  # what the helper asks to see whether its saved token still works


@pytest.fixture(autouse=True)
def _open_install(monkeypatch):
    monkeypatch.setattr(settings, "local_token", OLD)
    monkeypatch.setattr(settings, "dev_auth", False)


async def start(db, monkeypatch, secret: str | None) -> int:
    """What the server does at its start with this secret. Returns how many tokens it ended."""
    monkeypatch.setattr(settings, "local_token", secret)
    return await local_auth.end_what_an_old_secret_made(db)


async def kept(db) -> str | None:
    row = (await db.execute(select(LocalInstall).execution_options(populate_existing=True))).scalar_one_or_none()
    return row.secret_fingerprint if row is not None else None


async def live(db) -> set[str]:
    rows = (await db.execute(select(ApiToken).execution_options(populate_existing=True))).scalars()
    return {r.name for r in rows if r.revoked_at is None}


def test_the_fingerprint_is_not_the_secret_and_not_one_of_its_other_values():
    mark = local_auth.secret_fingerprint(OLD)
    assert mark == local_auth.secret_fingerprint(OLD) and mark != local_auth.secret_fingerprint(NEW)
    assert len(mark) == 64 and OLD not in mark
    # its own label: not the cookie key, not the plain hash, not a link's signature
    assert mark != local_auth.session_key(OLD).hex()
    assert mark != hashlib.sha256(OLD.encode()).hexdigest()
    assert mark != hmac.new(OLD.encode(), b"", hashlib.sha256).hexdigest()
    assert mark == hmac.new(OLD.encode(), b"scrutifai local secret fingerprint", hashlib.sha256).hexdigest()


async def test_the_first_start_keeps_the_fingerprint_and_ends_nothing(db, monkeypatch):
    owner = await user_for_email(db, local_auth.LOCAL_OWNER_EMAIL)
    await apitokens.create(db, owner, "made before the first start")
    assert await kept(db) is None
    assert await start(db, monkeypatch, OLD) == 0
    assert await kept(db) == local_auth.secret_fingerprint(OLD)
    assert await live(db) == {"made before the first start"}


async def test_a_start_with_the_same_secret_ends_nothing(db, monkeypatch):
    owner = await user_for_email(db, local_auth.LOCAL_OWNER_EMAIL)
    await start(db, monkeypatch, OLD)
    await apitokens.create(db, owner, "Claude Code")
    assert await start(db, monkeypatch, OLD) == 0
    assert await start(db, monkeypatch, f"  {OLD}\n") == 0  # the same secret with space around it in the file
    assert await live(db) == {"Claude Code"}


async def test_a_start_with_another_secret_ends_every_token(db, monkeypatch):
    owner = await user_for_email(db, local_auth.LOCAL_OWNER_EMAIL)
    other = await user_for_email(db, "someone@example.com")
    await start(db, monkeypatch, OLD)
    _, connect_token = await apitokens.create(db, owner, "Claude Code")
    await apitokens.create(db, owner, HELPER_TOKEN_NAME)
    await apitokens.create(db, other, "another user's")
    assert await apitokens.user_for_token(db, connect_token) is not None

    assert await start(db, monkeypatch, NEW) == 3
    assert await live(db) == set()
    assert await apitokens.user_for_token(db, connect_token) is None
    assert await kept(db) == local_auth.secret_fingerprint(NEW)

    # the next start with the new secret leaves what was made since
    owner = await user_for_email(db, local_auth.LOCAL_OWNER_EMAIL)  # read again: the refused token rolled the session back
    await apitokens.create(db, owner, "made after the change")
    assert await start(db, monkeypatch, NEW) == 0
    assert await live(db) == {"made after the change"}
    # and going back to the old secret is a change too
    assert await start(db, monkeypatch, OLD) == 1


async def test_a_sign_in_that_was_under_way_gives_no_token_after_the_change(db, monkeypatch):
    """An OAuth code or an approved device code from before the change would become a fresh token."""
    owner = await user_for_email(db, local_auth.LOCAL_OWNER_EMAIL)
    await start(db, monkeypatch, OLD)
    soon = datetime.now(timezone.utc) + timedelta(minutes=5)
    db.add(OAuthClient(id="client-1", name="Some tool", redirect_uris=["http://127.0.0.1:1/cb"]))
    await db.flush()
    db.add(OAuthCode(code_hash="c" * 64, client_id="client-1", user_id=owner.id, redirect_uri="http://127.0.0.1:1/cb", code_challenge="x", expires_at=soon))
    db.add(OAuthCode(code_hash="d" * 64, client_id="client-1", user_id=owner.id, redirect_uri="http://127.0.0.1:1/cb", code_challenge="x", expires_at=soon, used_at=soon))
    db.add(OAuthDeviceCode(device_code_hash="e" * 64, user_code_hash="f" * 64, user_id=owner.id, approved_at=datetime.now(timezone.utc), expires_at=soon))
    await db.commit()

    await start(db, monkeypatch, NEW)
    now = datetime.now(timezone.utc)
    codes = {c.code_hash: c for c in (await db.execute(select(OAuthCode).execution_options(populate_existing=True))).scalars()}
    assert codes["c" * 64].expires_at <= now
    assert codes["d" * 64].expires_at == soon  # a spent code is left as it was
    device = (await db.execute(select(OAuthDeviceCode).execution_options(populate_existing=True))).scalar_one()
    assert device.expires_at <= now


@pytest.mark.parametrize("unset", [None, "", "   ", "x" * 31])
async def test_no_usable_secret_compares_nothing(db, monkeypatch, unset):
    owner = await user_for_email(db, local_auth.LOCAL_OWNER_EMAIL)
    await start(db, monkeypatch, OLD)
    await apitokens.create(db, owner, "Claude Code")
    assert await start(db, monkeypatch, unset) == 0
    assert await kept(db) == local_auth.secret_fingerprint(OLD)  # the one from the last start with a secret
    assert await live(db) == {"Claude Code"}


async def test_the_server_compares_at_its_start_in_the_open_edition_only(db, monkeypatch):
    """The wiring: api.main's lifespan runs the comparison, and not with an add-on loaded."""
    monkeypatch.setattr(api_main, "SessionLocal", async_sessionmaker(db.bind, expire_on_commit=False))
    monkeypatch.setattr(settings, "reaper_enabled", False)
    monkeypatch.setattr(settings, "queue_enabled", False)
    owner = await user_for_email(db, local_auth.LOCAL_OWNER_EMAIL)

    async def restart(secret: str) -> None:
        monkeypatch.setattr(settings, "local_token", secret)
        async with api_main.lifespan(api_main.app):
            pass

    await restart(OLD)
    assert await kept(db) == local_auth.secret_fingerprint(OLD)
    await apitokens.create(db, owner, "Claude Code")

    monkeypatch.setattr(ext, "loaded", "hosted")  # the hosted service: no local secret, nothing to compare
    await restart(NEW)
    assert await kept(db) == local_auth.secret_fingerprint(OLD) and await live(db) == {"Claude Code"}

    monkeypatch.setattr(ext, "loaded", None)
    await restart(NEW)
    assert await kept(db) == local_auth.secret_fingerprint(NEW) and await live(db) == set()


async def test_the_helper_gets_itself_a_fresh_token_after_the_change(client, db, monkeypatch):
    """What cli/src/helper.ts `ensureLocalToken` does at its start: it asks for a team nobody has with its saved
    token (404 while the token works, 401 when it does not) and on 401 asks POST /local/helper/token for a new one."""
    await start(db, monkeypatch, OLD)
    first = await client.post("/local/helper/token", headers={"Authorization": f"Bearer {OLD}"})
    assert first.status_code == 200, first.text
    saved = first.json()["token"]
    assert (await client.get(f"/teams/{NO_TEAM}", headers={"Authorization": f"Bearer {saved}"})).status_code == 404

    assert await start(db, monkeypatch, NEW) == 1
    assert (await client.get(f"/teams/{NO_TEAM}", headers={"Authorization": f"Bearer {saved}"})).status_code == 401
    # the old secret is no longer the helper's sign-in, the new one is
    assert (await client.post("/local/helper/token", headers={"Authorization": f"Bearer {OLD}"})).status_code == 401
    fresh = await client.post("/local/helper/token", headers={"Authorization": f"Bearer {NEW}"})
    assert fresh.status_code == 200, fresh.text
    assert fresh.json()["token"] != saved
    assert (await client.get(f"/teams/{NO_TEAM}", headers={"Authorization": f"Bearer {fresh.json()['token']}"})).status_code == 404
    assert await live(db) == {HELPER_TOKEN_NAME}


def test_the_migration_matches_the_models():
    import importlib.util
    from pathlib import Path

    from db.models import LocalEndedSession

    versions = Path(__file__).resolve().parents[2] / "db" / "alembic" / "versions"
    path = versions / "0056_local_lock_out.py"
    spec = importlib.util.spec_from_file_location("mig0056_local_lock_out", path)
    mig = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(mig)
    assert (mig.revision, mig.down_revision) == ("0056_local_lock_out", "0055_local_requests")
    text = path.read_text(encoding="utf-8")
    for model in (LocalInstall, LocalEndedSession):
        assert f'"{model.__tablename__}"' in text
        for column in model.__table__.columns:
            assert f'sa.Column("{column.name}"' in text, column.name
    # one head: nothing else comes after 0055, and nothing after this one
    after = [p.name for p in versions.glob("*.py") if '"0055_local_requests"' in p.read_text(encoding="utf-8") and p.name != "0055_local_requests.py"]
    assert after == ["0056_local_lock_out.py"]
    assert not [p.name for p in versions.glob("*.py") if 'down_revision = "0056_local_lock_out"' in p.read_text(encoding="utf-8")]
