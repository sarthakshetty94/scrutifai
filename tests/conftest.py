import os

os.environ["SCRUTIFAI_REAPER_ENABLED"] = "false"  # tests call reap_once directly
os.environ["SCRUTIFAI_QUEUE_ENABLED"] = "false"  # tests call start_queued directly
os.environ["SCRUTIFAI_DEV_AUTH"] = "true"
os.environ["SCRUTIFAI_ALLOWED_HOSTS"] = "test"  # the `client` fixture asks for http://test (api/local_auth.py, the Host rule)

import httpx
import pytest_asyncio
from sqlalchemy.ext.asyncio import async_sessionmaker, create_async_engine

from core.settings import settings
from db.session import Base, get_db


@pytest_asyncio.fixture
async def db():
    engine = create_async_engine(settings.test_database_url)
    async with engine.begin() as conn:
        await conn.run_sync(Base.metadata.create_all)
    maker = async_sessionmaker(engine, expire_on_commit=False)
    async with maker() as session:
        yield session
    await engine.dispose()
    engine = create_async_engine(settings.test_database_url)
    async with engine.begin() as conn:
        await conn.run_sync(Base.metadata.drop_all)
    await engine.dispose()


@pytest_asyncio.fixture
async def client(db):
    from api.main import app

    async def _get_db():
        yield db

    app.dependency_overrides[get_db] = _get_db
    transport = httpx.ASGITransport(app=app)
    async with httpx.AsyncClient(transport=transport, base_url="http://test") as c:
        yield c
    app.dependency_overrides.clear()
