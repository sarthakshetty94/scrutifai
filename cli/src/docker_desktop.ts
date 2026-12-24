// Docker Desktop on Windows, for `start` on a PC where Docker is missing or not running (local.ts dockerReady).
//
// Not running: Docker Desktop is started with Docker's own command (`docker desktop start`), or by its program when
// this Docker has no such command, and `start` waits until Docker answers.
//
// Not installed: `start` says what Docker Desktop is, whose terms it has and who may use it without paying, and asks.
// On yes it runs Windows' own install command (winget) for Docker's package. winget's list starts Docker's
// installer with --accept-license by itself, which would accept Docker's terms for the person. `--override install`
// puts our one word in place of all of that: the installer shows its own windows, Windows asks for its approval,
// and Docker's terms are read and accepted by the person in Docker Desktop at its first start. ScrutifAI has no
// right to accept them for anybody, so nothing here passes an option that accepts anything.
//
// Linux and Mac: nothing is installed or started from here.
import { lstatSync, statSync } from 'node:fs';
import { win32 } from 'node:path';
import { dk, lastLines } from './docker.ts';
import { isDrivePath, type Ctx, type RunResult } from './env.ts';

export const DOCKER_URL = 'https://docs.docker.com/get-docker/';
/** Docker's own page for Docker Desktop on Windows: its download, what the PC needs, and its terms. */
export const DOCKER_WINDOWS_URL = 'https://docs.docker.com/desktop/setup/install/windows-install/';

/** `winget <these>`. --source winget: only the community list is read, so winget asks nothing about its Store
 *  list. --override install: see the top of this file. No --silent, and no --accept-... of any kind. */
export const WINGET_ARGS = ['install', '--id', 'Docker.DockerDesktop', '--exact', '--source', 'winget', '--override', 'install', '--disable-interactivity'] as const;

const PAYING = 'Docker lets you use it without paying for personal use, for education, for open source projects that are not commercial, and in a business with fewer than 250 employees and less than 10 million US dollars of revenue a year. A larger company or a government body needs a paid Docker plan.';
const FROM_DOCKER = "Docker Desktop is the program that runs ScrutifAI's computers on this PC. It comes from Docker, not from ScrutifAI, and it has its own terms.";

export const SAY = {
  /** The explanation, on a PC that has Windows' install command. */
  what: [
    FROM_DOCKER,
    PAYING,
    "ScrutifAI can get it for you with Windows' own install tool. Docker's installer then opens and asks its own questions. You read and accept Docker's terms yourself, in Docker Desktop.",
  ],
  /** The same on a PC without it: only Docker's page can be opened. */
  whatNoTool: [
    FROM_DOCKER,
    PAYING,
    "ScrutifAI can open Docker's download page for you. You read and accept Docker's terms yourself, in Docker Desktop.",
  ],
  ask: 'Install Docker Desktop now? Type yes or no, then press Enter: ',
  askPage: "Open Docker's download page now? Type yes or no, then press Enter: ",
  /** In the desktop app, which has a button for each. */
  appButtons: 'Press Install Docker Desktop. Or install it yourself, then press Check again.',
  appAgain: 'Then press Check again.',
  getting: "Getting Docker Desktop from Docker. When the download is done, Docker's installer opens: follow its steps. Windows may ask you to allow it. If you see no window, look at the taskbar.",
  left: [
    "Docker's installer has finished. What is left for you:",
    '  1. If the installer or Windows asked you to restart the PC or to sign out, do that first.',
    '  2. Start Docker Desktop from the Start menu.',
    "  3. Read Docker's terms there and accept them yourself. ScrutifAI does not accept them for you.",
    '  4. Wait until Docker Desktop says it is running.',
  ],
  notInstalled: `Nothing was installed. When you want Docker Desktop, get it from: ${DOCKER_WINDOWS_URL}`,
  starting: 'Starting Docker Desktop and waiting until it is ready.',
  stillWaiting: 'Still waiting for Docker...',
  running: 'Docker is running.',
  already: 'Docker is already installed on this PC.',
} as const;

type FileThere = (path: string) => boolean;
const isFile: FileThere = (p) => { try { return statSync(p).isFile(); } catch { return false; } };
// winget's own file in the user's folder is a link that only Windows can follow: looking through it fails, looking
// at it works, and Windows starts it by this path.
const isEntry: FileThere = (p) => { try { lstatSync(p); return true; } catch { return false; } };

/** A folder the environment names (ProgramFiles, LOCALAPPDATA), only when it is a full path on a drive. */
function folder(ctx: Ctx, name: string): string | null {
  const v = Object.entries(ctx.env).find(([k]) => k.toLowerCase() === name)?.[1];
  return isDrivePath(v) ? v : null;
}

/** Windows' install command: on PATH, or the file Windows keeps for it in the user's own folder (a look on PATH
 *  does not see that one). null when this PC has none. */
