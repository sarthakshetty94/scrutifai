// Tests against a mock /v1 server (node:http): canned answers by method and path, every request recorded.
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { after, before, beforeEach, test } from "node:test";

import {
  AuthenticationError,
  ComputerError,
  ConflictError,
  NotFoundError,
  RateLimitError,
  ScrutifAI,
  ScrutifAIError,
} from "../dist/index.js";

const RID = "11111111-2222-3333-4444-555555555555";
const TID = "99999999-8888-7777-6666-555555555555";
const SHOT = Buffer.from([0xff, 0xd8, 0x4a, 0x50]);
let base = "";
let requests = [];
let overrides = {};

const computer = () => ({ run_id: RID, status: "running", watch_url: `${base}/runs/${RID}`, team_id: TID, note: "Ready." });
const outputs = () => ({
  run_id: RID, status: "rating_pending", note: null,
  outputs: [{ path: "report.xlsx", size_bytes: 4, url: `${base}/signed/report.xlsx?sig=1`, curl: "curl ..." }],
});
const team = () => ({ id: TID, name: "Grants", url: `${base}/teams/${TID}`, members: [{ label: "Lead", role: "lead", run_id: RID, status: "queued" }] });
const feed = () => ({ id: TID, name: "Grants", created_at: null, stopped_at: null, members: [{ label: "Lead", role: "lead", run_id: RID, status: "running" }], pins: [], messages: [] });

function route(method, path, req, body) {
  const key = `${method} ${path}`;
  if (overrides[key]) return overrides[key];
  if (path.startsWith("/signed/")) {
    return req.headers.authorization ? [400, { detail: "token sent to a signed link" }] : [200, Buffer.from("XLSX")];
  }
  if (req.headers.authorization !== "Bearer scr_test") return [401, { detail: "a valid ScrutifAI API token is required" }];
  const c = `/v1/computers/${RID}`;
  const table = {
    "POST /v1/computers": () => [201, computer()],
    "GET /v1/computers": () => [200, { computers: [computer()] }],
    [`GET ${c}`]: () => [200, computer()],
    [`POST ${c}/command`]: () => [200, { exit_code: 0, output: "hi\n", timed_out: false }],
    [`POST ${c}/actions`]: () => [200, { text: "done", images: [{ mime_type: "image/jpeg", data: SHOT.toString("base64") }] }],
    [`GET ${c}/screenshot`]: () => [200, SHOT, "image/jpeg"],
    [`POST ${c}/files`]: () => {
      const p = new URL(req.url, base).searchParams.get("path");
      return [200, { path: p, size_bytes: body.length, computer_path: `/home/agent/files/${p}` }];
    },
    [`GET ${c}/outputs`]: () => [200, outputs()],
    [`POST ${c}/stop`]: () => [200, outputs()],
    "POST /v1/teams": () => [201, team()],
    "GET /v1/teams": () => [200, { teams: [{ id: TID, name: "Grants", created_at: null, stopped_at: null, watch_url: `${base}/teams/${TID}`, members: 1, live: true }] }],
    [`GET /v1/teams/${TID}`]: () => [200, feed()],
    [`POST /v1/teams/${TID}/messages`]: () => [200, { ok: true, to: "#team", members: ["Lead"] }],
    [`POST /v1/teams/${TID}/stop`]: () => [200, { id: TID, stopped_at: "2026-12-19T11:00:00+00:00" }],
  };
  return table[key] ? table[key]() : [404, { detail: "no such computer" }];
}

const server = createServer((req, res) => {
  const chunks = [];
  req.on("data", (c) => chunks.push(c));
  req.on("end", () => {
    const body = Buffer.concat(chunks);
    const path = new URL(req.url, "http://x").pathname;
    requests.push({ method: req.method, url: req.url, path, headers: req.headers, body });
    const [status, out, type] = route(req.method, path, req, body);
    if (Buffer.isBuffer(out)) {
      res.writeHead(status, { "content-type": type ?? "application/octet-stream" });
      res.end(out);
    } else {
      res.writeHead(status, { "content-type": "application/json" });
      res.end(JSON.stringify(out));
    }
  });
});

