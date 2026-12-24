"""The asyncio client: the same calls as the sync client (`_client.py`), awaited."""

from __future__ import annotations

import webbrowser
from pathlib import Path
from typing import Any, Dict, List, Optional, Union

import httpx

from . import _shared as s
from ._errors import ScrutifAIError
from ._models import ActionResult, CommandResult, ComputerInfo, Output, Outputs, TeamSummary, UploadResult


class AsyncScrutifAI:
    """The asyncio ScrutifAI client.

    >>> async with AsyncScrutifAI() as client:
    ...     async with await client.computers.start() as pc:
    ...         print((await pc.run("uname -a")).output)
    """

    def __init__(
        self,
        api_key: Optional[str] = None,
        *,
        base_url: Optional[str] = None,
        timeout: float = s.DEFAULT_TIMEOUT,
        http_client: Optional[httpx.AsyncClient] = None,
    ):
        self._api_key = s.resolve_key(api_key)
        self.base_url = s.resolve_base(base_url)
        self._own_http = http_client is None
        self._http = http_client or httpx.AsyncClient(timeout=timeout)
        self.computers = AsyncComputers(self)
        self.teams = AsyncTeams(self)

    async def _request(self, method: str, path: str, *, headers: Optional[Dict[str, str]] = None, **kwargs: Any) -> httpx.Response:
        try:
            r = await self._http.request(method, self.base_url + path, headers=s.headers(self._api_key, headers), **kwargs)
        except httpx.HTTPError as e:
            raise s.unreachable(e) from e
        return s.check(r)

    async def _json(self, method: str, path: str, **kwargs: Any) -> Any:
        return (await self._request(method, path, **kwargs)).json()

    async def close(self) -> None:
        if self._own_http:
            await self._http.aclose()

    async def __aenter__(self) -> "AsyncScrutifAI":
        return self

    async def __aexit__(self, *exc: Any) -> None:
        await self.close()


class AsyncComputers:
    def __init__(self, client: AsyncScrutifAI):
        self._c = client

    async def start(self, *, title: Optional[str] = None, files: Optional[List[str]] = None, hardware: str = "cpu") -> "AsyncComputer":
        data = await self._c._json("POST", "/v1/computers", json=s.start_body(title, files, hardware))
        return AsyncComputer(self._c, ComputerInfo.from_json(data))

    async def list(self) -> List["AsyncComputer"]:
        data = await self._c._json("GET", "/v1/computers")
        return [AsyncComputer(self._c, ComputerInfo.from_json(d)) for d in data.get("computers", [])]

    async def get(self, computer_id: str) -> "AsyncComputer":
        return AsyncComputer(self._c, ComputerInfo.from_json(await self._c._json("GET", f"/v1/computers/{computer_id}")))