export function findWinget(ctx: Ctx, fileThere: FileThere = isEntry): string | null {
  const onPath = ctx.which('winget');
  if (onPath) return onPath;
  if (ctx.platform !== 'win32') return null;
  const local = folder(ctx, 'localappdata');
  if (!local) return null;
  const alias = win32.join(local, 'Microsoft', 'WindowsApps', 'winget.exe');
  return fileThere(alias) ? alias : null;
}

/** Docker Desktop's program: in the folder the docker command belongs to (<folder>\resources\bin\docker.exe, as
 *  Docker Desktop lays it out), then in Docker's two install folders (for all users, for this user). */
export function dockerDesktopExe(ctx: Ctx, docker: string, fileThere: FileThere = isFile): string | null {
  const dirs: string[] = [];
  const own = /^(.+)\\resources\\bin\\docker\.exe$/i.exec(docker)?.[1];
  if (isDrivePath(own)) dirs.push(own);
  const all = folder(ctx, 'programfiles');
  if (all) dirs.push(win32.join(all, 'Docker', 'Docker'));
  const user = folder(ctx, 'localappdata');
  if (user) dirs.push(win32.join(user, 'Programs', 'DockerDesktop'));
  for (const dir of dirs) {
    const exe = win32.join(dir, 'Docker Desktop.exe');
    if (fileThere(exe)) return exe;
  }
  return null;
}

const SIZE = /(\d+(?:[.,]\d+)?)\s*(B|KB|MB|GB)\s*\/\s*(\d+(?:[.,]\d+)?)\s*(B|KB|MB|GB)/gi;
const UNIT: Record<string, number> = { B: 1, KB: 2 ** 10, MB: 2 ** 20, GB: 2 ** 30 };

/** The share of a download that is done, from a piece of what winget writes ("30.0 MB / 600 MB"): 0 to 100, or
 *  null when the piece names no sizes. Numbers and units only, so it reads the same in every language. */
export function downloadPercent(piece: string): number | null {
  let last: number | null = null;
  for (const m of piece.matchAll(SIZE)) {
    const done = Number(m[1]!.replace(',', '.')) * UNIT[m[2]!.toUpperCase()]!;
    const all = Number(m[3]!.replace(',', '.')) * UNIT[m[4]!.toUpperCase()]!;
    if (all > 0) last = Math.max(0, Math.min(100, Math.floor((done / all) * 100)));
  }
  return last;
}

/** winget's last words, without its progress bars and turning signs (it writes those over one another on a line). */
function wingetSaid(r: RunResult): string {
  const lines = (r.stdout || r.stderr).split(/\r?\n/)
    .map((line) => line.split('\r').filter((piece) => piece.trim()).pop() ?? '')
    .filter((line) => /[A-Za-z]{2}/.test(line) && downloadPercent(line) === null);
  return lastLines(lines.join('\n'), 4) || 'nothing';
}

export interface DockerHelp {
  /** The command to run again afterwards (`npx scrutifai start`). */
  again: string;
  /** The person is in the desktop app: sentences name its buttons, never a command. */
  hostApp?: boolean;
  signal?: AbortSignal;
  /** Tests: the wait between two looks at Docker, how many looks, and whether a file is there. */
  sleep?: (ms: number) => Promise<void>; dockerTries?: number; fileThere?: FileThere;
}

/** Get Docker Desktop with Windows' install command and say what is left for the person. On a PC without that
 *  command, Docker's download page is opened. 'stopped': the person pressed Ctrl+C. */
export async function installDockerDesktop(ctx: Ctx, o: DockerHelp): Promise<'installed' | 'not' | 'stopped'> {
  const then = o.hostApp ? SAY.appAgain : `Then run this again: ${o.again}`;
  const winget = findWinget(ctx, o.fileThere);
  if (!winget) {
    ctx.openUrl(DOCKER_WINDOWS_URL);
    ctx.out(`This PC does not have the Windows tool that installs programs from a command (winget), so ScrutifAI opened Docker's download page in your browser: ${DOCKER_WINDOWS_URL}`);
    ctx.out('Download Docker Desktop there, install it and start it.');
    ctx.out(then);
    return 'not';
  }
  ctx.out(SAY.getting);
  let step = 0;
  const r = await ctx.run(winget, [...WINGET_ARGS], { signal: o.signal, onOutput: (piece) => {
    const percent = downloadPercent(piece);
    if (percent === null) return;
    const now = Math.floor(percent / 10) * 10;
    if (now > step) { step = now; ctx.out(`Downloaded ${now}%`); }
  } });
  if (o.signal?.aborted) return 'stopped';
  if (r.code !== 0) {
    ctx.out('Docker Desktop was not installed. Windows said:');
    ctx.out(wingetSaid(r));
    ctx.out(`You can also get it from Docker's page: ${DOCKER_WINDOWS_URL}`);
    ctx.out(then);
    return 'not';
  }
  for (const line of SAY.left) ctx.out(line);
  ctx.out(o.hostApp ? SAY.appAgain : `Then run this again, and ScrutifAI carries on: ${o.again}`);
  return 'installed';
}

