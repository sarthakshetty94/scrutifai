import uuid
from typing import AsyncIterator, Protocol


class Storage(Protocol):
    async def put(self, key: str, data: AsyncIterator[bytes]) -> int:
        """Write the stream under key, replacing any existing object. Returns bytes written."""
        ...

    def open(self, key: str, start: int = 0, end: int | None = None) -> AsyncIterator[bytes]:
        """Stream the object's bytes from offset start to end (inclusive, as in HTTP; None means to the end).
        Raises FileNotFoundError if missing."""
        ...

    async def copy(self, src: str, dest: str) -> int:
        """Copy the object at src to dest inside the store, replacing any object at dest, without streaming
        the bytes through this process. Returns the size. Raises FileNotFoundError if src is missing."""
        ...

    async def list(self, prefix: str) -> list[tuple[str, int]]:
        """Return (key, size) for every object whose key is under prefix."""
        ...

    async def delete_prefix(self, prefix: str) -> None:
        """Delete every object under prefix. Missing prefix is a no-op."""
        ...


def output_key(run_id: str, rel: str) -> str:
    return f"runs/{run_id}/output/{rel}"


def live_copy_key(run_id: str, rel: str) -> str:
    """A file of a live run's Save now copy (core.hostproto.SaveFiles), apart from its stop-time outputs."""
    return f"runs/{run_id}/live-copy/{rel}"


def live_copy_prefix(run_id: str) -> str:
    return f"runs/{run_id}/live-copy/"


def input_key(run_id: str, rel: str) -> str:
    return f"runs/{run_id}/input/{rel}"


def preview_key(run_id: str, rel: str) -> str:
    return f"runs/{run_id}/preview/{rel}"


def video_key(run_id: str) -> str:
    return f"runs/{run_id}/video.mp4"


def user_blob_key(user_id: str) -> str:
    return f"users/{user_id}/blobs/{uuid.uuid4().hex}"


# A key part that cannot be a file name on every platform the storage may sit on (Windows in dev).
# Windows silently renames a trailing dot or space and maps reserved device names, so they are refused.
# A lone surrogate has no UTF-8 form, so neither Postgres nor a file system can hold it.
_BAD_CHARS = set('<>:"|?*\\') | {chr(c) for c in range(32)} | {chr(c) for c in range(0xD800, 0xE000)}
_RESERVED = {"CON", "PRN", "AUX", "NUL"} | {f"{d}{i}" for d in ("COM", "LPT") for i in (*"0123456789", "¹", "²", "³")}


def key_part_ok(part: str) -> bool:
    """True if `part` (one `/`-separated segment of a key) is a portable file name."""
    if part in ("", ".", "..") or part.endswith((".", " ")):
        return False
    if any(c in _BAD_CHARS for c in part):
        return False
    return part.split(".", 1)[0].rstrip(" ").upper() not in _RESERVED


def rel_path_ok(path: str) -> bool:
    """True if `path` is a relative path whose every segment passes `key_part_ok`."""
    return bool(path) and not path.startswith("/") and all(key_part_ok(p) for p in path.split("/"))
