"""What the sync and async clients share: settings, request bodies, response checks."""

from __future__ import annotations

import os
from pathlib import Path
from typing import Any, Dict, List, Optional, Tuple, Union

import httpx

from ._errors import ScrutifAIError, error_for

DEFAULT_BASE_URL = "https://app.scrutifai.com"
DEFAULT_TIMEOUT = 90.0  # starting and stopping a computer each wait up to about 50 s on the server
USER_AGENT = "scrutifai-python/0.1.0"

FileInput = Union[str, os.PathLike, bytes]


def resolve_key(api_key: Optional[str]) -> str:
    key = api_key or os.environ.get("SCRUTIFAI_API_KEY") or os.environ.get("SCRUTIFAI_TOKEN")
    if not key:
        raise ScrutifAIError("no API key: pass api_key=... or set SCRUTIFAI_API_KEY (make a token on the Connect page)")
    return key


def resolve_base(base_url: Optional[str]) -> str:
    return (base_url or os.environ.get("SCRUTIFAI_API") or DEFAULT_BASE_URL).rstrip("/")


def headers(api_key: str, extra: Optional[Dict[str, str]] = None) -> Dict[str, str]:
    return {"Authorization": f"Bearer {api_key}", "User-Agent": USER_AGENT, "Accept": "application/json", **(extra or {})}


def check(r: httpx.Response) -> httpx.Response:
    if r.status_code >= 400:
        try:
            body: Any = r.json()
        except ValueError:
            body = r.text
        raise error_for(r.status_code, body)
    return r


def unreachable(e: Exception) -> ScrutifAIError:
    return ScrutifAIError(f"could not reach ScrutifAI: {e}")


def start_body(title: Optional[str], files: Optional[List[str]], hardware: str) -> Dict[str, Any]:
    body: Dict[str, Any] = {"hardware": hardware}
    if title is not None:
        body["title"] = title
    if files:
        body["files"] = list(files)
    return body


def command_body(command: str, timeout_s: Optional[int]) -> Dict[str, Any]:
    body: Dict[str, Any] = {"command": command}
    if timeout_s is not None:
        body["timeout_s"] = timeout_s
    return body


def action_body(name: str, args: Dict[str, Any]) -> Dict[str, Any]:
    return {"action": name, **{k: v for k, v in args.items() if v is not None}}


def upload_payload(file: FileInput, path: Optional[str]) -> Tuple[str, bytes]:
    """The name in the user's Files and the bytes. A local path's own name is the default name."""
    if isinstance(file, bytes):
        if not path:
            raise ScrutifAIError("path is required when uploading bytes, e.g. path='inbox/data.csv'")
        return path, file
    local = Path(file)
    return path or local.name, local.read_bytes()


def team_body(name: Optional[str], workers: Optional[int], extra: Dict[str, Any]) -> Dict[str, Any]:
    body: Dict[str, Any] = dict(extra)
    if name is not None:
        body["name"] = name
    if workers is not None:
        body["workers"] = workers
    return body