/** On a terminal: explain, ask, and install on yes. 'nobody': there is nobody to ask, and nothing was said.
 *  The explanation is part of the question, so none of it is printed where nobody can answer. */
export async function offerDockerDesktop(ctx: Ctx, o: DockerHelp): Promise<'installed' | 'not' | 'stopped' | 'nobody'> {
  if (!ctx.ask) return 'nobody';
  const tool = findWinget(ctx, o.fileThere) !== null;
  const question = tool ? SAY.ask : SAY.askPage;
  let yes = false;
  for (let n = 0; n < 3; n++) {
    const typed = await ctx.ask(n === 0 ? [...(tool ? SAY.what : SAY.whatNoTool), question].join('\n') : question);
    if (o.signal?.aborted) return 'stopped';
    if (typed === null) { if (n === 0) return 'nobody'; break; }
    const a = typed.trim().toLowerCase();
    if (a === 'y' || a === 'yes') { yes = true; break; }
    if (a === 'n' || a === 'no') break;
  }
  if (!yes) {
    ctx.out(SAY.notInstalled);
    ctx.out(`Then run this again: ${o.again}`);
    return 'not';
  }
  return await installDockerDesktop(ctx, o);
}

/** In the desktop app, Docker missing on Windows: the same explanation, and the words of the app's two buttons. */
export function tellApp(ctx: Ctx, o: Pick<DockerHelp, 'fileThere'> = {}): void {
  for (const line of findWinget(ctx, o.fileThere) ? SAY.what : SAY.whatNoTool) ctx.out(line);
  ctx.out(SAY.appButtons);
}

/** Docker is installed and does not answer, on Windows: start Docker Desktop and wait until Docker answers `info`.
 *  Gives that answer, or null after one line that says what to do (nothing is said when the person stopped it).
 *  `then`: the last sentence of that line. */
export async function startDockerDesktop(ctx: Ctx, docker: string, info: string[], then: string, o: DockerHelp): Promise<RunResult | null> {
  ctx.out(SAY.starting);
  // Docker's own command. --detach: it answers at once and does not wait for Docker itself. A command that ran to
  // its limit was started too.
  const asked = await dk(ctx, docker, ['desktop', 'start', '--detach'], { timeoutMs: 60_000, signal: o.signal });
  if (o.signal?.aborted) return null;
  let started = asked.code === 0 || asked.timedOut === true;
  if (!started) {
    // a Docker without that command: the program itself
    const exe = dockerDesktopExe(ctx, docker, o.fileThere);
    if (exe && ctx.start) { try { started = await ctx.start(exe, []); } catch { /* said below */ } }
  }
  if (!started) {
    ctx.out(`ScrutifAI could not start Docker Desktop. Start it yourself and wait until it says it is running. ${then}`);
    return null;
  }
  const sleep = o.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));
  const tries = o.dockerTries ?? 150;
  for (let n = 1; n <= tries; n++) {
    await sleep(2000);
    if (o.signal?.aborted) return null;
    const r = await dk(ctx, docker, info, { timeoutMs: 20_000 });
    if (r.code === 0) { ctx.out(SAY.running); return r; }
    if (n % 15 === 0 && n < tries) ctx.out(SAY.stillWaiting);
  }
  ctx.out(`Docker did not get ready. Open Docker Desktop, answer what it asks (the first time it shows its terms) and wait until it says it is running. ${then}`);
  return null;
}

/** `scrutifai install-docker`: what the desktop app's Install Docker Desktop button runs (--host-app: the press was
 *  the yes, so nothing is asked), and the same offer as `start` makes for someone at a terminal. */
export async function installDockerCommand(ctx: Ctx, o: { hostApp?: boolean; signal?: AbortSignal; fileThere?: FileThere } = {}): Promise<number> {
  if (ctx.which('docker')) { ctx.out(SAY.already); return 0; }
  if (ctx.platform !== 'win32') {
    ctx.out(`ScrutifAI installs Docker only on Windows. Install ${ctx.platform === 'linux' ? 'Docker Engine' : 'Docker Desktop'} from: ${DOCKER_URL}`);
    return 1;
  }
  const help: DockerHelp = { again: 'npx scrutifai start', hostApp: o.hostApp, signal: o.signal, fileThere: o.fileThere };
  if (o.hostApp) return (await installDockerDesktop(ctx, help)) === 'not' ? 1 : 0;
  const r = await offerDockerDesktop(ctx, help);
  if (r === 'nobody') ctx.out(`Install Docker Desktop from: ${DOCKER_WINDOWS_URL}`);
  if (r === 'stopped') ctx.out('Stopped.');
  return r === 'installed' || r === 'stopped' ? 0 : 1;
}
