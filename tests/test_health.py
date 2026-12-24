from core.settings import settings


async def test_health(client, monkeypatch):
    monkeypatch.setattr(settings, "dev_auth", False)
    r = await client.get("/health")
    assert r.status_code == 200
    assert r.json() == {"ok": True}

