"""Typed results of the /v1 API. Each keeps the whole JSON in `data`, so fields the API adds later are there too."""

from __future__ import annotations

import base64
from dataclasses import dataclass, field
from typing import Any, Dict, List, Optional


STOPPED = ("rating_pending", "done", "failed")  # a computer in any other status is still on or saving


@dataclass
class CommandResult:
    exit_code: Optional[int]
    output: str
    timed_out: bool

    @property
    def ok(self) -> bool:
        return self.exit_code == 0 and not self.timed_out

    @classmethod
    def from_json(cls, d: Dict[str, Any]) -> "CommandResult":
        return cls(exit_code=d.get("exit_code"), output=d.get("output", ""), timed_out=bool(d.get("timed_out")))


@dataclass
class Image:
    mime_type: str
    data: str  # base64

    def bytes(self) -> bytes:
        return base64.b64decode(self.data)


@dataclass
class ActionResult:
    text: str
    images: List[Image]

    @classmethod
    def from_json(cls, d: Dict[str, Any]) -> "ActionResult":
        images = [Image(mime_type=i.get("mime_type", "image/jpeg"), data=i.get("data", "")) for i in d.get("images", [])]
        return cls(text=d.get("text", ""), images=images)


@dataclass
class Output:
    path: str
    size_bytes: Optional[int]
    url: str
    curl: str

    @classmethod
    def from_json(cls, d: Dict[str, Any]) -> "Output":
        return cls(path=d["path"], size_bytes=d.get("size_bytes"), url=d["url"], curl=d.get("curl", ""))


@dataclass
class Outputs:
    run_id: str
    status: str
    outputs: List[Output]
    note: Optional[str] = None

    @property
    def stopped(self) -> bool:
        return self.status in STOPPED

    @classmethod
    def from_json(cls, d: Dict[str, Any]) -> "Outputs":
        return cls(
            run_id=d["run_id"], status=d["status"], outputs=[Output.from_json(o) for o in d.get("outputs", [])],
            note=d.get("note"),
        )


@dataclass
class UploadResult:
    path: str
    size_bytes: int
    computer_path: str

    @classmethod
    def from_json(cls, d: Dict[str, Any]) -> "UploadResult":
        return cls(path=d["path"], size_bytes=d["size_bytes"], computer_path=d["computer_path"])


@dataclass
class TeamSummary:
    id: str
    name: str
    created_at: Optional[str]
    stopped_at: Optional[str]
    watch_url: str
    members: int
    live: bool

    @classmethod
    def from_json(cls, d: Dict[str, Any]) -> "TeamSummary":
        return cls(
            id=d["id"], name=d["name"], created_at=d.get("created_at"), stopped_at=d.get("stopped_at"),
            watch_url=d["watch_url"], members=d.get("members", 0), live=bool(d.get("live")),
        )


@dataclass
class ComputerInfo:
    """What the API says about a computer."""

    run_id: str
    status: str
    watch_url: str
    title: Optional[str] = None
    team_id: Optional[str] = None
    data: Dict[str, Any] = field(default_factory=dict)

    @classmethod
    def from_json(cls, d: Dict[str, Any]) -> "ComputerInfo":
        return cls(
            run_id=d["run_id"], status=d.get("status", ""), watch_url=d.get("watch_url", ""), title=d.get("title"),
            team_id=d.get("team_id"), data=dict(d),
        )
