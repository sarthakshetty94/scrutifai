// Stand-ins for a sign-in window (fix round 5, W2): real programs that hang, started with no window on the screen.
// A test never opens a real window and never starts a real tool.
import { spawn, type ChildProcess } from 'node:child_process';
import { copyFileSync, existsSync, linkSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { launchOptions, type TerminalSpec } from '../src/agents/terminal.ts';

export const WIN = process.platform === 'win32';

/** A program that is not one of a sign-in window's own: on Windows this same Node under another file name (a link, or
 *  a copy when a link cannot be made), on Linux the shell. A browser that a tool opened is such a program. */
// Each test has a file of its own, named after this test process (fix round 7, W-1). One fixed name for every run on
// the PC failed when two runs overlapped: the run that ended first took the file away, and the other run, which
// remembered the name, started nothing from then on (each of its tests waited 30 s for a stand-in that had crashed).
const OTHER = /^scrutifai-test-other-(\d+)-\d+\.exe$/;
const made = new Set<string>();
let count = 0;
function takeAway(file: string): boolean {
  try { rmSync(file, { force: true }); made.delete(file); return true; } catch { return false; /* still in use */ }
}
/** Files that a test process which no longer runs left behind (Windows keeps a program's file a moment after the
 *  program ended, so a run cannot always take its own away). */
function sweepOthers(): void {
  let names: string[] = [];
  try { names = readdirSync(tmpdir()); } catch { /* nothing to sweep */ }
  for (const name of names) {
    const pid = Number(OTHER.exec(name)?.[1]);
    if (pid && pid !== process.pid && !alive(pid)) takeAway(join(tmpdir(), name));
  }
}
function other(): string {
  if (!WIN) return '/bin/sh';
  if (count === 0) {
    sweepOthers();
    process.on('exit', () => { for (const file of [...made]) takeAway(file); });
  }
  const file = join(tmpdir(), `scrutifai-test-other-${process.pid}-${++count}.exe`);
  try { linkSync(process.execPath, file); } catch { copyFileSync(process.execPath, file); }
  made.add(file);
  return file;
}

/** Put this Node under another program's name in a folder (Windows): what someone plants in a folder they hope
 *  ScrutifAI is started in. With `plantedEnv` in the environment, a planted program that is started writes its own
 *  path to the file `seen`, and does nothing else. */
export function plantProgram(dir: string, name: string): string {
  const file = join(dir, name);
  mkdirSync(dir, { recursive: true });
  try { linkSync(process.execPath, file); } catch { copyFileSync(process.execPath, file); }
  return file;
}
export function plantedEnv(dir: string, names: string[]): { env: Record<string, string>; seen: string } {
  const seen = join(dir, 'planted-ran.txt');
  const mark = join(dir, 'planted-mark.cjs');
  mkdirSync(dir, { recursive: true });
  writeFileSync(mark, `const n = require('node:path').basename(process.execPath).toLowerCase();\n`
    + `if (${JSON.stringify(names)}.includes(n)) require('node:fs').appendFileSync(${JSON.stringify(seen)}, process.execPath + '\\n');\n`);
  return { env: { NODE_OPTIONS: `--require ${JSON.stringify(mark.replace(/\\/g, '/'))}` }, seen };
}

/** What a temp PC's environment needs so that real programs start on it. `otherProgram`: see `standIns().realEnv`. */
const realEnvWith = (otherProgram: string): Record<string, string> => (WIN
  ? { SystemRoot: process.env.SystemRoot ?? 'C:\\Windows', PATH: process.env.PATH ?? '', STAND_IN_OTHER: otherProgram }
  : { PATH: process.env.PATH ?? '', DISPLAY: ':0', STAND_IN_OTHER: otherProgram });

/** The stand-in for a tool's program. It starts a program of the tool's own (the same Node) and one that is not (what
 *  a browser is to a real sign-in), both on their own feet as a real tool's are, writes down who is who, and then
 *  waits. All three end by themselves when the file `stand-in.stop` appears next to the tool, or after five minutes:
 *  a test never has to stop one of them by its number. */
export const STAND_IN = `
const { spawn } = require('node:child_process');
const { existsSync, writeFileSync } = require('node:fs');
const { tmpdir } = require('node:os');
const { join } = require('node:path');
const stop = join(__dirname, 'stand-in.stop');
const env = { ...process.env, STAND_IN_STOP: stop };
const far = { stdio: 'ignore', detached: true, windowsHide: true, cwd: tmpdir(), env };
const wait = 'const fs = require("node:fs"); const end = Date.now() + 300000; setInterval(() => { if (fs.existsSync(process.argv[1]) || Date.now() > end) process.exit(0); }, 150)';
const kid = spawn(process.execPath, ['-e', wait, stop], far);
const other = process.platform === 'win32'
  ? spawn(process.env.STAND_IN_OTHER, ['-e', wait, stop], far)
  : spawn(process.env.STAND_IN_OTHER, ['-c', 'i=0; while [ ! -e "$STAND_IN_STOP" ] && [ $i -lt 1500 ]; do sleep 0.2; i=$((i+1)); done'], far);
// a stand-in that cannot start says why, so that the test fails at once and with the reason
other.on('error', (e) => { writeFileSync(join(__dirname, 'stand-in.error'), String(e)); process.exit(1); });
writeFileSync(join(__dirname, 'stand-in.json'), JSON.stringify({ tool: process.pid, kid: kid.pid, other: other.pid, cwd: process.cwd(), args: process.argv.slice(2) }));
const end = Date.now() + 300000;
setInterval(() => { if (existsSync(stop) || Date.now() > end) process.exit(0); }, 150);
`;

export interface StandIn { tool: number; kid: number; other: number; cwd: string; args: string[] }

export const alive = (pid: number | undefined): boolean => {
  if (!pid) return false;
  try { process.kill(pid, 0); return true; } catch { return false; }
};
export const sleep = (ms: number) => new Promise<void>((r) => { setTimeout(r, ms); });
/** How long a test waits for a real program to start, or for a window to be closed (fix round 7, W-1). ScrutifAI
 *  gives the closing of a window up to 30 s itself (src/agents/terminal.ts), so a test waits longer than that: on a
 *  busy PC the start of PowerShell alone can take several seconds. A test that passes does not wait any longer. */
export const SLOW_MS = 60_000;
export async function until(what: () => boolean, ms = 30_000): Promise<boolean> {
  for (const end = Date.now() + ms; Date.now() < end;) { if (what()) return true; await sleep(50); }
  return what();
}

/** What one test starts. `end` leaves nothing running, whatever the test did: the stand-ins are told to end by a
 *  file, and only a program this test holds itself is stopped directly. */
export function standIns() {
  const seen = new Set<number>();
  const dirs = new Set<string>();
  const held: ChildProcess[] = [];
  const launched: ChildProcess[] = [];
  /** openTerminal's `launch`: the window's real start, with no window on the screen. Windows: the real start line with
   *  one word more, `start /b`, which keeps the window's cmd.exe in the launcher's own console, and that console is
   *  hidden. Everything else is what a real window gets: the program, the quoting, the folder, the script.
   *  `from`: the folder ScrutifAI was started in, which a start that names no folder of its own would use. */
  const hiddenFrom = (from?: string) => (spec: TerminalSpec, env: NodeJS.ProcessEnv): ChildProcess => {
    const o = launchOptions(spec, env);
    const child = WIN
      ? spawn(spec.file, spec.args.flatMap((a) => (a === '/wait' ? [a, '/b'] : [a])), { ...o, cwd: o.cwd ?? from, detached: false, windowsHide: true })
      : spawn('/bin/sh', [spec.script.path], { ...o, cwd: o.cwd ?? from });
    held.push(child);
    launched.push(child);
    return child;
  };
  const hidden = hiddenFrom();
  /** Wait for the stand-in that the planted tool `entry` started (a new one when `not` names the one before).
   *  `giveUp`: stop waiting when this turns true (something else was started in its place). */
  const started = async (entry: string, not?: StandIn, giveUp: () => boolean = () => false): Promise<StandIn> => {
    dirs.add(dirname(entry));
    const file = join(dirname(entry), 'stand-in.json');
    const failed = join(dirname(entry), 'stand-in.error');
    let got: StandIn | undefined;
    const ok = await until(() => {
      if (existsSync(failed)) return true;
      try { got = existsSync(file) ? JSON.parse(readFileSync(file, 'utf8')) as StandIn : undefined; } catch { got = undefined; }
      return Boolean(got && got.tool !== not?.tool && got.other && alive(got.tool)) || giveUp();
    }, SLOW_MS);
    if (existsSync(failed)) {
      // the program of its own that the tool did start is still there: `end` waits for it like for any other
      try { const g = JSON.parse(readFileSync(file, 'utf8')) as StandIn; for (const pid of [g.tool, g.kid]) if (pid) seen.add(pid); } catch { /* nothing was written */ }
      throw new Error(`the stand-in tool could not start its other program: ${readFileSync(failed, 'utf8')}`);
    }
    if (!ok || !got || giveUp()) throw new Error('the stand-in tool did not start');
    for (const pid of [got.tool, got.kid, got.other]) seen.add(pid);
    return got;
  };
  /** A program that has nothing to do with ScrutifAI. */
  const bystander = (): number => {
    const child = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], { stdio: 'ignore', windowsHide: true });
    held.push(child);
    return child.pid!;
  };
  /** The other program of this test: a file of its own, taken away in `end`. */
  let mine: string | undefined;
  const realEnv = (): Record<string, string> => realEnvWith(mine ??= other());
  const end = async (...entries: string[]) => {
    for (const e of entries) dirs.add(dirname(e));
    for (const d of dirs) { try { writeFileSync(join(d, 'stand-in.stop'), ''); } catch { /* the folder is gone */ } }
    for (const c of held) c.kill();
    await until(() => ![...seen].some(alive), 15_000);
    // Windows keeps a program's file a moment after the program ended. A file that still cannot go is taken away
    // when this test process ends, or by the next run.
    if (WIN && mine) { const file = mine; await until(() => takeAway(file), 3000); }
  };
  return { hidden, hiddenFrom, started, bystander, end, launched, realEnv };
}
