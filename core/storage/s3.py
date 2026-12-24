import base64
import hashlib
from typing import AsyncIterator

import anyio.to_thread
import boto3
from botocore.config import Config
from botocore.exceptions import ClientError

from core.storage.base import key_part_ok

PART_SIZE = 8 * 1024 * 1024
CHUNK = 1024 * 1024
DELETE_BATCH = 1000


def _validate(key: str, *, prefix: bool = False) -> str:
    if not key or "\\" in key or "\x00" in key or key.startswith("/"):
        raise ValueError(f"invalid storage key: {key!r}")
    k = key.rstrip("/") if prefix else key
    if not k or not all(key_part_ok(p) for p in k.split("/")):
        raise ValueError(f"invalid storage key: {key!r}")
    return k


def _add_content_md5(params, **_) -> None:
    """UpCloud Object Storage refuses DeleteObjects without Content-MD5, which boto3 1.36+ no longer sends."""
    body = params["body"]
    body = body.encode() if isinstance(body, str) else body
    params["headers"]["Content-MD5"] = base64.b64encode(hashlib.md5(body).digest()).decode()


def _run(fn, *args, **kwargs):
    return anyio.to_thread.run_sync(lambda: fn(*args, **kwargs))


class S3Storage:
    def __init__(self, *, endpoint: str | None, bucket: str, access_key: str | None, secret_key: str | None, region: str = "auto"):
        self.bucket = bucket
        self.client = boto3.client(
            "s3",
            endpoint_url=endpoint,
            aws_access_key_id=access_key,
            aws_secret_access_key=secret_key,
            region_name=region,
            # boto3 1.36+ adds checksums by default; UpCloud rejects them (XAmzContentSHA256Mismatch), so only when required.
            config=Config(
                retries={"max_attempts": 3},
                s3={"addressing_style": "path"},
                request_checksum_calculation="when_required",
                response_checksum_validation="when_required",
            ),
        )
        self.client.meta.events.register("before-call.s3.DeleteObjects", _add_content_md5)

    async def put(self, key: str, data: AsyncIterator[bytes]) -> int:
        _validate(key)
        c, b = self.client, self.bucket
        total = 0
        buf = bytearray()
        upload_id: str | None = None
        parts: list[dict] = []

        async def send_part(body: bytes) -> None:
            n = len(parts) + 1
            r = await _run(c.upload_part, Bucket=b, Key=key, UploadId=upload_id, PartNumber=n, Body=body)
            parts.append({"ETag": r["ETag"], "PartNumber": n})

        try:
            async for chunk in data:
                total += len(chunk)
                buf += chunk
                while len(buf) >= PART_SIZE:
                    if upload_id is None:
                        upload_id = (await _run(c.create_multipart_upload, Bucket=b, Key=key))["UploadId"]
                    body = bytes(buf[:PART_SIZE])
                    del buf[:PART_SIZE]
                    await send_part(body)
            if upload_id is None:
                await _run(c.put_object, Bucket=b, Key=key, Body=bytes(buf))
            else:
                if buf:
                    await send_part(bytes(buf))
                await _run(c.complete_multipart_upload, Bucket=b, Key=key, UploadId=upload_id, MultipartUpload={"Parts": parts})
        except BaseException:
            if upload_id is not None:
                with anyio.CancelScope(shield=True):
                    try:
                        await anyio.to_thread.run_sync(lambda: c.abort_multipart_upload(Bucket=b, Key=key, UploadId=upload_id))
                    except Exception:
                        pass
            raise
        return total

    async def open(self, key: str, start: int = 0, end: int | None = None) -> AsyncIterator[bytes]:
        _validate(key)
        # No Range for a whole read: "bytes=0-" is an error on an empty object.
        extra = {"Range": f"bytes={start}-{'' if end is None else end}"} if start > 0 or end is not None else {}
        try:
            resp = await _run(self.client.get_object, Bucket=self.bucket, Key=key, **extra)
        except ClientError as e:
            if e.response.get("Error", {}).get("Code") in ("NoSuchKey", "404"):
                raise FileNotFoundError(key) from e
            raise
        body = resp["Body"]
        try:
            while True:
                chunk = await _run(body.read, CHUNK)
                if not chunk:
                    break
                yield chunk
        finally:
            await _run(body.close)

    def _list_sync(self, prefix: str) -> list[tuple[str, int]]:
        k = _validate(prefix, prefix=True)
        out: list[tuple[str, int]] = []
        for p in (k + "/", k):
            for page in self.client.get_paginator("list_objects_v2").paginate(Bucket=self.bucket, Prefix=p):
                for o in page.get("Contents", []):
                    # exact-key pass only accepts the object whose key equals k
                    if p == k and o["Key"] != k:
                        continue
                    out.append((o["Key"], o["Size"]))
        return out

    async def list(self, prefix: str) -> list[tuple[str, int]]:
        return await anyio.to_thread.run_sync(self._list_sync, prefix)

    def _copy_sync(self, src: str, dest: str) -> int:
        _validate(src)
        _validate(dest)
        try:
            size = self.client.head_object(Bucket=self.bucket, Key=src)["ContentLength"]
        except ClientError as e:
            if e.response.get("Error", {}).get("Code") in ("NoSuchKey", "404"):
                raise FileNotFoundError(src) from e
            raise
        # The managed copy runs inside the store, as multipart copy above 8 MB, so no size limit applies.
        self.client.copy({"Bucket": self.bucket, "Key": src}, self.bucket, dest)
        return size

    async def copy(self, src: str, dest: str) -> int:
        return await anyio.to_thread.run_sync(self._copy_sync, src, dest)

    def _delete_sync(self, prefix: str) -> None:
        keys = [k for k, _ in self._list_sync(prefix)]
        for i in range(0, len(keys), DELETE_BATCH):
            r = self.client.delete_objects(
                Bucket=self.bucket,
                Delete={"Objects": [{"Key": k} for k in keys[i : i + DELETE_BATCH]], "Quiet": True},
            )
            if r.get("Errors"):
                raise OSError(f"delete_prefix failed for {prefix!r}: {r['Errors']}")

    async def delete_prefix(self, prefix: str) -> None:
        await anyio.to_thread.run_sync(self._delete_sync, prefix)
