// Everything that touches the outside world (home folder, PATH, child commands, the browser, output) goes through a
// Ctx, so tests can point it at a temp folder and fake commands.
import { spawn, type ChildProcess } from 'node:child_process';
import { existsSync, readFileSync, statSync } from 'node:fs';
import { homedir } from 'node:os';
import { basename, delimiter, dirname, isAbsolute, join, posix, resolve, win32 } from 'node:path';
import { createInterface } from 'node:readline';

export interface RunResult { code: number; stdout: string; stderr: string; timedOut?: boolean }

export interface RunOptions {
  /** Start the command apart from this window, so a Ctrl+C typed here does not reach it. */
  detached?: boolean;
  /** The command's environment, in place of this one's. */
  env?: NodeJS.ProcessEnv;
  /** The folder the command starts in, in place of the one ScrutifAI was started in. */
  cwd?: string;
  /** Stop the command when it takes longer than this. */
  timeoutMs?: number;
  /** Stop the command when this aborts (ScrutifAI is closing). */
  signal?: AbortSignal;
  /** Called with each piece of the command's output as it comes (both streams), for a long command whose progress
   *  is shown while it runs. The whole output is still in the result. */
  onOutput?: (text: string) => void;
}

export interface Ctx {
  home: string;
  /** %APPDATA% on Windows; on other systems unused (kept equal to home). */
  appData: string;
  cwd: string;
  platform: NodeJS.Platform;
  env: NodeJS.ProcessEnv;
  out: (line: string) => void;
  /** Full path of a command on PATH, or null. */
  which: (cmd: string) => string | null;
  /** Run a command to the end (no shell), capturing its output. `timeoutMs` stops it when it takes longer. */
  run: (file: string, args: string[], opts?: RunOptions) => Promise<RunResult>;
  openUrl: (url: string) => void;
  /** Open ScrutifAI on this PC in a window of its own (`appWindowCommand`). When this PC has no program for one, or
   *  it cannot start, the address is opened with `openUrl`. Says which of the two it was, so the caller's line is
   *  true. The answer comes once the window's program has started or has failed to: a command that ends right after
   *  (`open`, `connect`) would otherwise be gone before the browser could be opened in its place. */
  openApp: (url: string) => Promise<'window' | 'browser'>;
  /** Ask a question on the terminal and give the line that was typed. null: there is nobody to ask (no terminal, or
   *  the question was left with Ctrl+C). A Ctx without it has nobody to ask either. */
  ask?: (question: string) => Promise<string | null>;
  /** Start a program with a window of its own and leave it running (Docker Desktop). True when it started. A Ctx
   *  without it starts no such program. */
  start?: (file: string, args: string[]) => Promise<boolean>;
}

