// ScrutifAI: computers for your AI agents. See README.md for a quickstart.
import { ScrutifAIError, errorFor } from "./errors.js";
import type {
  ActionResult,
  BatchStep,
  CommandResult,
  ComputerInfo,
  CreateTeamOptions,
  Output,
  Outputs,
  StartOptions,
  TeamData,
  TeamMember,
  TeamPosted,
  TeamStopped,
  TeamSummary,
  UploadResult,
} from "./types.js";

export * from "./errors.js";
export type * from "./types.js";

export const VERSION = "0.1.0";
export const DEFAULT_BASE_URL = "https://app.scrutifai.com";
/** Starting and stopping a computer each wait up to about 50 s on the server. */
export const DEFAULT_TIMEOUT_MS = 90_000;

export interface ClientOptions {
  /** Your scr_ token. Default: the SCRUTIFAI_API_KEY environment variable. */
  apiKey?: string;
  /** Default: SCRUTIFAI_API, else https://app.scrutifai.com */
  baseUrl?: string;
  timeoutMs?: number;
  /** A fetch to use instead of the global one. */
  fetch?: typeof fetch;
}

type Body = Uint8Array | ArrayBuffer | Blob;
type RequestInit_ = { json?: unknown; body?: Body; headers?: Record<string, string>; query?: Record<string, string> };

function env(name: string): string | undefined {
  return typeof process !== "undefined" ? process.env?.[name] : undefined;
}

function defined(obj: Record<string, unknown>): Record<string, unknown> {
  return Object.fromEntries(Object.entries(obj).filter(([, v]) => v !== undefined && v !== null));
}

async function parse(r: Response): Promise<unknown> {
  const text = await r.text();
  try {
    return text ? JSON.parse(text) : undefined;
  } catch {
    return text;
  }
}

function unreachable(e: unknown): ScrutifAIError {
  return new ScrutifAIError(`could not reach ScrutifAI: ${e instanceof Error ? e.message : String(e)}`);
}

export class ScrutifAI {
  readonly baseUrl: string;
  readonly computers: Computers;
  readonly teams: Teams;
  /** @internal */ readonly _fetch: typeof fetch;
  readonly #apiKey: string;
  readonly #timeoutMs: number;

  constructor(options: ClientOptions = {}) {
    const key = options.apiKey ?? env("SCRUTIFAI_API_KEY") ?? env("SCRUTIFAI_TOKEN");
    if (!key) {
      throw new ScrutifAIError("no API key: pass { apiKey } or set SCRUTIFAI_API_KEY (make a token on the Connect page)");
    }
    this.#apiKey = key;
    this.baseUrl = (options.baseUrl ?? env("SCRUTIFAI_API") ?? DEFAULT_BASE_URL).replace(/\/+$/, "");
    this.#timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
    this._fetch = options.fetch ?? globalThis.fetch.bind(globalThis);
    this.computers = new Computers(this);
    this.teams = new Teams(this);
  }

