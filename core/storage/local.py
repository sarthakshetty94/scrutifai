import asyncio
import os
import shutil
import uuid
from pathlib import Path
from typing import AsyncIterator

from core.storage.base import key_part_ok

CHUNK = 1024 * 1024
TMP_DIR = ".incoming"  # reserved top-level dir for in-flight writes, never listed


def _validate(key: str, *, allow_trailing_slash: bool = False) -> str:
    if not key or "\\" in key or "\x00" in key or key.startswith("/"):
        raise ValueError(f"invalid storage key: {key!r}")
    k = key.rstrip("/") if allow_trailing_slash else key
    parts = k.split("/")
    if parts[0] == TMP_DIR:
        raise ValueError(f"invalid storage key: {key!r}")
    for p in parts:
        if not key_part_ok(p):
            raise ValueError(f"invalid storage key: {key!r}")
    return k


class LocalStorage:
    def __init__(self, root: str | Path):
        self.root = Path(root).resolve()

    def _path(self, key: str, *, prefix: bool = False) -> Path:
        k = _validate(key, allow_trailing_slash=prefix)
        p = (self.root / k).resolve()
        if p != self.root and self.root not in p.parents:
            raise ValueError(f"invalid storage key: {key!r}")
        return p

    async def put(self, key: str, data: AsyncIterator[bytes]) -> int:
        dest = self._path(key)
        tmp = self.root / TMP_DIR / uuid.uuid4().hex
        await asyncio.to_thread(tmp.parent.mkdir, parents=True, exist_ok=True)
        await asyncio.to_thread(dest.parent.mkdir, parents=True, exist_ok=True)
        total = 0
        f = await asyncio.to_thread(open, tmp, "wb")
        try:
            async for chunk in data:
                await asyncio.to_thread(f.write, chunk)
                total += len(chunk)
            await asyncio.to_thread(f.close)
            await asyncio.to_thread(os.replace, tmp, dest)
        except BaseException:
            await asyncio.to_thread(f.close)
            await asyncio.to_thread(tmp.unlink, missing_ok=True)
            raise
        return total

    async def open(self, key: str, start: int = 0, end: int | None = None) -> AsyncIterator[bytes]:
        path = self._path(key)
        f = await asyncio.to_thread(open, path, "rb")
        try:
            if start:
                await asyncio.to_thread(f.seek, start)
            remaining = None if end is None else end - start + 1
            while remaining is None or remaining > 0:
                chunk = await asyncio.to_thread(f.read, CHUNK if remaining is None else min(CHUNK, remaining))
                if not chunk:
                    break
                if remaining is not None:
                    remaining -= len(chunk)
                yield chunk
        finally:
            await asyncio.to_thread(f.close)

    async def list(self, prefix: str) -> list[tuple[str, int]]:
        base = self._path(prefix, prefix=True)
        root = self.root

        def scan() -> list[tuple[str, int]]:
            out: list[tuple[str, int]] = []
            if base.is_file():
                return [(base.relative_to(root).as_posix(), base.stat().st_size)]
            if not base.is_dir():
                return out
            for p in base.rglob("*"):
                if p.is_file():
                    out.append((p.relative_to(root).as_posix(), p.stat().st_size))
            return out

        return await asyncio.to_thread(scan)

    async def copy(self, src: str, dest: str) -> int:
        source, target = self._path(src), self._path(dest)
        tmp = self.root / TMP_DIR / uuid.uuid4().hex

        def cp() -> int:
            if not source.is_file():
                raise FileNotFoundError(src)
            tmp.parent.mkdir(parents=True, exist_ok=True)
            target.parent.mkdir(parents=True, exist_ok=True)
            try:
                shutil.copyfile(source, tmp)
                os.replace(tmp, target)
            except BaseException:
                tmp.unlink(missing_ok=True)
                raise
            return target.stat().st_size

        return await asyncio.to_thread(cp)

    async def delete_prefix(self, prefix: str) -> None:
        base = self._path(prefix, prefix=True)

        def rm() -> None:
            if base.is_dir():
                errors: list[str] = []
                shutil.rmtree(base, onerror=lambda fn, path, exc: errors.append(f"{path}: {exc[1]}"))
                if errors:
                    raise OSError(f"delete_prefix failed for {prefix!r}: " + "; ".join(errors))
            elif base.exists():
                base.unlink()

        await asyncio.to_thread(rm)