class AsyncComputer:
    def __init__(self, client: AsyncScrutifAI, info: ComputerInfo):
        self._c = client
        self.info = info

    @property
    def id(self) -> str:
        return self.info.run_id

    @property
    def status(self) -> str:
        return self.info.status

    @property
    def watch_url(self) -> str:
        return self.info.watch_url

    @property
    def team_id(self) -> Optional[str]:
        return self.info.team_id

    def __repr__(self) -> str:
        return f"<AsyncComputer {self.id} {self.status}>"

    def _path(self, tail: str = "") -> str:
        return f"/v1/computers/{self.id}{tail}"

    async def refresh(self) -> "AsyncComputer":
        self.info = ComputerInfo.from_json(await self._c._json("GET", self._path()))
        return self

    async def run(self, command: str, *, timeout_s: Optional[int] = None) -> CommandResult:
        return CommandResult.from_json(await self._c._json("POST", self._path("/command"), json=s.command_body(command, timeout_s)))

    async def action(self, name: str, **args: Any) -> ActionResult:
        return ActionResult.from_json(await self._c._json("POST", self._path("/actions"), json=s.action_body(name, args)))

    async def click(self, x: int, y: int, *, button: Optional[str] = None, clicks: Optional[int] = None) -> ActionResult:
        return await self.action("click", x=x, y=y, button=button, clicks=clicks)

    async def move(self, x: int, y: int) -> ActionResult:
        return await self.action("move", x=x, y=y)

    async def drag(self, from_x: int, from_y: int, to_x: int, to_y: int) -> ActionResult:
        return await self.action("drag", from_x=from_x, from_y=from_y, to_x=to_x, to_y=to_y)

    async def scroll(self, x: int, y: int, direction: str = "down", amount: Optional[int] = None) -> ActionResult:
        return await self.action("scroll", x=x, y=y, direction=direction, amount=amount)

    async def type(self, text: str, *, paste: Optional[bool] = None) -> ActionResult:
        return await self.action("type", text=text, paste=paste)

    async def key(self, keys: str, *, repeat: Optional[int] = None) -> ActionResult:
        return await self.action("key", keys=keys, repeat=repeat)

    async def batch(self, steps: List[Dict[str, Any]]) -> ActionResult:
        return await self.action("batch", steps=steps)

    async def screenshot(self) -> bytes:
        return (await self._c._request("GET", self._path("/screenshot"), headers={"Accept": "image/*"})).content

    async def save_screenshot(self, dest: Union[str, Path]) -> Path:
        out = Path(dest)
        out.write_bytes(await self.screenshot())
        return out

    async def upload(self, file: s.FileInput, path: Optional[str] = None) -> UploadResult:
        name, data = s.upload_payload(file, path)
        r = await self._c._request(
            "POST", self._path("/files"), params={"path": name}, content=data,
            headers={"Content-Type": "application/octet-stream"},
        )
        return UploadResult.from_json(r.json())

    async def outputs(self) -> Outputs:
        return Outputs.from_json(await self._c._json("GET", self._path("/outputs")))

    async def stop(self) -> Outputs:
        out = Outputs.from_json(await self._c._json("POST", self._path("/stop")))
        self.info.status = out.status
        return out

    async def download(self, output: Union[Output, str], dest: Union[str, Path, None] = None) -> Path:
        if isinstance(output, str):
            found = next((o for o in (await self.outputs()).outputs if o.path == output), None)
            if found is None:
                raise ScrutifAIError(f"no output {output!r}")
            output = found
        try:
            r = await self._c._http.get(output.url)  # a signed link: no token needed
        except httpx.HTTPError as e:
            raise s.unreachable(e) from e
        s.check(r)
        out = Path(dest) if dest is not None else Path(output.path.rsplit("/", 1)[-1])
        out.write_bytes(r.content)
        return out

    def open(self) -> bool:
        return webbrowser.open(self.watch_url)

    async def __aenter__(self) -> "AsyncComputer":
        return self

    async def __aexit__(self, *exc: Any) -> None:
        await self.stop()


class AsyncTeams:
    def __init__(self, client: AsyncScrutifAI):
        self._c = client

    async def create(self, name: Optional[str] = None, *, workers: Optional[int] = None, **extra: Any) -> "AsyncTeam":
        return AsyncTeam(self._c, await self._c._json("POST", "/v1/teams", json=s.team_body(name, workers, extra)))

    async def list(self) -> List[TeamSummary]:
        return [TeamSummary.from_json(t) for t in (await self._c._json("GET", "/v1/teams")).get("teams", [])]

    async def get(self, team_id: str) -> "AsyncTeam":
        return AsyncTeam(self._c, await self._c._json("GET", f"/v1/teams/{team_id}"))


class AsyncTeam:
    def __init__(self, client: AsyncScrutifAI, data: Dict[str, Any]):
        self._c = client
        self.data = data

    @property
    def id(self) -> str:
        return self.data["id"]

    @property
    def name(self) -> str:
        return self.data.get("name", "")

    @property
    def watch_url(self) -> Optional[str]:
        return self.data.get("watch_url") or self.data.get("url")

    @property
    def members(self) -> List[Dict[str, Any]]:
        return list(self.data.get("members", []))

    def __repr__(self) -> str:
        return f"<AsyncTeam {self.id} {self.name!r}>"

    async def refresh(self) -> "AsyncTeam":
        keep = {k: self.data[k] for k in ("url", "watch_url") if k in self.data}
        self.data = {**keep, **(await self._c._json("GET", f"/v1/teams/{self.id}"))}
        return self

    async def computer(self, label: str) -> AsyncComputer:
        member = next((m for m in self.members if str(m.get("label", "")).lower() == label.lower()), None)
        if member is None:
            raise ScrutifAIError(f"no member {label!r}: the team is {', '.join(m.get('label', '?') for m in self.members)}")
        return await self._c.computers.get(member["run_id"])

    async def post(self, text: str) -> Dict[str, Any]:
        return await self._c._json("POST", f"/v1/teams/{self.id}/messages", json={"text": text})

    async def stop(self) -> Dict[str, Any]:
        return await self._c._json("POST", f"/v1/teams/{self.id}/stop")

    def open(self) -> bool:
        return bool(self.watch_url) and webbrowser.open(self.watch_url)
