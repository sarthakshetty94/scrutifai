"""Signed upload links (api/file_links.py `m=put`): Claude Code's own `curl -T` puts a local file into the user's Files
with no login. An upload link cannot download, and a download link cannot upload."""

import time
from urllib.parse import parse_qsl, urlencode

import pytest
from sqlalchemy import select

from api.file_links import signed_url
from core.settings import settings
from db.models import User, UserFile

A = {"X-Dev-User": "a@example.com"}
SECRET = "test-file-link-secret"


@pytest.fixture(autouse=True)
def _settings(monkeypatch, tmp_path):
    monkeypatch.setattr(settings, "dev_auth", True)
    monkeypatch.setattr(settings, "storage_dir", str(tmp_path / "storage"))
    monkeypatch.setattr(settings, "file_link_secret", SECRET)


async def uid_of(client, db):
    await client.get("/files", headers=A)
    return (await db.execute(select(User.id).where(User.email == A["X-Dev-User"]))).scalar_one()


def changed(url: str, **params) -> str:
    base, _, query = url.partition("?")
    return f"{base}?{urlencode({**dict(parse_qsl(query)), **params})}"


async def test_upload_link_puts_a_file_with_no_login(client, db):
    uid = await uid_of(client, db)
    url = signed_url(uid, "/files/inbox/sales.xlsx", ttl_s=900, method="put")
    assert "m=put" in url
    r = await client.put(url, content=b"DATA")
    assert r.status_code == 200, r.text
    row = (await db.execute(select(UserFile).where(UserFile.user_id == uid, UserFile.path == "inbox/sales.xlsx"))).scalar_one()
    assert row.size_bytes == 4


async def test_upload_link_only_for_its_own_path(client, db):
    uid = await uid_of(client, db)
    url = signed_url(uid, "/files/a.txt", method="put")
    other = url.replace("/files/a.txt", "/files/b.txt", 1)
    assert (await client.put(other, content=b"x")).status_code == 401


async def test_upload_link_cannot_download(client, db):
    uid = await uid_of(client, db)
    assert (await client.put("/files/a.txt", content=b"x", headers=A)).status_code == 200
    url = signed_url(uid, "/files/a.txt", method="put")
    assert (await client.get(url)).status_code == 401


async def test_download_link_cannot_upload(client, db):
    uid = await uid_of(client, db)
    url = signed_url(uid, "/files/a.txt")
    assert (await client.put(url, content=b"x")).status_code == 401
    assert (await client.put(changed(url, m="put"), content=b"x")).status_code == 401


async def test_expired_upload_link_is_401(client, db):
    uid = await uid_of(client, db)
    url = signed_url(uid, "/files/a.txt", method="put")
    expired = changed(url, exp=str(int(time.time()) - 1))
    assert (await client.put(expired, content=b"x")).status_code == 401


async def test_put_without_a_link_still_needs_a_login(client, monkeypatch):
    monkeypatch.setattr(settings, "dev_auth", False)
    assert (await client.put("/files/a.txt", content=b"x")).status_code == 401
