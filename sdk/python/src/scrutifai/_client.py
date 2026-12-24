"""The synchronous client."""

from __future__ import annotations

import webbrowser
from pathlib import Path
from typing import Any, Dict, List, Optional, Union

import httpx

from . import _shared as s
from ._errors import ScrutifAIError
from ._models import ActionResult, CommandResult, ComputerInfo, Output, Outputs, TeamSummary, UploadResult


class ScrutifAI:
    """A ScrutifAI API client.

    >>> client = ScrutifAI()                      # SCRUTIFAI_API_KEY from the environment
    >>> with client.computers.start() as pc:     # stopped when the block ends
    ...     print(pc.watch_url)
    ...     print(pc.run("python3 --version").output)
    """

    def __init__(
        self,
        api_key: Optional[str] = None,
        *,
        base_url: Optional[str] = None,
        timeout: float = s.DEFAULT_TIMEOUT,
        http_client: Optional[httpx.Client] = None,
    ):
        self._api_key = s.resolve_key(api_key)
        self.base_url = s.resolve_base(base_url)
        self._own_http = http_client is None
        self._http = http_client or httpx.Client(timeout=timeout)
        self.computers = Computers(self)
        self.teams = Teams(self)

    def _request(self, method: str, path: str, *, headers: Optional[Dict[str, str]] = None, **kwargs: Any) -> httpx.Response:
        try:
            r = self._http.request(method, self.base_url + path, headers=s.headers(self._api_key, headers), **kwargs)
        except httpx.HTTPError as e:
            raise s.unreachable(e) from e
        return s.check(r)

    def _json(self, method: str, path: str, **kwargs: Any) -> Any:
        return self._request(method, path, **kwargs).json()

    def close(self) -> None:
        if self._own_http:
            self._http.close()

    def __enter__(self) -> "ScrutifAI":
        return self

    def __exit__(self, *exc: Any) -> None:
        self.close()


class Computers:
    def __init__(self, client: ScrutifAI):
        self._c = client

    def start(self, *, title: Optional[str] = None, files: Optional[List[str]] = None, hardware: str = "cpu") -> "Computer":
        """Start a computer. `files` are paths in your ScrutifAI Files; they land in /home/agent/files."""
        data = self._c._json("POST", "/v1/computers", json=s.start_body(title, files, hardware))
        return Computer(self._c, ComputerInfo.from_json(data))

    def list(self) -> List["Computer"]:
        """Your computers that are still on."""
        data = self._c._json("GET", "/v1/computers")
        return [Computer(self._c, ComputerInfo.from_json(d)) for d in data.get("computers", [])]

    def get(self, computer_id: str) -> "Computer":
        return Computer(self._c, ComputerInfo.from_json(self._c._json("GET", f"/v1/computers/{computer_id}")))


