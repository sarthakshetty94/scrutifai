// Graphics card computers on this PC: the setting, the check, and what they mean for the part that starts computers.
//
// A graphics card computer is built by host_agent/docker_runner.py. The one way it knows is Docker on WSL 2 (Docker
// Desktop on Windows): the computer is started with Docker's `--gpus all`, which puts the device /dev/dxg in it, and
// with the WSL libraries of the Docker host, and Mesa's d3d12 driver then draws on the PC's graphics card. The part
// that starts computers takes two values for it from the install's settings file (.env), through the Compose file:
// SCRUTIFAI_GPU_SLOTS (how many graphics card computers at once, 0 = none) and SCRUTIFAI_WSL_GPU (1 = build them
// that way).
//
// The setting is one more line of that file, SCRUTIFAI_GRAPHICS_CARD: auto (on when the check passes), on, or off.
// `up` works the two values out from it at each start (local.ts). A file from before the setting has no such line:
// one whose SCRUTIFAI_GPU_SLOTS is above 0 was set by hand and counts as `on`, and its two values are kept as they
// are. Any other counts as `auto`.
//
// The check (`checkGraphics`), each start, without a download and in a few seconds:
//  1. `docker info`: Docker's kernel must be a WSL 2 one. Anything else (Linux itself, a Mac, Docker Desktop on
//     Hyper-V) has no way to build such a computer here, so the answer is no, with no container started.
//  2. One short-lived container from a part that is already on the PC, started with `--gpus all` exactly as a
//     graphics card computer is: it only looks whether /dev/dxg is there, then ends and is removed. It has no
//     network, no folder of the PC, no rights and a read-only disk, and `--pull never` keeps Docker from
//     downloading. Docker refuses the start itself when it has no graphics card to give.
// Docker gave no answer in time: nothing is known, and what was set before stays.
import { dk, IMAGE_NAME } from './docker.ts';
import type { Ctx } from './env.ts';

export const GRAPHICS_KEY = 'SCRUTIFAI_GRAPHICS_CARD';
export const SLOTS_KEY = 'SCRUTIFAI_GPU_SLOTS';
export const WSL_KEY = 'SCRUTIFAI_WSL_GPU';
export const GRAPHICS_MODES = ['auto', 'on', 'off'] as const;
export type GraphicsMode = (typeof GRAPHICS_MODES)[number];

export const isGraphicsMode = (v: unknown): v is GraphicsMode => (GRAPHICS_MODES as readonly unknown[]).includes(v);

/** Why the check said no. `system`: Docker here does not run on WSL 2. `card`: Docker could not start a computer
 *  with a graphics card. `unknown`: Docker gave no answer in time. */
export type GraphicsWhy = '' | 'system' | 'card' | 'unknown';

export interface GraphicsCheck {
  /** null: not known (Docker gave no answer in time). */
  possible: boolean | null;
  /** Docker runs on WSL 2, the one system a graphics card computer can be built on. */
  wsl: boolean;
  why: GraphicsWhy;
}

type Env = Record<string, string | undefined>;

/** Graphics card computers at once, as the settings file has it: a whole number above 0, or 0. */
export function graphicsSlots(env: Env): number {
  const n = Number((env[SLOTS_KEY] ?? '').trim());
  return Number.isInteger(n) && n > 0 ? n : 0;
}

/** The setting. A file with no such line (or one that is none of the three words): `on` when graphics card
 *  computers were turned on in it by hand, otherwise `auto`. */
export function graphicsMode(env: Env): GraphicsMode {
  const v = (env[GRAPHICS_KEY] ?? '').trim().toLowerCase();
  if (isGraphicsMode(v)) return v;
  return graphicsSlots(env) > 0 ? 'on' : 'auto';
}

/** Should graphics card computers be on, by the setting and the check? With `auto` and a check that gave no answer,
 *  they stay as they are. */
export function graphicsWanted(env: Env, mode: GraphicsMode, check: GraphicsCheck): boolean {
  if (mode !== 'auto') return mode === 'on';
  return check.possible ?? graphicsSlots(env) > 0;
}

/** The lines of the settings file that must change so that the part that starts computers does what the setting
 *  asks, or null when it already does. That part reads them only when it is started, and its start ends every
 *  running computer, so the caller writes them only when none runs (local.ts).
 *  Turned on: 1 graphics card computer at once, or the number already in the file. `on` over values written by
 *  hand keeps both as they are. Turned off: 0, and the other line is left alone. */
export function graphicsChange(env: Env, mode: GraphicsMode, check: GraphicsCheck): Record<string, string> | null {
  const have = graphicsSlots(env);
  if (!graphicsWanted(env, mode, check)) return have > 0 ? { [SLOTS_KEY]: '0' } : null;
  if (mode === 'on' && have > 0) return null; // set by hand: kept as it is
  // The check gave no answer. `auto` stays as it is. `on` is written only when Docker's system is known: the
  // second line says how the computer is built.
  if (check.possible === null && (mode === 'auto' || !check.wsl)) return null;
  const out: Record<string, string> = {};
  if (have === 0) out[SLOTS_KEY] = '1';
  const wsl = check.wsl ? '1' : '0';
  if (((env[WSL_KEY] ?? '').trim() === '1' ? '1' : '0') !== wsl) out[WSL_KEY] = wsl;
  return Object.keys(out).length ? out : null;
}

/** How long the check may take. A start of a container that is already on the PC takes two or three seconds. */
export const CHECK_MS = 30_000;