  /** @internal One API call: the response, or a ScrutifAIError. */
  async _request(method: string, path: string, init: RequestInit_ = {}): Promise<Response> {
    const url = new URL(this.baseUrl + path);
    for (const [k, v] of Object.entries(init.query ?? {})) url.searchParams.set(k, v);
    const headers: Record<string, string> = {
      Authorization: `Bearer ${this.#apiKey}`,
      Accept: "application/json",
      "User-Agent": `scrutifai-typescript/${VERSION}`,
      ...init.headers,
    };
    let body: BodyInit | undefined;
    if (init.json !== undefined) {
      headers["Content-Type"] = "application/json";
      body = JSON.stringify(init.json);
    } else if (init.body !== undefined) {
      body = init.body as BodyInit;
    }
    let r: Response;
    try {
      r = await this._fetch(url, { method, headers, body, signal: AbortSignal.timeout(this.#timeoutMs) });
    } catch (e) {
      throw unreachable(e);
    }
    if (!r.ok) throw errorFor(r.status, await parse(r));
    return r;
  }

  /** @internal */
  async _json<T>(method: string, path: string, init?: RequestInit_): Promise<T> {
    return (await (await this._request(method, path, init)).json()) as T;
  }
}

export class Computers {
  readonly #c: ScrutifAI;

  constructor(client: ScrutifAI) {
    this.#c = client;
  }

  /** Start a computer. Waits up to about 50 s for it to be running. */
  async start(options: StartOptions = {}): Promise<Computer> {
    const body = defined({
      hardware: options.hardware ?? "cpu",
      title: options.title,
      files: options.files?.length ? options.files : undefined,
    });
    return new Computer(this.#c, await this.#c._json<ComputerInfo>("POST", "/v1/computers", { json: body }));
  }

  /** Your computers that are still on. */
  async list(): Promise<Computer[]> {
    const data = await this.#c._json<{ computers: ComputerInfo[] }>("GET", "/v1/computers");
    return data.computers.map((info) => new Computer(this.#c, info));
  }

  async get(id: string): Promise<Computer> {
    return new Computer(this.#c, await this.#c._json<ComputerInfo>("GET", `/v1/computers/${encodeURIComponent(id)}`));
  }
}

/** One computer. `await using pc = await client.computers.start()` stops it at the end of the block. */
export class Computer {
  info: ComputerInfo;
  readonly #c: ScrutifAI;

  constructor(client: ScrutifAI, info: ComputerInfo) {
    this.#c = client;
    this.info = info;
  }

  get id(): string {
    return this.info.run_id;
  }

  get status(): string {
    return this.info.status;
  }

  get watchUrl(): string {
    return this.info.watch_url;
  }

  get teamId(): string | null {
    return this.info.team_id ?? null;
  }

  #path(tail = ""): string {
    return `/v1/computers/${encodeURIComponent(this.id)}${tail}`;
  }

  async refresh(): Promise<this> {
    this.info = await this.#c._json<ComputerInfo>("GET", this.#path());
    return this;
  }

  /** Run a bash command in /home/agent. A failing command is not an error: check exit_code. */
  async run(command: string, options: { timeoutS?: number } = {}): Promise<CommandResult> {
    const r = await this.#c._json<Omit<CommandResult, "ok">>("POST", this.#path("/command"), {
      json: defined({ command, timeout_s: options.timeoutS }),
    });
    return { ...r, ok: r.exit_code === 0 && !r.timed_out };
  }

  /** Any desktop action by name (click, type, key, scroll, drag, batch, zoom, elements, open_app, wait_for, ...). */
  action(name: string, args: Record<string, unknown> = {}): Promise<ActionResult> {
    return this.#c._json<ActionResult>("POST", this.#path("/actions"), { json: { action: name, ...defined(args) } });
  }

  click(x: number, y: number, options: { button?: "left" | "right" | "middle"; clicks?: number } = {}): Promise<ActionResult> {
    return this.action("click", { x, y, ...options });
  }

  move(x: number, y: number): Promise<ActionResult> {
    return this.action("move", { x, y });
  }

  drag(fromX: number, fromY: number, toX: number, toY: number): Promise<ActionResult> {
    return this.action("drag", { from_x: fromX, from_y: fromY, to_x: toX, to_y: toY });
  }

  scroll(x: number, y: number, direction: "up" | "down" | "left" | "right" = "down", amount?: number): Promise<ActionResult> {
    return this.action("scroll", { x, y, direction, amount });
  }

  type(text: string, options: { paste?: boolean } = {}): Promise<ActionResult> {
    return this.action("type", { text, ...options });
  }

  key(keys: string, options: { repeat?: number } = {}): Promise<ActionResult> {
    return this.action("key", { keys, ...options });
  }

  /** Several actions in a row, one screenshot at the end. */
  batch(steps: BatchStep[]): Promise<ActionResult> {
    return this.action("batch", { steps });
  }

  /** The whole screen as image bytes (JPEG). */
  async screenshot(): Promise<Uint8Array> {
    const r = await this.#c._request("GET", this.#path("/screenshot"), { headers: { Accept: "image/*" } });
    return new Uint8Array(await r.arrayBuffer());
  }

  /** Put bytes on the computer as /home/agent/files/<path>. Also saved in your ScrutifAI Files. */
  async upload(data: Body, path: string): Promise<UploadResult> {
    const body = data instanceof Blob ? new Uint8Array(await data.arrayBuffer()) : data;
    const r = await this.#c._request("POST", this.#path("/files"), {
      body,
      query: { path },
      headers: { "Content-Type": "application/octet-stream" },
    });
    return (await r.json()) as UploadResult;
  }

  /** Node only: upload a local file. `path` defaults to its file name. */
  async uploadFile(localPath: string, path?: string): Promise<UploadResult> {
    const { readFile } = await import("node:fs/promises");
    const { basename } = await import("node:path");
    return this.upload(await readFile(localPath), path ?? basename(localPath));
  }

  /** The files saved from /home/agent/output, once the computer has stopped. */
  outputs(): Promise<Outputs> {
    return this.#c._json<Outputs>("GET", this.#path("/outputs"));
  }

  /** Stop the computer and save its outputs. If status is still "finishing", call outputs() again later. */
  async stop(): Promise<Outputs> {
    const out = await this.#c._json<Outputs>("POST", this.#path("/stop"));
    this.info = { ...this.info, status: out.status };
    return out;
  }

  /** The bytes of one output (an Output from outputs()/stop(), or its path). */
  async download(output: Output | string): Promise<Uint8Array> {
    let found: Output | undefined;
    if (typeof output === "string") {
      found = (await this.outputs()).outputs.find((o) => o.path === output);
      if (!found) throw new ScrutifAIError(`no output "${output}"`);
    } else {
      found = output;
    }
    let r: Response;
    try {
      r = await this.#c._fetch(found.url); // a signed link: no token needed
    } catch (e) {
      throw unreachable(e);
    }
    if (!r.ok) throw errorFor(r.status, await parse(r));
    return new Uint8Array(await r.arrayBuffer());
  }

  async [Symbol.asyncDispose](): Promise<void> {
    await this.stop();
  }
}

export class Teams {
  readonly #c: ScrutifAI;

  constructor(client: ScrutifAI) {
    this.#c = client;
  }

  /** Start a team: a Lead computer and workers. Other fields (task, models, ...) go to the API as given. */
  async create(options: CreateTeamOptions = {}): Promise<Team> {
    return new Team(this.#c, await this.#c._json<TeamData>("POST", "/v1/teams", { json: defined(options) }));
  }

  async list(): Promise<TeamSummary[]> {
    return (await this.#c._json<{ teams: TeamSummary[] }>("GET", "/v1/teams")).teams;
  }

  async get(id: string): Promise<Team> {
    return new Team(this.#c, await this.#c._json<TeamData>("GET", `/v1/teams/${encodeURIComponent(id)}`));
  }
}

/** A team. `data` is the API's latest answer about it (the feed after refresh()). */
export class Team {
  data: TeamData;
  readonly #c: ScrutifAI;

  constructor(client: ScrutifAI, data: TeamData) {
    this.#c = client;
    this.data = data;
  }

  get id(): string {
    return this.data.id;
  }

  get name(): string {
    return this.data.name;
  }

  get watchUrl(): string | undefined {
    return this.data.watch_url ?? this.data.url;
  }

  get members(): TeamMember[] {
    return this.data.members ?? [];
  }

  #path(tail = ""): string {
    return `/v1/teams/${encodeURIComponent(this.id)}${tail}`;
  }

  async refresh(): Promise<this> {
    const feed = await this.#c._json<TeamData>("GET", this.#path());
    this.data = { ...defined({ url: this.data.url, watch_url: this.data.watch_url }), ...feed } as TeamData;
    return this;
  }

  /** A member's computer by label (Lead, W1, ...). */
  async computer(label: string): Promise<Computer> {
    const m = this.members.find((x) => x.label.toLowerCase() === label.toLowerCase());
    if (!m) throw new ScrutifAIError(`no member "${label}": the team is ${this.members.map((x) => x.label).join(", ")}`);
    return this.#c.computers.get(m.run_id);
  }

  /** Write in #team. Every member's agent gets it as your instruction. */
  post(text: string): Promise<TeamPosted> {
    return this.#c._json<TeamPosted>("POST", this.#path("/messages"), { json: { text } });
  }

  stop(): Promise<TeamStopped> {
    return this.#c._json<TeamStopped>("POST", this.#path("/stop"));
  }
}
