// The CLI's own config, ~/.scrutifai/config.json. It keeps two places a command can work with:
//   local  ScrutifAI running on this PC (saved by `scrutifai up`)
//   cloud  ScrutifAI's servers (signed in to with `scrutifai login`)
// each {"api": "...", "web": "...", "token": "..."}:
//   {"active": "cloud", "places": {"local": {...}, "cloud": {...}}}
// "active" is there only after `scrutifai use`. Without it the active place is local when local exists, else cloud.
// A file from before the places, {"api", "web", "token"}, is read as the cloud place. Those three top keys stay in the
// file as a copy of the cloud place at every save: an older CLI on the same PC reads nothing else (fix round 8, O-6).
// places.cloud is what this CLI reads.
// SCRUTIFAI_PLACE picks the active place for one command (`--place`). SCRUTIFAI_API / SCRUTIFAI_WEB override the
// active place's addresses: the local prototype sets SCRUTIFAI_API=http://localhost:8110 SCRUTIFAI_WEB=http://localhost:5183.
import { chmodSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import type { Ctx } from './env.ts';

// The hosted service. In production the app and the API share one origin.
export const DEFAULT_API = 'https://app.scrutifai.com';
export const DEFAULT_WEB = 'https://app.scrutifai.com';

export type PlaceName = 'local' | 'cloud';
export const PLACE_NAMES: readonly PlaceName[] = ['local', 'cloud'];
export interface Place { api: string; web: string; token?: string }
/** One place's addresses and token: what a command works with. */
export type Config = Place;
/** The file's places. `cloud` is always there (the hosted address until someone signs in). */
export interface Places { active: PlaceName; local?: Place; cloud: Place }

export const NO_LOCAL = 'ScrutifAI is not set up on this PC yet. Run: npx scrutifai start';

/** The error when a command needs a token and the place has none. Plain `scrutifai login` signs in to the servers, `--place local` to this PC. */
export function noSignIn(place: PlaceName): string {
  return place === 'cloud'
    ? 'not signed in: run npx scrutifai login'
    : 'not signed in to ScrutifAI on this PC: run npx scrutifai login --place local';
}

/** What to do when a place refuses the token (the API client's line for a 401). */
export function signInAdvice(place: PlaceName): string {
  return place === 'cloud' ? 'run: npx scrutifai login' : 'run: npx scrutifai login --place local';
}

const trim = (u: string) => u.replace(/\/+$/, '');

export function scrutifaiDir(ctx: Ctx): string { return join(ctx.home, '.scrutifai'); }
export function configPath(ctx: Ctx): string { return join(scrutifaiDir(ctx), 'config.json'); }
/** The file that holds the process id of `scrutifai up` while its window is open (local.ts writes and removes it). */
export function upLock(ctx: Ctx): string { return join(scrutifaiDir(ctx), 'local', 'up.pid'); }

export function isPlaceName(v: unknown): v is PlaceName { return v === 'local' || v === 'cloud'; }

/** What people read for a place. */
export function placeLabel(name: PlaceName): string { return name === 'local' ? 'this PC' : "ScrutifAI's servers"; }

type Obj = Record<string, unknown>;
const isObj = (v: unknown): v is Obj => typeof v === 'object' && v !== null && !Array.isArray(v);
const text = (v: unknown) => (typeof v === 'string' && v ? v : undefined);

function readFile(ctx: Ctx): Obj {
  const p = configPath(ctx);
  if (!existsSync(p)) return {};
  try {
    const v = JSON.parse(readFileSync(p, 'utf8'));
    return isObj(v) ? v : {};
  } catch {
    throw new Error(`${p} is not valid JSON. Fix or delete it, then try again.`);
  }
}

function placeOf(v: unknown, fallback?: Place): Place | undefined {
  if (!isObj(v)) return fallback;
  const api = text(v.api) ?? fallback?.api;
  const web = text(v.web) ?? fallback?.web;
  if (!api || !web) return undefined;
  const p: Place = { api: trim(api), web: trim(web) };
  const token = text(v.token);
  if (token) p.token = token;
  return p;
}

// What the file holds. `chosen` is the place `scrutifai use` named; `cloudInFile` is false while cloud is only the default.
interface FileState { chosen?: PlaceName; local?: Place; cloud: Place; cloudInFile: boolean }

function readState(ctx: Ctx): FileState {
  const f = readFile(ctx);
  const hosted: Place = { api: DEFAULT_API, web: DEFAULT_WEB };
  // Before the places the file was one place, and that place was the hosted service.
  if (!isObj(f.places)) return { cloud: placeOf(f, hosted) ?? hosted, cloudInFile: Object.keys(f).length > 0 };
  // Old keys left next to `places` (a file another build wrote) are still the cloud place, until places.cloud exists.
  const named = isObj(f.places.cloud);
  const old = !named && (text(f.api) || text(f.web) || text(f.token)) ? placeOf(f, hosted) : undefined;
  const s: FileState = { cloud: (named ? placeOf(f.places.cloud, hosted) : old) ?? hosted, cloudInFile: named || old !== undefined };
  const local = placeOf(f.places.local);
  if (local) s.local = local;
  if (isPlaceName(f.active)) s.chosen = f.active;
  return s;
}

function writeState(ctx: Ctx, s: FileState): void {
  const p = configPath(ctx);
  mkdirSync(dirname(p), { recursive: true });
  const places: { local?: Place; cloud?: Place } = {};
  if (s.local) places.local = s.local;
  if (s.cloudInFile) places.cloud = s.cloud;
  const out: Record<string, unknown> = {};
  // The cloud place once more, as the top keys an older CLI reads: without them it finds no sign-in after this save.
  // This PC's own token is never written there.
  if (s.cloudInFile) {
    out.api = s.cloud.api;
    out.web = s.cloud.web;
    if (s.cloud.token) out.token = s.cloud.token;
  }
  if (s.chosen) out.active = s.chosen;
  out.places = places;
  writeFileSync(p, JSON.stringify(out, null, 2) + '\n', { encoding: 'utf8', mode: 0o600 });
  try { chmodSync(p, 0o600); } catch { /* Windows: ACLs, not modes */ }
}

function activeOf(ctx: Ctx, s: FileState): PlaceName {
  const asked = ctx.env.SCRUTIFAI_PLACE;
  if (asked) {
    if (!isPlaceName(asked)) throw new Error(`the place is local or cloud, not "${asked}"`);
    return asked;
  }
  if (s.chosen === 'cloud') return 'cloud';
  return s.local ? 'local' : 'cloud';
}

/** The place commands use when none is named. */
export function activePlace(ctx: Ctx): PlaceName { return activeOf(ctx, readState(ctx)); }

/** The places as the file has them (no SCRUTIFAI_API / SCRUTIFAI_WEB override), and which one is active. */
export function loadPlaces(ctx: Ctx): Places {
  const s = readState(ctx);
  const out: Places = { active: activeOf(ctx, s), cloud: s.cloud };
  if (s.local) out.local = s.local;
  return out;
}

/** One place as the file has it. `local` is undefined until `scrutifai up` has saved it. */
export function getPlace(ctx: Ctx, name: PlaceName): Place | undefined {
  const s = readState(ctx);
  return name === 'local' ? s.local : s.cloud;
}

/** Save one place's addresses and token, leaving the other place as it is. `scrutifai up` saves `local` with this. */
export function savePlace(ctx: Ctx, name: PlaceName, place: Place): void {
  if (!text(place.api) || !text(place.web)) throw new Error(`the ${name} place needs an api address and a web address`);
  const s = readState(ctx);
  const next: Place = { api: trim(place.api), web: trim(place.web) };
  if (place.token) next.token = place.token;
  s[name] = next;
  if (name === 'cloud') s.cloudInFile = true;
  writeState(ctx, s);
}

/** The two calls `scrutifai up` makes: read and save ScrutifAI on this PC. */
export function loadLocalPlace(ctx: Ctx): Place | undefined { return getPlace(ctx, 'local'); }
export function saveLocalPlace(ctx: Ctx, place: Place): void { savePlace(ctx, 'local', place); }

/** `scrutifai use <place>`: the place commands use from now on. */
export function setActivePlace(ctx: Ctx, name: PlaceName): void {
  const s = readState(ctx);
  if (name === 'local' && !s.local) throw new Error(NO_LOCAL);
  // While the servers are the only place there is nothing to choose, and nothing is remembered: once ScrutifAI runs
  // on this PC, this PC is the place in use (contract C4) until someone runs `use cloud` again.
  if (s.local) s.chosen = name;
  else delete s.chosen;
  writeState(ctx, s);
}

/** The same Ctx with `name` as the active place, for one command (`--place`). The file is not changed. */
export function withPlace(ctx: Ctx, name: string): Ctx {
  if (!isPlaceName(name)) throw new Error(`the place is local or cloud, not "${name}"`);
  return { ...ctx, env: { ...ctx.env, SCRUTIFAI_PLACE: name } };
}

/** The addresses and token of a place: the active one unless `place` names another. */
export function loadConfig(ctx: Ctx, place?: PlaceName): Config {
  const s = readState(ctx);
  const active = activeOf(ctx, s);
  const name = place ?? active;
  const p = name === 'local' ? s.local : s.cloud;
  if (!p) throw new Error(NO_LOCAL);
  const c: Config = { ...p };
  if (name === active) {
    if (ctx.env.SCRUTIFAI_API) c.api = trim(ctx.env.SCRUTIFAI_API);
    if (ctx.env.SCRUTIFAI_WEB) c.web = trim(ctx.env.SCRUTIFAI_WEB);
  }
  return c;
}

/** Save a place: the active one unless `place` names another. */
export function saveConfig(ctx: Ctx, c: Config, place?: PlaceName): void {
  savePlace(ctx, place ?? activePlace(ctx), c);
}

// A team remembers the place it was started on, in its private folder next to pids.json (~/.scrutifai/teams/<id>/place),
// so `stop <id>`, `worker --team <id>` and `team --attach <id>` reach it without --place, whatever place is in use.
function teamPlaceFile(ctx: Ctx, teamId: string): string | null {
  return /^[0-9A-Za-z-]+$/.test(teamId) ? join(scrutifaiDir(ctx), 'teams', teamId, 'place') : null;
}

export function teamPlace(ctx: Ctx, teamId: string): PlaceName | undefined {
  const p = teamPlaceFile(ctx, teamId);
  if (!p || !existsSync(p)) return undefined;
  try {
    const v = readFileSync(p, 'utf8').trim();
    return isPlaceName(v) ? v : undefined;
  } catch {
    return undefined;
  }
}

/** `place` undefined: the team is at no saved place (see placeOfApi), and a mark that is there is taken away. */
export function saveTeamPlace(ctx: Ctx, teamId: string, place: PlaceName | undefined): void {
  const p = teamPlaceFile(ctx, teamId);
  if (!p) return;
  if (!place) { rmSync(p, { force: true }); return; }
  mkdirSync(dirname(p), { recursive: true });
  writeFileSync(p, place + '\n', 'utf8');
}

/** Two addresses of one server: the same scheme, host, port and path. */
function sameAddress(a: string, b: string): boolean {
  try {
    const [x, y] = [new URL(a), new URL(b)];
    return x.origin === y.origin && trim(x.pathname) === trim(y.pathname);
  } catch { return false; }
}

/** The place a team at the address `api` belongs to: the place in use, when `api` is that place's own address as
 *  the file has it. Undefined when it is another address: SCRUTIFAI_API changes the address a command talks to and
 *  not the name of the place in use, so a team started that way is at no saved place. It must never count as a team
 *  of this PC: `scrutifai down` ends the agents of this PC's teams (fix round 8, H-2). */
export function placeOfApi(ctx: Ctx, api: string): PlaceName | undefined {
  const s = readState(ctx);
  const name = activeOf(ctx, s);
  const own = name === 'local' ? s.local : s.cloud;
  return own && sameAddress(own.api, api) ? name : undefined;
}

// The MCP address every tool connects to is the web app's address + /mcp: OAuth names the web origin as the resource
// (api/oauth.py), production serves the API on that origin, and the prototype's Vite forwards /mcp to its API.
export function mcpUrl(web: string): string { return trim(web) + '/mcp'; }