class Computer:
    """One computer. Use it in a `with` block to stop it at the end."""

    def __init__(self, client: ScrutifAI, info: ComputerInfo):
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
        return f"<Computer {self.id} {self.status}>"

    def _path(self, tail: str = "") -> str:
        return f"/v1/computers/{self.id}{tail}"

    def refresh(self) -> "Computer":
        self.info = ComputerInfo.from_json(self._c._json("GET", self._path()))
        return self

    def run(self, command: str, *, timeout_s: Optional[int] = None) -> CommandResult:
        """Run a bash command in /home/agent. A failing command is not an error: check `exit_code`."""
        return CommandResult.from_json(self._c._json("POST", self._path("/command"), json=s.command_body(command, timeout_s)))

    def action(self, name: str, **args: Any) -> ActionResult:
        """Any desktop action by name (click, type, key, scroll, drag, batch, zoom, elements, open_app, wait_for, ...)."""
        return ActionResult.from_json(self._c._json("POST", self._path("/actions"), json=s.action_body(name, args)))

    def click(self, x: int, y: int, *, button: Optional[str] = None, clicks: Optional[int] = None) -> ActionResult:
        return self.action("click", x=x, y=y, button=button, clicks=clicks)

    def move(self, x: int, y: int) -> ActionResult:
        return self.action("move", x=x, y=y)

    def drag(self, from_x: int, from_y: int, to_x: int, to_y: int) -> ActionResult:
        return self.action("drag", from_x=from_x, from_y=from_y, to_x=to_x, to_y=to_y)

    def scroll(self, x: int, y: int, direction: str = "down", amount: Optional[int] = None) -> ActionResult:
        return self.action("scroll", x=x, y=y, direction=direction, amount=amount)

    def type(self, text: str, *, paste: Optional[bool] = None) -> ActionResult:
        return self.action("type", text=text, paste=paste)

    def key(self, keys: str, *, repeat: Optional[int] = None) -> ActionResult:
        return self.action("key", keys=keys, repeat=repeat)

    def batch(self, steps: List[Dict[str, Any]]) -> ActionResult:
        """Several actions in a row, one screenshot at the end: [{"action": "click", "x": 1, "y": 2}, ...]."""
        return self.action("batch", steps=steps)

    def screenshot(self) -> bytes:
        """The whole screen as image bytes (JPEG)."""
        return self._c._request("GET", self._path("/screenshot"), headers={"Accept": "image/*"}).content

    def save_screenshot(self, dest: Union[str, Path]) -> Path:
        out = Path(dest)
        out.write_bytes(self.screenshot())
        return out

    def upload(self, file: s.FileInput, path: Optional[str] = None) -> UploadResult:
        """Put a local file (or bytes) on the computer, in /home/agent/files/<path>. Also saved in your Files."""
        name, data = s.upload_payload(file, path)
        r = self._c._request(
            "POST", self._path("/files"), params={"path": name}, content=data,
            headers={"Content-Type": "application/octet-stream"},
        )
        return UploadResult.from_json(r.json())

    def outputs(self) -> Outputs:
        """The files saved from /home/agent/output, once the computer has stopped."""
        return Outputs.from_json(self._c._json("GET", self._path("/outputs")))

    def stop(self) -> Outputs:
        """Stop the computer and save its outputs. If `status` is still `finishing`, call outputs() again later."""
        out = Outputs.from_json(self._c._json("POST", self._path("/stop")))
        self.info.status = out.status
        return out

    def download(self, output: Union[Output, str], dest: Union[str, Path, None] = None) -> Path:
        """Download one output (an Output from outputs()/stop(), or its path) to `dest` (default: its file name)."""
        if isinstance(output, str):
            found = next((o for o in self.outputs().outputs if o.path == output), None)
            if found is None:
                raise ScrutifAIError(f"no output {output!r}")
            output = found
        try:
            r = self._c._http.get(output.url)  # a signed link: no token needed
        except httpx.HTTPError as e:
            raise s.unreachable(e) from e
        s.check(r)
        out = Path(dest) if dest is not None else Path(output.path.rsplit("/", 1)[-1])
        out.write_bytes(r.content)
        return out

    def open(self) -> bool:
        """Open the watch page in the browser."""
        return webbrowser.open(self.watch_url)

    def __enter__(self) -> "Computer":
        return self

    def __exit__(self, *exc: Any) -> None:
        self.stop()


class Teams:
    def __init__(self, client: ScrutifAI):
        self._c = client

    def create(self, name: Optional[str] = None, *, workers: Optional[int] = None, **extra: Any) -> "Team":
        """Start a team: a Lead computer and workers. Extra fields (e.g. `task`, `models`) go to the API as given."""
        return Team(self._c, self._c._json("POST", "/v1/teams", json=s.team_body(name, workers, extra)))

    def list(self) -> List[TeamSummary]:
        return [TeamSummary.from_json(t) for t in self._c._json("GET", "/v1/teams").get("teams", [])]

    def get(self, team_id: str) -> "Team":
        return Team(self._c, self._c._json("GET", f"/v1/teams/{team_id}"))


class Team:
    """A team. `data` is the API's latest answer about it (the feed after refresh())."""

    def __init__(self, client: ScrutifAI, data: Dict[str, Any]):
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
        return f"<Team {self.id} {self.name!r}>"

    def refresh(self) -> "Team":
        keep = {k: self.data[k] for k in ("url", "watch_url") if k in self.data}
        self.data = {**keep, **self._c._json("GET", f"/v1/teams/{self.id}")}
        return self

    def computer(self, label: str) -> Computer:
        """A member's computer by label (Lead, W1, ...)."""
        member = next((m for m in self.members if str(m.get("label", "")).lower() == label.lower()), None)
        if member is None:
            raise ScrutifAIError(f"no member {label!r}: the team is {', '.join(m.get('label', '?') for m in self.members)}")
        return self._c.computers.get(member["run_id"])

    def post(self, text: str) -> Dict[str, Any]:
        """Write in #team. Every member's agent gets it as your instruction."""
        return self._c._json("POST", f"/v1/teams/{self.id}/messages", json={"text": text})

    def stop(self) -> Dict[str, Any]:
        return self._c._json("POST", f"/v1/teams/{self.id}/stop")

    def open(self) -> bool:
        return bool(self.watch_url) and webbrowser.open(self.watch_url)
