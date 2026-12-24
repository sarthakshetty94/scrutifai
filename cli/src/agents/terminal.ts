// A window on the PC for a command the user must see and answer: a tool's own sign-in (spec A3).
// Windows: a new console window. Linux: the desktop's terminal, when there is a desktop. With neither, the command
// runs in the helper's own window (the one `scrutifai up` keeps open).
//
// The command is the tool's real program (its JavaScript file under Node, or its executable) and fixed words like
// `auth login`. Nothing from a request is ever part of it, and `terminalSpec` refuses anything that is not plain.
//
// ScrutifAI closes the window it opened (fix round 5, W2): when the wait for the sign-in ends, when the sign-in is
// done, when ScrutifAI closes, and before it opens a new window for the same sign-in. It closes that window only:
//   Windows: the window is started with `start /wait`, so the program ScrutifAI starts (the launcher) lives as long as
//     the window. Closing goes from that one process number down to the programs it started, and takes only cmd.exe,
//     the window's own console, this Node and programs in ~/.scrutifai/agents (the tool). Anything else the tool
//     started (a browser) is left alone. Before anything is stopped the launcher must still be the one ScrutifAI
//     started: the same number, the window's own script in its command line, started at the time ScrutifAI wrote
//     down. A child counts only when it was started after its parent, so a number Windows gave to a new program is
//     never taken for a child. (`taskkill /T` checks none of this.)
//   Linux: the window's script writes down its own process number and then becomes the tool (`exec`), and it carries
//     a mark of this one window in its environment. Only that number is stopped, and only while it carries the mark.
// Measured (2026-12-22) with stand-in programs, test/sign-in-window.test.ts: on Windows 11, and on Linux in a
// container (Node 22, no desktop). One real window was opened and closed on Windows 11 with a stand-in for the tool:
// it came up in the given folder with the lines, and the close took it away in about 2.5 s (most of that is the start
// of PowerShell). NOT run: a real Linux desktop terminal, and a window that Windows Terminal hosts.
import { spawn, type ChildProcess, type SpawnOptions } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join, win32 } from 'node:path';
import { childEnv, launchOf, NO_PROGRAMS_FROM_CWD, runCommand, spawnSpec, system32, systemRoot, type Ctx } from '../env.ts';
import { agentsDir } from './store.ts';

export interface TerminalSpec {
  file: string; args: string[]; verbatim: boolean;
  /** The folder the launcher starts in: ScrutifAI's own, never the folder ScrutifAI was started in. */
  cwd: string;
  /** The window's script: the folder to start in, the lines to say first, then the command. */
  script: { path: string; content: string };
  /** Linux: the file the script writes its own process number to. */
  pidFile?: string;
}

export interface TerminalOpts {
  /** The folder the command starts in. */
  cwd?: string;
  /** Plain lines the window says before the command starts. */
  lines?: string[];
  /** Linux: the mark this window's programs carry in their environment. */
  id?: string;
}

export interface OpenOpts extends TerminalOpts {
  /** A stand-in for the start of the window (tests run the window's script with no window on the screen). */
  launch?: (spec: TerminalSpec, env: NodeJS.ProcessEnv) => ChildProcess;
}

/** A sign-in that ScrutifAI started: where it runs, and how to close it. Closing twice is fine. */
export interface SignInWindow {
  where: 'window' | 'here';
  close: () => Promise<void>;
}

// How each Linux terminal takes a command to run.
const LINUX_TERMINALS: [string, string][] = [
  ['x-terminal-emulator', '-e'], ['gnome-terminal', '--'], ['konsole', '-e'], ['xfce4-terminal', '-x'], ['xterm', '-e'],
];