/** The check container's own arguments, after `docker`. `image` must be on the PC already. */
export function checkArgs(image: string): string[] {
  return ['run', '--rm', '--pull', 'never', '--network', 'none', '--read-only', '--cap-drop', 'ALL',
    '--security-opt', 'no-new-privileges', '--user', '65534:65534', '--gpus', 'all', '--entrypoint', 'sh',
    image, '-c', 'test -c /dev/dxg'];
}

/** Can this PC give a computer a graphics card through Docker? `image`: a part of ScrutifAI that is on the PC (the
 *  one the part that starts computers runs from). It changes nothing on the PC. */
export async function checkGraphics(ctx: Ctx, docker: string, image: string, o: { signal?: AbortSignal; timeoutMs?: number } = {}): Promise<GraphicsCheck> {
  const timeoutMs = o.timeoutMs ?? CHECK_MS;
  const unknown: GraphicsCheck = { possible: null, wsl: false, why: 'unknown' };
  if (o.signal?.aborted) return unknown;
  const info = await dk(ctx, docker, ['info', '--format', '{{.KernelVersion}}'], { timeoutMs, signal: o.signal });
  if (info.code !== 0 || info.timedOut || o.signal?.aborted) return unknown;
  if (!/microsoft/i.test(info.stdout)) return { possible: false, wsl: false, why: 'system' };
  // a name from the settings file never reaches Docker as an option
  if (!IMAGE_NAME.test(image)) return { possible: false, wsl: true, why: 'card' };
  const run = await dk(ctx, docker, checkArgs(image), { timeoutMs, signal: o.signal });
  if (run.timedOut || o.signal?.aborted) return { ...unknown, wsl: true };
  return run.code === 0 ? { possible: true, wsl: true, why: '' } : { possible: false, wsl: true, why: 'card' };
}

/** What the page and the window say about graphics card computers. */
export interface GraphicsState {
  mode: GraphicsMode;
  possible: boolean | null;
  why: GraphicsWhy;
  /** The part that starts computers was started with graphics card computers on. */
  on: boolean;
  /** The setting asks for the other one: it comes at the next start. */
  pending: boolean;
}

export function graphicsState(env: Env, check: GraphicsCheck): GraphicsState {
  const mode = graphicsMode(env);
  const on = graphicsSlots(env) > 0;
  return { mode, possible: check.possible, why: check.why, on, pending: graphicsWanted(env, mode, check) !== on };
}

export const SAY = {
  on: 'Graphics card computers are on.',
  off: 'Graphics card computers are off.',
  turnOn: 'To turn them on, open Programs in the app.',
  notPossible: 'Graphics card computers are not possible on this PC.',
  system: 'They need Windows with Docker Desktop set to use WSL 2.',
  card: 'Docker on this PC could not give a computer a graphics card. It works with an NVIDIA card and a current driver.',
  unknown: 'Docker did not answer when ScrutifAI checked the graphics card. Start ScrutifAI again to check once more.',
  forced: 'This PC did not pass the graphics card check, so a graphics card computer may not work.',
  turnsOn: 'Graphics card computers turn on the next time ScrutifAI starts.',
  turnsOff: 'Graphics card computers turn off the next time ScrutifAI starts.',
  running: 'Computers are running now, and this change would end them.',
  notListed: 'Docker did not say whether computers are running, and this change would end them.',
} as const;

/** What the app's page is told when it changes the setting (helper_graphics.ts). The page shows these as they are
 *  (web/src/graphics.ts holds the same sentences, kept equal by a test there), so none names a command. */
export const SET_SAY = {
  bad: 'Choose on or off.',
  notSetUp: 'ScrutifAI is not set up on this PC.',
  noDocker: 'Docker is not running on this PC, so nothing was changed.',
  closing: 'ScrutifAI is closing, so nothing was changed.',
  running: 'Computers are running, so the change is made the next time ScrutifAI starts. The running computers are not touched.',
  notListed: 'Docker did not say whether computers are running, so the change is made the next time ScrutifAI starts.',
  failed: 'ScrutifAI could not restart the part that starts computers, so the change is made the next time ScrutifAI starts.',
} as const;

const WHY: Record<Exclude<GraphicsWhy, ''>, string> = { system: SAY.system, card: SAY.card, unknown: SAY.unknown };

/** One line for the window of `up`. No command is named: the desktop app shows the same line. `waits`: why a change
 *  was not made at this start. */
export function graphicsLine(s: GraphicsState, waits?: 'running' | 'notListed'): string {
  if (s.pending) return [s.on ? SAY.turnsOff : SAY.turnsOn, waits ? SAY[waits] : s.why === 'unknown' ? SAY.unknown : ''].filter(Boolean).join(' ');
  if (s.on) return s.mode === 'on' && s.possible === false ? `${SAY.on} ${SAY.forced}` : SAY.on;
  if (s.mode === 'off' && s.possible !== false) return `${SAY.off} ${SAY.turnOn}`; // turned off by the owner
  if (s.possible === null) return `${SAY.off} ${SAY.unknown}`;
  return s.why ? `${SAY.notPossible} ${WHY[s.why]}` : SAY.notPossible;
}

// The check of this start, for the app's page: asked again only when the setting is changed there.
let last: GraphicsCheck | null = null;
export function rememberCheck(check: GraphicsCheck | null): void { last = check; }
export function lastCheck(): GraphicsCheck | null { return last; }
