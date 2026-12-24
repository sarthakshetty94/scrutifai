"""A mock /v1 server for the SDK tests: canned answers by method and path, every request recorded."""

from __future__ import annotations

import base64
import json
import re

import httpx

RID = "11111111-2222-3333-4444-555555555555"
TID = "99999999-8888-7777-6666-555555555555"
BASE = "http://api.test"
WATCH = f"http://web.test/runs/{RID}"
OUT_URL = f"http://web.test/runs/{RID}/files/output/report.xlsx?sig=abc"
SHOT = b"\xff\xd8JPEG"

COMPUTER = {"run_id": RID, "status": "running", "watch_url": WATCH, "note": "Ready.", "team_id": TID, "files_dir": "/home/agent/files"}
OUTPUTS = {
    "run_id": RID, "status": "rating_pending",
    "outputs": [{"path": "report.xlsx", "size_bytes": 4, "url": OUT_URL, "curl": "curl ..."}], "note": None,
}
TEAM = {"id": TID, "name": "Grants", "url": f"http://web.test/teams/{TID}", "members": [
    {"label": "Lead", "role": "lead", "run_id": RID, "status": "queued"},
]}
FEED = {"id": TID, "name": "Grants", "created_at": "2026-12-19T10:00:00+00:00", "stopped_at": None,
        "members": [{"label": "Lead", "role": "lead", "run_id": RID, "status": "running"}], "pins": [], "messages": []}


class FakeAPI:
    def __init__(self):
        self.requests: list[httpx.Request] = []
        self.overrides: dict[tuple[str, str], httpx.Response] = {}

    def json_of(self, i: int = -1):
        return json.loads(self.requests[i].content)

    def __call__(self, request: httpx.Request) -> httpx.Response:
        self.requests.append(request)
        key = (request.method, request.url.path)
        if key in self.overrides:
            return self.overrides[key]
        if request.url.host == "web.test":
            if "authorization" in request.headers:
                return httpx.Response(400, json={"detail": "token sent to a signed link"})
            return httpx.Response(200, content=b"XLSX")
        if request.headers.get("authorization") != "Bearer scr_test":
            return httpx.Response(401, json={"detail": "a valid ScrutifAI API token is required"})
        m, p = key
        c = f"/v1/computers/{RID}"
        if (m, p) == ("POST", "/v1/computers"):
            return httpx.Response(201, json=COMPUTER)
        if (m, p) == ("GET", "/v1/computers"):
            return httpx.Response(200, json={"computers": [COMPUTER]})
        if (m, p) == ("GET", c):
            return httpx.Response(200, json=COMPUTER)
        if (m, p) == ("POST", c + "/command"):
            return httpx.Response(200, json={"exit_code": 0, "output": "hi\n", "timed_out": False})
        if (m, p) == ("POST", c + "/actions"):
            data = base64.b64encode(SHOT).decode()
            return httpx.Response(200, json={"text": "done", "images": [{"mime_type": "image/jpeg", "data": data}]})
        if (m, p) == ("GET", c + "/screenshot"):
            return httpx.Response(200, content=SHOT, headers={"content-type": "image/jpeg"})
        if (m, p) == ("POST", c + "/files"):
            path = request.url.params["path"]
            return httpx.Response(200, json={"path": path, "size_bytes": len(request.content), "computer_path": f"/home/agent/files/{path}"})
        if (m, p) in (("GET", c + "/outputs"), ("POST", c + "/stop")):
            return httpx.Response(200, json=OUTPUTS)
        if (m, p) == ("POST", "/v1/teams"):
            return httpx.Response(201, json=TEAM)
        if (m, p) == ("GET", "/v1/teams"):
            return httpx.Response(200, json={"teams": [{"id": TID, "name": "Grants", "created_at": None, "stopped_at": None,
                                                         "watch_url": TEAM["url"], "members": 1, "live": True}]})
        if (m, p) == ("GET", f"/v1/teams/{TID}"):
            return httpx.Response(200, json=FEED)
        if (m, p) == ("POST", f"/v1/teams/{TID}/messages"):
            return httpx.Response(200, json={"ok": True, "to": "#team", "members": ["Lead"]})
        if (m, p) == ("POST", f"/v1/teams/{TID}/stop"):
            return httpx.Response(200, json={"id": TID, "stopped_at": "2026-12-19T11:00:00+00:00"})
        if re.match(r"^/v1/computers/[^/]+", p):
            return httpx.Response(404, json={"detail": "no such computer"})
        return httpx.Response(404, json={"detail": "Not Found"})