// A Windows folder as an environment may name it: a full path on a drive, with nothing cmd.exe reads as more than text.
const DRIVE_PATH = /^[A-Za-z]:\\[^"%!^&|<>\r\n/]*$/;

/** A full Windows path on a drive, with nothing in it that cmd.exe reads as more than text. */
export function isDrivePath(v: unknown): v is string {
  return typeof v === 'string' && DRIVE_PATH.test(v);
}

/** The Windows folder, to start Windows' own programs by their full path. Windows looks for a bare name (cmd.exe,
 *  icacls) in the current folder first, and that can be a folder someone else filled (fix round 6, V-1). The
 *  environment's SystemRoot counts only when it is a full path on a drive. Anything else: C:\Windows. */
export function systemRoot(env: NodeJS.ProcessEnv = process.env): string {
  for (const name of ['systemroot', 'windir']) {
    const v = Object.entries(env).find(([k]) => k.toLowerCase() === name)?.[1];
    if (typeof v === 'string' && DRIVE_PATH.test(v)) return v;
  }
  return 'C:\\Windows';
}

/** The full path of one of Windows' own programs: <SystemRoot>\System32\<name>. */
export function system32(name: string, env: NodeJS.ProcessEnv = process.env): string {
  return win32.join(systemRoot(env), 'System32', name);
}

/** The first file with this name in the folders of PATH. A PATH entry that is not a full path (`.`, `bin`) is left
 *  out: it would mean the folder ScrutifAI was started in, which can hold someone else's files. */
export function whichOnPath(cmd: string, env: NodeJS.ProcessEnv = process.env, platform = process.platform): string | null {
  const full = platform === 'win32' ? win32.isAbsolute : posix.isAbsolute;
  const dirs = (env.PATH ?? env.Path ?? '').split(delimiter).filter((d) => d && full(d));
  const exts = platform === 'win32'
    ? (env.PATHEXT ?? '.COM;.EXE;.BAT;.CMD').split(';').filter(Boolean).map((e) => e.toLowerCase())
    : [''];
  for (const d of dirs) {
    for (const e of exts) {
      const p = join(d, cmd + e);
      try { if (existsSync(p) && statSync(p).isFile()) return p; } catch { /* unreadable entry */ }
    }
  }
  return null;
}

/** Docker Desktop's own folder of commands (docker.exe and what it starts), when the docker command is in it:
 *  under the folder the environment names as ProgramFiles (installed for all users) or LOCALAPPDATA (for this user),
 *  each taken only when it is a full path on a drive. Windows only, null otherwise.
 *  Docker's installer puts this folder on PATH, but a window that was open before the install, and the desktop app,
 *  still have the PATH from before. `defaultCtx` adds the folder at the end of PATH when no docker command is on it,
 *  so "run this again" and the app's Check again find a Docker Desktop that was just installed. */
export function dockerDesktopBin(env: NodeJS.ProcessEnv = process.env, platform: NodeJS.Platform = process.platform,
  isFile: (path: string) => boolean = fileIsThere): string | null {
  if (platform !== 'win32') return null;
  for (const [name, ...under] of [['programfiles', 'Docker', 'Docker'], ['localappdata', 'Programs', 'DockerDesktop']] as const) {
    const dir = Object.entries(env).find(([k]) => k.toLowerCase() === name)?.[1];
    if (!isDrivePath(dir)) continue;
    const bin = win32.join(dir, ...under, 'resources', 'bin');
    if (isFile(win32.join(bin, 'docker.exe'))) return bin;
  }
  return null;
}

/** PATH without the folders npm adds for a start through npx that are not the user's own. Windows only.
 *
 *  Started through npx, npm puts on PATH, before the PC's own folders: its cache folder for this package
 *  (`...\_npx\<id>\node_modules\.bin`), then `node_modules\.bin` of the folder the command was started in and of
 *  every folder above it, up to the drive (`C:\node_modules\.bin`). On Windows any signed-in user can make
 *  `C:\node_modules`, so a `docker.cmd` put there by someone else would be the Docker this command finds.
 *
 *  Dropped: every entry that ends in `node_modules\.bin` and is not inside the user's home folder (one that is not a
 *  full path is the start folder's: dropped too). Nothing this command looks for lives there: Docker, npm and the AI
 *  tools are in the PC's own folders or in the user's. Also dropped: ScrutifAI's own guard folder
 *  (`<home>\.scrutifai\local\node_modules\.bin`, shortcut.ts): its `node.cmd` is for npm's start of this command
 *  only, not for the programs this command starts.
 *  Kept: every other entry, in its order. That includes npx's cache folder and the user's projects inside the home
 *  folder, which only the user can write to. A home folder that is a whole drive counts as none. */
export function cleanPath(path: string, home: string, platform: string = process.platform): string {
  if (platform !== 'win32' || !path) return path;
  const norm = (p: string) => win32.normalize(p.trim().replace(/^"(.*)"$/, '$1')).replace(/\\+$/, '').toLowerCase();
  const own = norm(home);
  const inside = own !== '' && win32.isAbsolute(own) && win32.parse(`${own}\\`).root.toLowerCase() !== `${own}\\` ? `${own}\\` : null;
  const guard = inside ? `${inside}.scrutifai\\local\\node_modules\\.bin` : null;
  return path.split(';').filter((entry) => {
    const p = norm(entry);
    if (!/(^|\\)node_modules\\\.bin$/.test(p)) return true;
    return inside !== null && p.startsWith(inside) && p !== guard;
  }).join(';');
}

/** The real program behind an npm command shim (tool.cmd): the JavaScript file it starts with Node, or its .exe.
 *  null when the file is not such a shim or its program is not there. With this, a tool that npm installed is started
 *  with an argument list and no shell, so no argument can ever be read as a command. */
export function shimTarget(file: string): { file: string; args: string[] } | null {
  let text: string;
  try { text = readFileSync(file, 'utf8').slice(0, 16_384); } catch { return null; }
  const dir = dirname(file);
  // SET "NAME=value" lines: the first one of each name (npm.cmd sets its own files this way).
  const vars = new Map<string, string>();
  for (const m of text.matchAll(/^\s*SET\s+"([A-Za-z_][A-Za-z0-9_]*)=([^"\r\n]*)"/gim)) {
    if (!vars.has(m[1].toUpperCase())) vars.set(m[1].toUpperCase(), m[2]);
  }
  // The line that passes the arguments on: [ "<interpreter>" ] "<program>" %*
  const run = text.split(/\r?\n/).reverse().map((l) => /(?:"([^"]+)"\s+)?"([^"]+)"\s+%\*\s*$/.exec(l)).find(Boolean);
  if (!run) return null;
  const expand = (raw: string): string | null => {
    let v = raw.replace(/%([A-Za-z_][A-Za-z0-9_]*)%/g, (whole, name: string) => (name.toLowerCase() === 'dp0' ? whole : vars.get(name.toUpperCase()) ?? whole));
    const here = /^(?:%dp0%|%~dp0)[\\/]?(.*)$/i.exec(v);
    if (here) v = resolve(dir, ...here[1].split(/[\\/]+/).filter(Boolean));
    return v.includes('%') ? null : v;
  };
  const program = expand(run[2]);
  if (!program || !isAbsolute(program) || !existsSync(program)) return null;
  if (run[1] !== undefined) {
    const interpreter = expand(run[1]);
    if (!interpreter || !/^node(\.exe)?$/i.test(basename(interpreter.replace(/\\/g, '/')))) return null;
    return { file: process.execPath, args: [program] };
  }
  if (/\.exe$/i.test(program)) return { file: program, args: [] };
  if (JS_FILE.test(program)) return { file: process.execPath, args: [program] };
  return null;
}

const JS_FILE = /\.[cm]?js$/i;

/** The real program to start for a tool's file, with no shell: a JavaScript file under this Node, the program behind
 *  an npm .cmd shim, or the file itself. null for a .cmd or .bat file that is not such a shim. */
export function launchOf(file: string, platform = process.platform): { file: string; args: string[] } | null {
  if (JS_FILE.test(file)) return { file: process.execPath, args: [file] };
  if (platform === 'win32' && /\.(cmd|bat)$/i.test(file)) return shimTarget(file);
  return { file, args: [] };
}

const CMD_UNSAFE_ARG = /["&|<>^%!\s]/;
const CMD_UNSAFE_FILE = /["&|<>^%!\r\n]/;
export const CMD_REFUSED = 'Windows cannot start this tool safely with these settings.';

/** How to spawn a command. A .cmd or .bat file on Windows (Node refuses them without a shell) is started as the real
 *  program behind it when it is an npm shim. Only when it is not does it go through cmd.exe, and then every argument
 *  must be plain: cmd.exe has no safe quoting for `"`, and expands %NAME%. This throws for anything else, so no caller
 *  can pass a request's text to a shell. */
export function spawnSpec(file: string, args: string[], platform = process.platform):
  { file: string; args: string[]; verbatim: boolean } {
  // A JavaScript file (a tool's own entry, from its package.json) runs under this same Node, on every system.
  if (JS_FILE.test(file)) return { file: process.execPath, args: [file, ...args], verbatim: false };
  if (platform === 'win32' && /\.(cmd|bat)$/i.test(file)) {
    const real = shimTarget(file);
    if (real) return { file: real.file, args: [...real.args, ...args], verbatim: false };
    if (CMD_UNSAFE_FILE.test(file) || args.some((a) => typeof a !== 'string' || a === '' || CMD_UNSAFE_ARG.test(a))) throw new Error(CMD_REFUSED);
    const line = [/\s/.test(file) ? `"${file}"` : file, ...args].join(' ');
    return { file: system32('cmd.exe'), args: ['/d', '/s', '/c', `"${line}"`], verbatim: true };
  }
  return { file, args, verbatim: false };
}

/** Whether the start rule above takes this command (false: a .cmd or .bat file on Windows with an argument cmd.exe
 *  cannot be given safely). A caller that knows another way asks first, so it never counts a refusal as a failure. */
export function canStart(file: string, args: string[], platform = process.platform): boolean {
  try { spawnSpec(file, args, platform); return true; } catch { return false; }
}

/** For a program ScrutifAI starts in a folder that something else can write to (a team member's folder, a sign-in
 *  window). Windows looks for a program named without a folder in the current folder first. With this variable in
 *  the environment, cmd.exe and Node leave the current folder out: programs on PATH and programs named with a path
 *  start as before. It means nothing on other systems. Not for npm: a package's install script may name a file in
 *  its own folder. */
export const NO_PROGRAMS_FROM_CWD: Readonly<Record<string, string>> = { NoDefaultCurrentDirectoryInExePath: '1' };

/** The environment a child program gets: this one without the install's local token, which only the helper itself
 *  may hold (an agent, npm or a sign-in window has no use for it), and without the desktop app's shared value
 *  (local.ts linkForApp): a program that had it could write a line the app takes for this command's own. */
export function childEnv(env: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
  const { SCRUTIFAI_LOCAL_TOKEN: _token, SCRUTIFAI_HOST_APP_KEY: _key, ...rest } = env;
  return rest;
}

/** End a command that ran past its limit and has not ended, with the programs it started. Never call this for a
 *  command that has ended: its process number may be another program's by then. Windows: `taskkill /T /F`, by its full path
 *  under the Windows folder, ends the whole tree (ending only the command would leave a program it started running,
 *  with the command's output still open). Other systems: the command's process group when it was started as one
 *  (`detached`), else the command itself. */
function endTree(child: ChildProcess, group: boolean, env: NodeJS.ProcessEnv): void {
  const pid = child.pid;
  if (pid === undefined) return;
  const alone = () => { try { child.kill('SIGKILL'); } catch { /* gone */ } };
  if (process.platform !== 'win32') {
    if (!group) return alone();
    try { process.kill(-pid, 'SIGKILL'); } catch { alone(); }
    return;
  }
  try {
    const killer = spawn(system32('taskkill.exe', env), ['/pid', String(pid), '/T', '/F'], { stdio: 'ignore', windowsHide: true, shell: false, env: childEnv(env) });
    killer.on('error', alone);
    killer.unref();
  } catch { alone(); }
}

/** How long the answer waits, at the limit, for the command that is being ended to be gone. */
const LIMIT_GRACE_MS = 3000;

/** Run a command to the end. `timeoutMs` stops it (and says so) when it takes longer: the answer comes at the limit,
 *  with what the command said until then, also when a program it started keeps its output open. An environment the
 *  caller made itself (opts.env) is passed as it is. */
export function runCommand(file: string, args: string[], env: NodeJS.ProcessEnv = process.env, opts: RunOptions = {}): Promise<RunResult> {
  return new Promise((resolve) => {
    let s: ReturnType<typeof spawnSpec>;
    try { s = spawnSpec(file, args); } catch (e) { return resolve({ code: -1, stdout: '', stderr: (e as Error).message }); }
    const child = spawn(s.file, s.args, {
      env: opts.env ?? childEnv(env), windowsHide: true, windowsVerbatimArguments: s.verbatim, detached: opts.detached === true,
      ...(opts.cwd ? { cwd: opts.cwd } : {}),
    });
    let stdout = '';
    let stderr = '';
    let timedOut = false;
    const timer = opts.timeoutMs ? setTimeout(() => {
      timedOut = true;
      // The command is ended by its process number only while it has not ended: until then Node holds it, and the
      // number is its own. After its end the system may give that number to another program. A command that ended
      // before the limit and left a program behind that still holds its output is answered for here, at the limit.
      // That program is not ended: nothing here knows its number.
      const ended = child.exitCode !== null || child.signalCode !== null;
      if (!ended) endTree(child, opts.detached === true, env);
      // Not waiting for `close`: that comes only when every program that holds the output has ended. The answer
      // waits for the command itself to be gone, so the caller can use its folder again, but not for long.
      for (const stream of [child.stdin, child.stdout, child.stderr]) stream?.destroy();
      child.unref();
      const answer = () => { clearTimeout(late); end({ code: -1, stdout, stderr }); };
      const late = setTimeout(answer, LIMIT_GRACE_MS);
      if (ended) answer(); else child.once('exit', answer);
    }, opts.timeoutMs) : undefined;
    const stop = () => { child.kill(); };
    if (opts.signal?.aborted) stop(); else opts.signal?.addEventListener('abort', stop, { once: true });
    const end = (r: RunResult) => {
      if (timer) clearTimeout(timer);
      opts.signal?.removeEventListener('abort', stop);
      resolve(timedOut ? { ...r, code: -1, timedOut: true } : r);
    };
    const tell = (d: unknown) => { try { opts.onOutput?.(String(d)); } catch { /* the watcher's own trouble never stops the command */ } };
    child.stdout.on('data', (d) => { stdout += d; tell(d); });
    child.stderr.on('data', (d) => { stderr += d; tell(d); });
    child.on('error', (e) => end({ code: -1, stdout, stderr: stderr + String(e) }));
    child.on('close', (code) => end({ code: code ?? -1, stdout, stderr }));
  });
}

// After `new URL(...).href`: letters, digits and the few signs a plain web address needs. None of `"&|<>^%!`, no
// spaces, no control characters, nothing a shell or a program's own argument reading could take as more than text.
const PLAIN_ADDRESS = /^https?:\/\/[A-Za-z0-9._~:/?#[\]=+,-]+$/;
const NOT_PRINTABLE = /[\u0000-\u001f\u007f-\u009f]/;

/** How to open an address in the user's browser, or null when the address may not be opened: only a plain http or
 *  https address. The address can come from a server's answer (a team's watch link, the sign-in link), so it is
 *  never placed on a shell command line. Windows: `rundll32 url.dll,FileProtocolHandler <address>` with an argument
 *  array and no shell. That hands the address to the same Windows handler `start` uses, with no cmd.exe to read `&`
 *  or `"`. (explorer.exe was the other choice: it opens a folder window for an address it does not understand.) */
export function browserCommand(url: unknown, platform: NodeJS.Platform = process.platform, env: NodeJS.ProcessEnv = process.env):
  { file: string; args: string[] } | null {
  const href = plainAddress(url);
  if (!href) return null;
  if (platform === 'win32') {
    return { file: system32('rundll32.exe', env), args: ['url.dll,FileProtocolHandler', href] };
  }
  return { file: platform === 'darwin' ? 'open' : 'xdg-open', args: [href] };
}

/** The address as it may be handed to a program, or null: only a plain http or https address (see PLAIN_ADDRESS). */
function plainAddress(url: unknown): string | null {
  if (typeof url !== 'string' || url.length > 2000 || /\s/.test(url) || NOT_PRINTABLE.test(url)) return null;
  let href: string;
  try {
    const u = new URL(url);
    if (u.protocol !== 'http:' && u.protocol !== 'https:' || !u.hostname || u.username || u.password) return null;
    href = u.href;
  } catch { return null; }
  return PLAIN_ADDRESS.test(href) ? href : null;
}

/** What `appWindowCommand` looks at on the PC. Tests pass their own. */
export interface AppWindowOn {
  platform?: NodeJS.Platform;
  env?: NodeJS.ProcessEnv;
  home: string;
  which: (cmd: string) => string | null;
  /** Whether a file is there (tests). */
  isFile?: (path: string) => boolean;
}

// The programs that can show one address in a window of its own with `--app=`, in the order they are looked for.
const APP_WINDOW_PROGRAMS = ['microsoft-edge', 'chromium', 'chromium-browser', 'google-chrome', 'brave-browser'];
const THIS_PC = ['127.0.0.1', 'localhost', '[::1]'];
// A program that snap installed: /snap/bin/<name>, or /var/lib/snapd/snap/bin/<name> on Fedora and Arch.
const SNAP = /^(\/var\/lib\/snapd)?\/snap\//;
function fileIsThere(p: string): boolean { try { return statSync(p).isFile(); } catch { return false; } }

/** Where the app window keeps its own settings and sign-in, apart from the user's browser: ~/.scrutifai/local/app-window. */
export function appWindowDir(home: string): string { return join(home, '.scrutifai', 'local', 'app-window'); }

/** How to open ScrutifAI on this PC in a window of its own (no tabs, no address bar), or null when the address may
 *  not be opened that way or this PC has no program for it. The address passes the same checks as `browserCommand`
 *  and must be on this PC: the app window is only for ScrutifAI here, and the servers' pages stay in the user's
 *  browser. An argument array, no shell.
 *  Windows: Microsoft Edge, which comes with Windows, by its full path under the folders the environment names as
 *  ProgramFiles(x86) and ProgramFiles (each taken only when it is a full path on a drive, as `systemRoot` is), and
 *  only when the file is there. Linux: the first of Edge, Chromium, Chrome and Brave on PATH that is not a snap (a
 *  snap may not write in a hidden folder of the home folder, and the window's own settings are kept in one).
 *  macOS: none. */
export function appWindowCommand(url: unknown, on: AppWindowOn): { file: string; args: string[] } | null {
  const href = plainAddress(url);
  if (!href || !THIS_PC.includes(new URL(href).hostname)) return null;
  const platform = on.platform ?? process.platform;
  const env = on.env ?? process.env;
  const isFile = on.isFile ?? fileIsThere;
  let file: string | null = null;
  if (platform === 'win32') {
    for (const name of ['programfiles(x86)', 'programfiles']) {
      const dir = Object.entries(env).find(([k]) => k.toLowerCase() === name)?.[1];
      if (!isDrivePath(dir)) continue;
      const exe = win32.join(dir, 'Microsoft', 'Edge', 'Application', 'msedge.exe');
      if (isFile(exe)) { file = exe; break; }
    }
  } else if (platform === 'linux') {
    let chromiumIsSnap = false;
    for (const name of APP_WINDOW_PROGRAMS) {
      const found = on.which(name);
      if (!found) continue;
      if (SNAP.test(found)) { chromiumIsSnap ||= name === 'chromium'; continue; }
      // Ubuntu's chromium-browser is a small script that starts the Chromium snap
      if (name === 'chromium-browser' && chromiumIsSnap) continue;
      file = found;
      break;
    }
  }
  if (!file || !on.home) return null;
  // msImplicitSignin off: without it Edge on Windows signs the window's new profile in to the PC's Microsoft account by
  // itself, turns sync on and shows "We are now syncing your browsing data". The other programs do not know the name
  // and pass over it.
  return { file, args: [`--app=${href}`, `--user-data-dir=${appWindowDir(on.home)}`, '--no-first-run', '--no-default-browser-check', '--disable-features=msImplicitSignin', '--window-size=1280,860'] };
}

function startDetached(file: string, args: string[]): void {
  const child = spawn(file, args, { stdio: 'ignore', detached: true, windowsHide: true, shell: false, env: childEnv(process.env) });
  child.on('error', () => { /* no browser: the link is printed anyway */ });
  child.unref();
}

/** Open an address in the browser. An address that is not a plain http or https one is not opened: it is printed
 *  for the user to open, and nothing is run. */
export function openInBrowser(url: string, env: NodeJS.ProcessEnv = process.env, platform: NodeJS.Platform = process.platform,
  out: (line: string) => void = (l) => { process.stdout.write(l + '\n'); }, start: (file: string, args: string[]) => void = startDetached): void {
  if (env.SCRUTIFAI_NO_BROWSER === '1') return;
  const cmd = browserCommand(url, platform, env);
  if (!cmd) {
    out(`Open this address in your browser: ${String(url).replace(/[\u0000-\u001f\u007f-\u009f]/g, '')}`);
    return;
  }
  try { start(cmd.file, cmd.args); } catch { /* the link is printed anyway */ }
}

/** Start the app window's program. Not hidden: this program is the window. Apart from this window, so it stays open
 *  when ScrutifAI's own window closes and a Ctrl+C typed here does not reach it. True once the program has started,
 *  false when it could not be started. Node says either a moment after the start was asked for. A program that has
 *  said neither after `limitMs` counts as started, so nothing waits on it for long. */
export function startAppWindow(file: string, args: string[], env: NodeJS.ProcessEnv, limitMs = 2000): Promise<boolean> {
  return new Promise((resolve) => {
    const child = spawn(file, args, { stdio: 'ignore', detached: true, windowsHide: false, shell: false, env: childEnv(env) });
    const timer = setTimeout(() => resolve(true), limitMs);
    const end = (started: boolean) => { clearTimeout(timer); resolve(started); };
    child.once('spawn', () => end(true));
    child.once('error', () => end(false));
    child.unref();
  });
}

/** Open ScrutifAI on this PC in a window of its own, or in the browser when this PC has no program for one or it
 *  cannot start. Returns which one it was, after the window's program has started or failed to. */
export async function openInAppWindow(url: string, on: AppWindowOn, o: {
  /** How the address is opened in the browser instead. */
  browser?: (url: string) => void;
  /** Start the window's program: true when it started. */
  start?: (file: string, args: string[], env: NodeJS.ProcessEnv) => boolean | Promise<boolean>;
} = {}): Promise<'window' | 'browser'> {
  const env = on.env ?? process.env;
  const browser = o.browser ?? ((u: string) => openInBrowser(u, env, on.platform ?? process.platform));
  if (env.SCRUTIFAI_NO_BROWSER === '1') return 'browser'; // nothing is opened at all (openInBrowser)
  const cmd = appWindowCommand(url, on);
  if (!cmd) { browser(url); return 'browser'; }
  let started = false;
  try { started = await (o.start ?? startAppWindow)(cmd.file, cmd.args, env); } catch { /* the browser, below */ }
  if (started) return 'window';
  browser(url);
  return 'browser';
}

/** Ask on the terminal. null when there is no terminal to ask on (ScrutifAI was started by another program, or its
 *  input or output goes to a file), so nothing ever waits for an answer nobody can type. Ctrl+C at the question
 *  gives null too, and is passed on to the command, which stops as it does at any other time. */
export function askOnTerminal(question: string): Promise<string | null> {
  if (!process.stdin.isTTY || !process.stdout.isTTY) return Promise.resolve(null);
  return new Promise((resolve) => {
    const rl = createInterface({ input: process.stdin, output: process.stdout });
    let answer: string | null = null;
    rl.on('SIGINT', () => { rl.close(); process.emit('SIGINT'); });
    rl.on('close', () => resolve(answer));
    rl.question(question, (a) => { answer = a; rl.close(); });
  });
}

export function defaultCtx(): Ctx {
  const env = process.env;
  const home = homedir();
  // Before anything is looked up: PATH without the folders npm added that are not the user's own (`cleanPath`).
  // Written into this process's own environment, so every lookup and every program started from here on gets it.
  if (process.platform === 'win32') {
    for (const k of Object.keys(env)) if (k.toLowerCase() === 'path' && typeof env[k] === 'string') env[k] = cleanPath(env[k], home);
    // A Docker Desktop that was installed after this window was opened is not on its PATH yet (`dockerDesktopBin`).
    const bin = whichOnPath('docker', env) ? null : dockerDesktopBin(env);
    if (bin) {
      const names = Object.keys(env).filter((k) => k.toLowerCase() === 'path');
      for (const k of names.length ? names : ['Path']) env[k] = env[k] ? `${env[k]};${bin}` : bin;
    }
  }
  return {
    home,
    appData: env.APPDATA ?? join(home, 'AppData', 'Roaming'),
    cwd: process.cwd(),
    platform: process.platform,
    env,
    out: (l) => { process.stdout.write(l + '\n'); },
    which: (c) => whichOnPath(c, env),
    run: (f, a, o) => runCommand(f, a, env, o),
    openUrl: (u) => openInBrowser(u, env, process.platform, (l) => { process.stdout.write(l + '\n'); }),
    openApp: (u) => openInAppWindow(u, { platform: process.platform, env, home, which: (c) => whichOnPath(c, env) }),
    ask: askOnTerminal,
    start: (f, a) => startAppWindow(f, a, env),
  };
}
