import asyncio
import os
import socket

import boto3
import pytest
from moto.server import ThreadedMotoServer

from core.storage.s3 import S3Storage

MiB = 1024 * 1024
BUCKET = "test-bucket"


def _free_port() -> int:
    with socket.socket() as s:
        s.bind(("127.0.0.1", 0))
        return s.getsockname()[1]


@pytest.fixture(scope="module")
def endpoint():
    for k in ("AWS_ACCESS_KEY_ID", "AWS_SECRET_ACCESS_KEY"):
        os.environ.setdefault(k, "testing")
    port = _free_port()
    server = ThreadedMotoServer(port=port, verbose=False)
    server.start()
    url = f"http://127.0.0.1:{port}"
    boto3.client("s3", endpoint_url=url, region_name="us-east-1", aws_access_key_id="k", aws_secret_access_key="s").create_bucket(Bucket=BUCKET)
    yield url
    server.stop()


@pytest.fixture
def raw(endpoint):
    return boto3.client("s3", endpoint_url=endpoint, region_name="us-east-1", aws_access_key_id="k", aws_secret_access_key="s")


@pytest.fixture
def store(endpoint, raw):
    # isolate each test with a clean bucket
    for page in raw.get_paginator("list_objects_v2").paginate(Bucket=BUCKET):
        for o in page.get("Contents", []):
            raw.delete_object(Bucket=BUCKET, Key=o["Key"])
    return S3Storage(endpoint=endpoint, bucket=BUCKET, access_key="k", secret_key="s", region="us-east-1")


async def _stream(chunks):
    for c in chunks:
        yield c


async def _read(it) -> bytes:
    return b"".join([c async for c in it])


async def test_put_open_roundtrip_multipart(store):
    data = os.urandom(20 * MiB)
    chunks = [data[i : i + MiB] for i in range(0, len(data), MiB)]
    n = await store.put("runs/r1/video.mp4", _stream(chunks))
    assert n == 20 * MiB
    assert await _read(store.open("runs/r1/video.mp4")) == data


async def test_put_empty(store):
    assert await store.put("runs/r1/empty", _stream([])) == 0
    assert await _read(store.open("runs/r1/empty")) == b""


async def test_open_missing(store):
    with pytest.raises(FileNotFoundError):
        await _read(store.open("runs/nope/x"))


async def test_list_paginates(store):
    for i in range(1100):
        await store.put(f"runs/r2/output/f{i:04d}.txt", _stream([b"x" * (i % 5 + 1)]))
    await store.put("runs/r3/output/other.txt", _stream([b"y"]))
    got = await store.list("runs/r2")
    assert len(got) == 1100
    assert dict(got)["runs/r2/output/f0003.txt"] == 4
    assert all(k.startswith("runs/r2/") for k, _ in got)


async def test_delete_prefix(store):
    for i in range(1105):
        await store.put(f"runs/d1/output/f{i}.txt", _stream([b"x"]))
    await store.put("runs/d10/keep.txt", _stream([b"k"]))
    await store.delete_prefix("runs/d1")
    assert await store.list("runs/d1") == []
    assert [k for k, _ in await store.list("runs/d10")] == ["runs/d10/keep.txt"]
    await store.delete_prefix("runs/none")  # no-op


async def test_failed_put_leaves_no_object(store, raw):
    async def bad():
        yield os.urandom(9 * MiB)
        yield os.urandom(9 * MiB)
        raise RuntimeError("boom")

    with pytest.raises(RuntimeError):
        await store.put("runs/f1/video.mp4", bad())
    assert await store.list("runs/f1") == []
    assert raw.list_multipart_uploads(Bucket=BUCKET).get("Uploads", []) == []


@pytest.mark.parametrize("key", ["../x", "runs/../x", "/abs", "a\\b", "runs//x", "", "runs/x\x00", "runs/CON", "runs/a."])
async def test_traversal_rejected(store, key):
    with pytest.raises(ValueError):
        await store.put(key, _stream([b"x"]))
    with pytest.raises(ValueError):
        await _read(store.open(key))
    with pytest.raises(ValueError):
        await store.list(key)
    with pytest.raises(ValueError):
        await store.delete_prefix(key)


async def test_cancelled_put_aborts_multipart(store, raw):
    async def slow():
        yield os.urandom(9 * MiB)
        await asyncio.sleep(3600)
        yield b"x"

    task = asyncio.create_task(store.put("runs/c1/video.mp4", slow()))
    for _ in range(100):
        await asyncio.sleep(0.2)
        if raw.list_multipart_uploads(Bucket=BUCKET).get("Uploads"):
            break
    assert raw.list_multipart_uploads(Bucket=BUCKET).get("Uploads")
    task.cancel()
    with pytest.raises(asyncio.CancelledError):
        await task
    assert await store.list("runs/c1") == []
    assert raw.list_multipart_uploads(Bucket=BUCKET).get("Uploads", []) == []


async def test_open_offsets_across_chunks(store):
    data = os.urandom(2 * MiB + 123)
    key = "runs/r1/video.mp4"
    await store.put(key, _stream([data]))
    assert await _read(store.open(key)) == data
    assert await _read(store.open(key, 2, 5)) == data[2:6]
    assert await _read(store.open(key, 2)) == data[2:]
    assert await _read(store.open(key, 10, MiB + 7)) == data[10 : MiB + 8]


async def test_open_empty_object_without_range(store):
    await store.put("runs/r1/empty", _stream([]))
    assert await _read(store.open("runs/r1/empty", 0, None)) == b""


async def test_copy(store):
    from core.storage.s3 import PART_SIZE

    big = b"x" * (PART_SIZE + 5)  # above the managed copy's multipart threshold
    await store.put("users/u/blobs/b1", _stream([big]))
    assert await store.copy("users/u/blobs/b1", "runs/r/input/x.bin") == len(big)
    assert b"".join([c async for c in store.open("runs/r/input/x.bin")]) == big
    with pytest.raises(FileNotFoundError):
        await store.copy("users/u/blobs/none", "runs/r/input/y.bin")


async def test_upcloud_compatible_headers(store):
    # UpCloud Object Storage rejects boto3's default checksums on PutObject and needs Content-MD5 on DeleteObjects.
    sent = []
    store.client.meta.events.register("before-send.s3.*", lambda request, **_: sent.append(request))
    await store.put("runs/h1/a.txt", _stream([b"abc"]))
    await store.delete_prefix("runs/h1")
    put = next(r for r in sent if r.method == "PUT")
    delete = next(r for r in sent if r.method == "POST" and "delete" in r.url)
    assert not any(h.lower().startswith("x-amz-checksum-") for h in put.headers)
    assert "Content-MD5" in delete.headers