// A word of the command (auth, login): plain. A path in a .cmd script: nothing cmd.exe would read as more than text.
const PLAIN_WORD = /^[A-Za-z0-9._=:/-]+$/;
const BAD_IN_SCRIPT = /["%!^&|<>\r\n]/;
// A line the window says: words and the few signs a sentence needs. None of them means anything to cmd.exe, or to sh
// between double quotes. `echo on` and `echo off` would switch cmd.exe's echo instead of saying the word.
const PLAIN_LINE = /^[A-Za-z0-9 .,:'-]+$/;
const plainLine = (l: string) => PLAIN_LINE.test(l) && !/^\s*(on|off)\s*$/i.test(l);
// A path in a sh script stands between single quotes.
const BAD_IN_SH = /['\r\n\0]/;

const keyOf = (title: string) => title.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '') || 'sign-in';

/** How to open the window, or null when this PC has no window to open or the command is not plain (the command then
 *  runs in this window). */
export function terminalSpec(ctx: Ctx, title: string, file: string, args: string[], opts: TerminalOpts = {}): TerminalSpec | null {
  if (!args.every((a) => PLAIN_WORD.test(a))) return null;
  const lines = opts.lines ?? [];
  if (!lines.every(plainLine) || opts.id !== undefined && !PLAIN_WORD.test(opts.id)) return null;
  const real = launchOf(file, ctx.platform);
  // One script per sign-in, named after it, so two sign-ins at once never share a file.
  const base = join(agentsDir(ctx), keyOf(title));
  if (ctx.platform === 'win32') {
    const script = `${base}.cmd`;
    const paths = real ? [real.file, ...real.args] : [file];
    // Windows' own programs by their full path (fix round 6, V-1). Windows looks for a bare `cmd.exe` in the current
    // folder first, and ScrutifAI can be started in a folder someone else filled. `start` looks the same way, from the
    // launcher's folder: so the launcher also starts in ScrutifAI's own folder (`cwd` below).
    const cmd = system32('cmd.exe', ctx.env);
    const chcp = system32('chcp.com', ctx.env);
    if ([script, cmd, chcp, ...paths, ...(opts.cwd ? [opts.cwd] : [])].some((p) => BAD_IN_SCRIPT.test(p))) return null;
    const line = [...paths.map((p) => `"${p}"`), ...args].join(' ');
    const before = [
      ...(opts.cwd ? [`cd /d "${opts.cwd}" || exit /b 1`] : []),
      ...lines.map((l) => `echo ${l}`), ...(lines.length ? ['echo.'] : []),
    ];
    return {
      file: cmd,
      // `start /wait`: this cmd.exe stays for as long as the window is open. ScrutifAI closes the window by it.
      // `/s` and the doubled quotes (V-3): cmd.exe takes off the outer pair and keeps the inner one, so the script's
      // path stays one path. With one pair, cmd.exe drops it when the path holds ( ) @ , ; or = and runs the part
      // before that sign as a command.
      args: ['/d', '/c', 'start', '/wait', `"${title.replace(/[^A-Za-z0-9 ]/g, '')}"`, `"${cmd}"`, '/s', '/k', `""${script}""`],
      verbatim: true,
      cwd: dirname(script),
      // The script is written as UTF-8, and cmd.exe reads a script in the console's own code page: `chcp 65001` makes
      // it read the lines after it as UTF-8, so a home folder with other letters in its name works (V-2).
      // `call` is needed only for a .cmd file that is not an npm shim (a tool the user installed another way).
      script: { path: script, content: ['@echo off', `"${chcp}" 65001 >nul`, ...before, `${real ? '' : 'call '}${line}`, ''].join('\r\n') },
    };
  }
  if (ctx.platform === 'linux') {
    // No desktop session (a server, an SSH window): there is no window to open.
    if (!ctx.env.DISPLAY && !ctx.env.WAYLAND_DISPLAY) return null;
    const script = `${base}.sh`;
    const pidFile = `${base}.pid`;
    const cmd = real ? [real.file, ...real.args] : [file];
    if ([script, pidFile, ...cmd, ...(opts.cwd ? [opts.cwd] : [])].some((p) => BAD_IN_SH.test(p))) return null;
    const q = (s: string) => `'${s}'`;
    const content = [
      '#!/bin/sh',
      // `exec` below keeps this number: it becomes the tool's.
      `echo "$$" > ${q(pidFile)}`,
      ...(opts.id ? [`export SCRUTIFAI_SIGN_IN=${q(opts.id)}`] : []),
      ...(opts.cwd ? [`cd ${q(opts.cwd)} || exit 1`] : []),
      ...lines.map((l) => `echo "${l}"`), ...(lines.length ? ['echo'] : []),
      `exec ${[...cmd, ...args].map(q).join(' ')}`, '',
    ].join('\n');
    for (const [name, flag] of LINUX_TERMINALS) {
      const term = ctx.which(name);
      if (term) return { file: term, args: [flag, '/bin/sh', script], verbatim: false, cwd: dirname(script), script: { path: script, content }, pidFile };
    }
  }
  return null;
}

// ---- closing a window ScrutifAI opened ----------------------------------------------------------------------------

/** What ScrutifAI writes down about a window it opened (<sign-in>.window.json), so that a window left open by a
 *  ScrutifAI that was closed the hard way can be closed by the next one. `pid` and `at`: the launcher's process number
 *  and when it was started. `id`: the window's mark (Linux). `owner`: the ScrutifAI that opened it. Which script and
 *  which programs make up the window is never read from this file. */
interface WindowRecord { pid: number; at: number; id: string; owner: number }

const recordOf = (script: string) => script.replace(/\.(cmd|sh)$/, '.window.json');
const scriptOf = (record: string, platform: NodeJS.Platform) => record.replace(/\.window\.json$/, platform === 'win32' ? '.cmd' : '.sh');

function readRecord(path: string): WindowRecord | null {
  try {
    const r = JSON.parse(readFileSync(path, 'utf8')) as Partial<WindowRecord>;
    const whole = (n: unknown): n is number => typeof n === 'number' && Number.isInteger(n) && n > 0;
    if (!whole(r.pid) || !whole(r.at) || typeof r.id !== 'string' || !PLAIN_WORD.test(r.id)) return null;
    return { pid: r.pid, at: r.at, id: r.id, owner: whole(r.owner) ? r.owner : 0 };
  } catch { return null; }
}

/** The programs a sign-in window is made of on Windows. A folder ends with a backslash. */
function windowsOwn(ctx: Ctx, file?: string): string[] {
  const root = systemRoot(ctx.env);
  const real = file ? launchOf(file, 'win32') : null;
  return [...new Set([
    system32('cmd.exe', ctx.env), win32.join(root, 'SysWOW64', 'cmd.exe'), system32('conhost.exe', ctx.env), system32('chcp.com', ctx.env),
    process.execPath, ...(real ? [real.file] : []), `${agentsDir(ctx)}\\`,
  ])];
}

// Fixed text. What to close comes in through the environment and is never part of the command.
// Nothing is stopped unless the first process is the one ScrutifAI started (its number, the mark in its command line,
// its start time). A child counts when it was started after its parent and is one of the allowed programs. Right
// before each stop the number is checked once more against the start time it had.
const CLOSE_PS = [
  '$ErrorActionPreference = \'Stop\';',
  '$root = [int]$env:SCRUTIFAI_CLOSE_PID;',
  '$mark = [string]$env:SCRUTIFAI_CLOSE_MARK;',
  '$at = [double]$env:SCRUTIFAI_CLOSE_AT;',
  '$allow = @(([string]$env:SCRUTIFAI_CLOSE_ALLOW).Split(\'|\') | Where-Object { $_ });',
  'if ($root -le 0 -or -not $mark) { \'refused\'; exit 0 };',
  '$all = @(Get-CimInstance Win32_Process -Property ProcessId,ParentProcessId,CreationDate,CommandLine,ExecutablePath);',
  '$r = $all | Where-Object { $_.ProcessId -eq $root } | Select-Object -First 1;',
  'if (-not $r) { \'gone\'; exit 0 };',
  '$born = ($r.CreationDate.ToUniversalTime() - [datetime]\'1970-01-01\').TotalMilliseconds;',
  'if (-not $r.CommandLine -or $r.CommandLine.IndexOf($mark, [StringComparison]::OrdinalIgnoreCase) -lt 0 -or [math]::Abs($born - $at) -gt 20000) { \'not ours\'; exit 0 };',
  '$mine = New-Object System.Collections.ArrayList;',
  '[void]$mine.Add($r);',
  'for ($i = 0; $i -lt $mine.Count; $i++) {',
  '  $p = $mine[$i];',
  '  foreach ($c in $all) {',
  '    if ($c.ParentProcessId -ne $p.ProcessId -or $c.ProcessId -eq $p.ProcessId -or $c.CreationDate -lt $p.CreationDate -or -not $c.ExecutablePath) { continue };',
  '    $ok = $false;',
  '    foreach ($a in $allow) { if ($a.EndsWith(\'\\\')) { if ($c.ExecutablePath.StartsWith($a, [StringComparison]::OrdinalIgnoreCase)) { $ok = $true } } elseif ($c.ExecutablePath -ieq $a) { $ok = $true } };',
  '    if ($ok) { [void]$mine.Add($c) }',
  '  }',
  '};',
  '$n = 0;',
  'foreach ($p in $mine) {',
  '  $g = Get-Process -Id $p.ProcessId -ErrorAction SilentlyContinue;',
  '  if ($g -and [math]::Abs(($g.StartTime - $p.CreationDate).TotalMilliseconds) -lt 1000) { Stop-Process -InputObject $g -Force -ErrorAction SilentlyContinue; $n++ }',
  '};',
  '\'closed \' + $n',
].join(' ');

/** Close a window's programs on Windows, from the launcher down. Does nothing when the launcher is not the one
 *  ScrutifAI started. */
async function closeOnWindows(ctx: Ctx, pid: number, at: number, mark: string, own: string[]): Promise<void> {
  const ps = system32(win32.join('WindowsPowerShell', 'v1.0', 'powershell.exe'), ctx.env);
  const env = { ...childEnv(ctx.env), SCRUTIFAI_CLOSE_PID: String(pid), SCRUTIFAI_CLOSE_AT: String(at), SCRUTIFAI_CLOSE_MARK: mark,
    SCRUTIFAI_CLOSE_ALLOW: own.join('|') };
  // Started in PowerShell's own folder, not in the folder ScrutifAI was started in.
  const r = await runCommand(ps, ['-NoProfile', '-NonInteractive', '-Command', CLOSE_PS], ctx.env, { env, timeoutMs: 30_000, cwd: win32.dirname(ps) });
  if (r.code !== 0) ctx.out('ScrutifAI could not close the sign-in window. You can close it yourself.');
}

/** Close a window's tool on Linux: the number its script wrote down, while that program still carries the mark. */
async function closeOnLinux(pidFile: string, id: string): Promise<void> {
  let pid: number;
  try { pid = Number(readFileSync(pidFile, 'utf8').trim()); } catch { return; }
  if (!Number.isInteger(pid) || pid <= 1) return;
  const ours = () => {
    try { return readFileSync(`/proc/${pid}/environ`, 'latin1').split('\0').includes(`SCRUTIFAI_SIGN_IN=${id}`); } catch { return false; }
  };
  for (const [signal, ms] of [['SIGTERM', 3000], ['SIGKILL', 1000]] as const) {
    if (!ours()) return;
    try { process.kill(pid, signal); } catch { return; }
    for (const end = Date.now() + ms; Date.now() < end && ours();) await new Promise((r) => { setTimeout(r, 100); });
  }
}

/** Close the window `r` describes, if it is still the window ScrutifAI opened. `record`: where it is written down. */
async function closeKnown(ctx: Ctx, record: string, r: WindowRecord, file?: string): Promise<void> {
  const script = scriptOf(record, ctx.platform);
  if (ctx.platform === 'win32') await closeOnWindows(ctx, r.pid, r.at, script, windowsOwn(ctx, file));
  else await closeOnLinux(script.replace(/\.sh$/, '.pid'), r.id);
}

/** Close the window a record names (one this ScrutifAI does not hold itself), and forget the record. The close takes
 *  a moment, and a new window may write its own record under the same name meanwhile (fix round 6, V-5): the record
 *  is taken away only when it still names the window that was closed. */
async function closeRecorded(ctx: Ctx, record: string, file?: string): Promise<void> {
  const r = readRecord(record);
  if (r) await closeKnown(ctx, record, r, file);
  const now = readRecord(record);
  if (!now || now.id === r?.id) rmSync(record, { force: true });
}

// The sign-ins this ScrutifAI has open now, by their record file.
const OPEN = new Map<string, SignInWindow>();

/** Close every sign-in window this ScrutifAI still has open (the helper's end). */
export async function closeSignInWindows(): Promise<void> {
  await Promise.all([...OPEN.values()].map((w) => w.close()));
}

function running(pid: number): boolean {
  try { process.kill(pid, 0); return true; } catch { return false; }
}

/** Close the sign-in windows an earlier ScrutifAI on this PC left open (it was closed the hard way). A window whose
 *  ScrutifAI still runs is left alone. */
export function closeLeftWindows(ctx: Ctx): Promise<void> {
  const run = (async () => {
    let names: string[];
    try { names = readdirSync(agentsDir(ctx)).filter((n) => n.endsWith('.window.json')); } catch { return; }
    await Promise.all(names.map(async (name) => {
      const record = join(agentsDir(ctx), name);
      if (OPEN.has(record)) return;
      const owner = readRecord(record)?.owner;
      if (owner && owner !== process.pid && running(owner)) return;
      await closeRecorded(ctx, record).catch(() => undefined);
    }));
  })();
  sweeping = Promise.allSettled([sweeping, run]).then(() => undefined);
  return run;
}

// The sweeps of left windows that still run. The helper starts one and does not wait for it: a new window does (V-5).
let sweeping: Promise<void> = Promise.resolve();

const ended = (child: ChildProcess) => child.exitCode !== null || child.signalCode !== null;

/** How the window's launcher is started: apart from this window, and in ScrutifAI's own folder (V-1). */
export function launchOptions(spec: TerminalSpec, env: NodeJS.ProcessEnv): SpawnOptions {
  return { env, cwd: spec.cwd, stdio: 'ignore', detached: true, windowsVerbatimArguments: spec.verbatim };
}

function launch(spec: TerminalSpec, env: NodeJS.ProcessEnv): ChildProcess {
  return spawn(spec.file, spec.args, launchOptions(spec, env));
}

/** The command in this window, when no other can be opened. */
function openHere(ctx: Ctx, title: string, file: string, args: string[], opts: OpenOpts): SignInWindow {
  ctx.out(`${title}:`);
  for (const line of opts.lines ?? []) ctx.out(line);
  let child: ChildProcess | undefined;
  const at = Date.now();
  try {
    const s = spawnSpec(file, args, ctx.platform);
    child = spawn(s.file, s.args, { env: childEnv(ctx.env), stdio: 'inherit', cwd: opts.cwd, windowsVerbatimArguments: s.verbatim });
    child.on('error', (e) => ctx.out(`The sign-in could not start: ${e.message}`));
  } catch (e) { ctx.out(`The sign-in could not start: ${(e as Error).message}`); }
  const key = `here:${randomUUID()}`;
  let closing: Promise<void> | undefined;
  const win: SignInWindow = { where: 'here', close: () => closing ??= (async () => {
    try {
      if (!child?.pid || ended(child)) return;
      if (ctx.platform !== 'win32') { child.kill('SIGTERM'); return; }
      // Windows stops one process at a time, and a tool can be two (codex.js starts codex.exe): closed as a window
      // is. The mark is the program's own file, which is in the command line ScrutifAI started it with.
      const real = launchOf(file, 'win32');
      await closeOnWindows(ctx, child.pid, at, real ? real.args[0] ?? real.file : file, windowsOwn(ctx, file)).catch(() => undefined);
    } finally { OPEN.delete(key); }
  })() };
  OPEN.set(key, win);
  child?.once('exit', () => OPEN.delete(key));
  return win;
}

/** Run the command where the user can see it: a new `window`, or `here` (this window). A window that ScrutifAI opened
 *  before for the same sign-in (the same title) and that is still open is closed first. */
export async function openTerminal(ctx: Ctx, title: string, file: string, args: string[], opts: OpenOpts = {}): Promise<SignInWindow> {
  const id = randomUUID();
  const spec = terminalSpec(ctx, title, file, args, { cwd: opts.cwd, lines: opts.lines, id });
  if (!spec) return openHere(ctx, title, file, args, opts);
  const record = recordOf(spec.script.path);
  // A sweep of left windows that still runs ends first: it and this window would meet at the same record.
  await sweeping;
  // One window per sign-in: an older one would also hold what the new one needs (Codex's sign-in keeps port 1455).
  const earlier = OPEN.get(record);
  if (earlier) await earlier.close(); else await closeRecorded(ctx, record, file).catch(() => undefined);
  mkdirSync(dirname(spec.script.path), { recursive: true });
  writeFileSync(spec.script.path, spec.script.content, 'utf8');
  if (spec.pidFile) rmSync(spec.pidFile, { force: true });
  const at = Date.now();
  let child: ChildProcess | undefined;
  try {
    child = (opts.launch ?? launch)(spec, { ...childEnv(ctx.env), ...NO_PROGRAMS_FROM_CWD });
    child.on('error', (e) => ctx.out(`The sign-in window could not open: ${e.message}`));
    child.unref();
  } catch (e) { ctx.out(`The sign-in window could not open: ${(e as Error).message}`); }
  const mine: WindowRecord | undefined = child?.pid ? { pid: child.pid, at, id, owner: process.pid } : undefined;
  if (mine) writeFileSync(record, JSON.stringify(mine), 'utf8');
  let closing: Promise<void> | undefined;
  // The window stays in OPEN until it is gone, so the helper's end waits for a close that is under way.
  const win: SignInWindow = { where: 'window', close: () => closing ??= (async () => {
    try {
      if (!child || !mine) return;
      // This window is closed by what ScrutifAI itself remembers of it, never by what the file says now: another
      // ScrutifAI on this PC may have opened its own window for the same sign-in and written its own record there.
      // Windows: when the launcher has ended, the user closed the window, and its number may be another program's.
      if (!(ctx.platform === 'win32' && ended(child))) await closeKnown(ctx, record, mine, file).catch(() => undefined);
      if (readRecord(record)?.id === id) rmSync(record, { force: true });
    } finally { if (OPEN.get(record) === win) OPEN.delete(record); }
  })() };
  OPEN.set(record, win);
  return win;
}