before(async () => {
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  base = `http://127.0.0.1:${server.address().port}`;
});
after(() => server.close());
beforeEach(() => {
  requests = [];
  overrides = {};
});

const client = () => new ScrutifAI({ apiKey: "scr_test", baseUrl: base + "/" });
const last = () => requests[requests.length - 1];
const lastJson = () => JSON.parse(last().body.toString());

test("quickstart: start, run, screenshot, stop, download", async () => {
  const sc = client();
  const pc = await sc.computers.start({ title: "Report", files: ["inbox/a.csv"] });
  assert.deepEqual(lastJson(), { hardware: "cpu", title: "Report", files: ["inbox/a.csv"] });
  assert.equal(pc.id, RID);
  assert.equal(pc.status, "running");
  assert.equal(pc.watchUrl, `${base}/runs/${RID}`);
  assert.equal(pc.teamId, TID);
  assert.equal(pc.info.note, "Ready.");
  assert.match(last().headers["user-agent"], /^scrutifai-typescript\//);

  const res = await pc.run("echo hi", { timeoutS: 10 });
  assert.deepEqual(lastJson(), { command: "echo hi", timeout_s: 10 });
  assert.equal(res.exit_code, 0);
  assert.equal(res.output, "hi\n");
  assert.equal(res.ok, true);

  assert.deepEqual(Buffer.from(await pc.screenshot()), SHOT);

  const out = await pc.stop();
  assert.equal(out.status, "rating_pending");
  assert.equal(pc.status, "rating_pending");
  const bytes = await pc.download(out.outputs[0]);
  assert.equal(Buffer.from(bytes).toString(), "XLSX");
  assert.equal(last().headers.authorization, undefined);
  assert.equal(Buffer.from(await pc.download("report.xlsx")).toString(), "XLSX");
  await assert.rejects(pc.download("nope.txt"), /no output/);
});

test("desktop actions", async () => {
  const pc = await client().computers.get(RID);
  const res = await pc.click(10, 20);
  assert.deepEqual(lastJson(), { action: "click", x: 10, y: 20 });
  assert.equal(res.text, "done");
  assert.equal(res.images[0].mime_type, "image/jpeg");
  await pc.click(1, 2, { button: "right", clicks: 2 });
  assert.deepEqual(lastJson(), { action: "click", x: 1, y: 2, button: "right", clicks: 2 });
  await pc.type("hello\n");
  assert.deepEqual(lastJson(), { action: "type", text: "hello\n" });
  await pc.key("ctrl+s");
  assert.deepEqual(lastJson(), { action: "key", keys: "ctrl+s" });
  await pc.scroll(5, 6);
  assert.deepEqual(lastJson(), { action: "scroll", x: 5, y: 6, direction: "down" });
  await pc.move(3, 4);
  assert.deepEqual(lastJson(), { action: "move", x: 3, y: 4 });
  await pc.drag(1, 2, 3, 4);
  assert.deepEqual(lastJson(), { action: "drag", from_x: 1, from_y: 2, to_x: 3, to_y: 4 });
  await pc.batch([{ action: "key", keys: "Return" }]);
  assert.deepEqual(lastJson(), { action: "batch", steps: [{ action: "key", keys: "Return" }] });
  await pc.action("open_app", { app: "calc" });
  assert.deepEqual(lastJson(), { action: "open_app", app: "calc" });
});

test("upload bytes, a Blob and a local file", async () => {
  const pc = await client().computers.get(RID);
  const res = await pc.upload(new TextEncoder().encode("a,b\n"), "inbox/a.csv");
  assert.equal(new URL(last().url, base).searchParams.get("path"), "inbox/a.csv");
  assert.equal(last().headers["content-type"], "application/octet-stream");
  assert.equal(last().body.toString(), "a,b\n");
  assert.equal(res.computer_path, "/home/agent/files/inbox/a.csv");
  assert.equal((await pc.upload(new Blob(["xyz"]), "x.txt")).size_bytes, 3);
  const { mkdtemp, writeFile } = await import("node:fs/promises");
  const { join } = await import("node:path");
  const { tmpdir } = await import("node:os");
  const dir = await mkdtemp(join(tmpdir(), "scrutifai-sdk-"));
  await writeFile(join(dir, "sales.csv"), "1,2\n");
  const fromFile = await pc.uploadFile(join(dir, "sales.csv"));
  assert.equal(fromFile.path, "sales.csv");
  assert.equal(last().body.toString(), "1,2\n");
});

test("errors by status", async () => {
  const pc = await client().computers.get(RID);
  const cases = [[401, AuthenticationError], [404, NotFoundError], [409, ConflictError], [429, RateLimitError], [502, ComputerError], [400, ScrutifAIError]];
  for (const [status, kind] of cases) {
    overrides[`POST /v1/computers/${RID}/command`] = [status, { detail: "nope here" }];
    await assert.rejects(pc.run("ls"), (e) => e instanceof kind && e instanceof ScrutifAIError && e.status === status && /nope here/.test(e.message));
  }
  overrides["POST /v1/computers"] = [422, { detail: [{ msg: "Input should be 'cpu' or 'gpu'" }] }];
  await assert.rejects(client().computers.start({ hardware: "tpu" }), /cpu/);
});

test("wrong key, no key, unreachable server", async () => {
  await assert.rejects(new ScrutifAI({ apiKey: "scr_bad", baseUrl: base }).computers.list(), AuthenticationError);
  const saved = process.env.SCRUTIFAI_API_KEY;
  delete process.env.SCRUTIFAI_API_KEY;
  assert.throws(() => new ScrutifAI(), /SCRUTIFAI_API_KEY/);
  process.env.SCRUTIFAI_API_KEY = "scr_test";
  process.env.SCRUTIFAI_API = base;
  assert.equal((await new ScrutifAI().computers.list())[0].id, RID);
  delete process.env.SCRUTIFAI_API;
  assert.equal(new ScrutifAI().baseUrl, "https://app.scrutifai.com");
  if (saved === undefined) delete process.env.SCRUTIFAI_API_KEY;
  else process.env.SCRUTIFAI_API_KEY = saved;
  await assert.rejects(new ScrutifAI({ apiKey: "scr_test", baseUrl: "http://127.0.0.1:1" }).computers.list(), /could not reach/);
});

test("await using stops the computer", async () => {
  {
    await using pc = await client().computers.start();
    await pc.run("ls");
  }
  assert.equal(last().path, `/v1/computers/${RID}/stop`);
});

test("teams", async () => {
  const sc = client();
  const t = await sc.teams.create({ name: "Grants", workers: 2, task: "Find grants" });
  assert.deepEqual(lastJson(), { name: "Grants", workers: 2, task: "Find grants" });
  assert.equal(t.id, TID);
  assert.equal(t.watchUrl, `${base}/teams/${TID}`);
  await t.refresh();
  assert.equal(t.members[0].status, "running");
  assert.equal(t.watchUrl, `${base}/teams/${TID}`);
  assert.equal((await t.computer("lead")).id, RID);
  await assert.rejects(t.computer("W9"), /no member/);
  assert.deepEqual((await t.post("@Lead go")).members, ["Lead"]);
  assert.deepEqual(lastJson(), { text: "@Lead go" });
  assert.ok((await t.stop()).stopped_at);
  const listed = await sc.teams.list();
  assert.equal(listed[0].live, true);
  assert.equal((await sc.teams.get(TID)).name, "Grants");
});
