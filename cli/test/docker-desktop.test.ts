// Docker missing or not running, on Windows (src/docker_desktop.ts, and `dockerReady` in src/local.ts):
//  - installed but not running: `start` starts Docker Desktop, waits until Docker answers and goes on,
//  - not installed: `start` explains, asks, and runs Windows' own install command (winget) for Docker Desktop.
// Everything here is a stand-in: no real docker, no real winget, nothing is downloaded or installed, and no test
// starts or stops Docker on this PC.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { win32 } from 'node:path';
import { PassThrough } from 'node:stream';
import { main } from '../src/index.ts';
import { DOCKER_WINDOWS_URL, dockerDesktopExe, downloadPercent, findWinget, SAY, WINGET_ARGS } from '../src/docker_desktop.ts';
import { DOCKER_URL, dockerReady, down, up } from '../src/local.ts';
import { dockerDesktopBin, type RunOptions, type RunResult } from '../src/env.ts';
import { tempCtx, type TestCtx } from './helpers.ts';

const GB = 2 ** 30;
const ok = (stdout = ''): RunResult => ({ code: 0, stdout, stderr: '' });
const fail = (stderr = 'failed'): RunResult => ({ code: 1, stdout: '', stderr });
const noSleep = async () => {};
const text = (ctx: TestCtx) => ctx.lines.join('\n');
const calls = (ctx: TestCtx, name: string) => ctx.ran.filter((r) => win32.basename(r.file).toLowerCase() === `${name}.exe`).map((r) => r.args.join(' '));
const START = 'npx scrutifai start';

/** A PC whose Docker is installed and answers only after Docker Desktop was started and `slow` more looks.
 *  `desktopStart`: what `docker desktop start` answers. `never`: Docker never answers. */
function stoppedDocker(o: { desktopStart?: RunResult; slow?: number; never?: boolean; platform?: NodeJS.Platform; env?: Record<string, string> } = {}) {
  const w = { started: false, looks: 0 };
  const ctx = tempCtx({ onPath: ['docker'], platform: o.platform, env: o.env, run: (_file, args) => {
    const a = args.join(' ');
    if (a === 'desktop start --detach') {
      const r = o.desktopStart ?? ok();
      if (r.code === 0) w.started = true;
      return r;
    }
    if (args[0] === 'info') {
      if (!w.started || o.never) return fail('error during connect: the docker daemon is not running');
      w.looks += 1;
      return w.looks > (o.slow ?? 2) ? ok(`${16 * GB} 28.3.0\n`) : fail('error during connect');
    }
    if (a === 'compose version') return ok('Docker Compose version v2.30.0\n');
    return ok();
  } });
  const started: { file: string; args: string[] }[] = [];
  ctx.start = async (file, args) => { started.push({ file, args }); w.started = true; return true; };
  return { ctx, w, started };
}

// -- Docker is installed but not running -----------------------------------------------------------------------------

test('Docker installed but not running, on Windows: start says so, starts Docker Desktop, waits until Docker answers and goes on', async () => {
  const { ctx, started } = stoppedDocker();
  try {
    const ready = await dockerReady(ctx, START, { help: true, sleep: noSleep });
    assert.deepEqual(ready, { docker: ctx.which('docker'), mem: 16 * GB, old: false });
    assert.deepEqual(ctx.lines, ['Docker is installed, but it is not running.', SAY.starting, SAY.running]);
    // Docker's own command for it, and nothing else was started
    assert.ok(calls(ctx, 'docker').includes('desktop start --detach'));
    assert.deepEqual(started, []);
    assert.deepEqual(ctx.opened, []);
  } finally { ctx.cleanup(); }
});

test('Docker not running: when Docker has no command to start Docker Desktop, its program is started from where Docker is installed', async () => {
  const { ctx, started } = stoppedDocker({ desktopStart: fail("docker: 'desktop' is not a docker command."), env: { ProgramFiles: 'C:\\Program Files' } });
  const exe = 'C:\\Program Files\\Docker\\Docker\\Docker Desktop.exe';
  try {
    const ready = await dockerReady(ctx, START, { help: true, sleep: noSleep, fileThere: (p) => p === exe });
    assert.ok(ready, text(ctx));
    assert.deepEqual(started, [{ file: exe, args: [] }]);
    assert.deepEqual(ctx.lines, ['Docker is installed, but it is not running.', SAY.starting, SAY.running]);
  } finally { ctx.cleanup(); }
});

test('where Docker Desktop is looked for: the folder the docker command belongs to, then Docker\'s two install folders', () => {
  const env = { ProgramFiles: 'C:\\Program Files', LOCALAPPDATA: 'C:\\Users\\sam\\AppData\\Local' };
  const ctx = tempCtx({ env });
  try {
    const all = 'C:\\Program Files\\Docker\\Docker\\Docker Desktop.exe';
    const own = 'C:\\Users\\sam\\AppData\\Local\\Programs\\DockerDesktop\\Docker Desktop.exe';
    // <folder>\resources\bin\docker.exe, as Docker Desktop lays it out: that folder first
    const moved = 'D:\\Apps\\Docker\\Docker Desktop.exe';
    assert.equal(dockerDesktopExe(ctx, 'D:\\Apps\\Docker\\resources\\bin\\docker.exe', (p) => p === moved || p === all), moved);
    assert.equal(dockerDesktopExe(ctx, 'C:\\Program Files\\Docker\\Docker\\resources\\bin\\docker.exe', (p) => p === all), all);
    assert.equal(dockerDesktopExe(ctx, 'D:\\tools\\docker.exe', (p) => p === all), all);
    assert.equal(dockerDesktopExe(ctx, 'D:\\tools\\docker.exe', (p) => p === own), own);
    assert.equal(dockerDesktopExe(ctx, 'D:\\tools\\docker.exe', () => false), null);
    // A docker command somewhere else says nothing about where Docker Desktop is, and a folder the environment
    // names that is no full path on a drive is not used.
    assert.equal(dockerDesktopExe({ ...ctx, env: { ProgramFiles: '..\\x', LOCALAPPDATA: '%TEMP%' } }, 'D:\\tools\\docker.exe', () => true), null);
  } finally { ctx.cleanup(); }
});

test('a Docker Desktop that was installed after this window was opened: its folder of commands is found where Docker installs it', () => {
  const env = { ProgramFiles: 'C:\\Program Files', LocalAppData: 'C:\\Users\\sam\\AppData\\Local' };
  const all = 'C:\\Program Files\\Docker\\Docker\\resources\\bin';
  const own = 'C:\\Users\\sam\\AppData\\Local\\Programs\\DockerDesktop\\resources\\bin';
  assert.equal(dockerDesktopBin(env, 'win32', (p) => p === `${all}\\docker.exe`), all);
  assert.equal(dockerDesktopBin(env, 'win32', (p) => p === `${own}\\docker.exe`), own);
  assert.equal(dockerDesktopBin(env, 'win32', () => true), all); // both: the one for all users
  assert.equal(dockerDesktopBin(env, 'win32', () => false), null);
  // only full paths on a drive, and only on Windows
  assert.equal(dockerDesktopBin({ ProgramFiles: '..\\x', LOCALAPPDATA: '\\\\server\\share' }, 'win32', () => true), null);
  assert.equal(dockerDesktopBin({}, 'win32', () => true), null);
  assert.equal(dockerDesktopBin(env, 'linux', () => true), null);
  assert.equal(dockerDesktopBin(env, 'darwin', () => true), null);
});

test('Docker not running and Docker Desktop cannot be found or started: one plain line says what to do, and nothing waits', async () => {
  const { ctx, w } = stoppedDocker({ desktopStart: fail('unknown command') });
  let sleeps = 0;
  try {
    assert.equal(await dockerReady(ctx, START, { help: true, sleep: async () => { sleeps += 1; }, fileThere: () => false }), null);
    assert.deepEqual(ctx.lines, [
      'Docker is installed, but it is not running.',
      SAY.starting,
      `ScrutifAI could not start Docker Desktop. Start it yourself and wait until it says it is running. Then run this again: ${START}`,
    ]);
    assert.equal(sleeps, 0);
    assert.equal(w.looks, 0);
  } finally { ctx.cleanup(); }
});

test('Docker Desktop was started but Docker does not answer: after the wait, it says what Docker Desktop may be asking', async () => {
  const { ctx } = stoppedDocker({ never: true });
  let sleeps = 0;
  try {
    assert.equal(await dockerReady(ctx, START, { help: true, sleep: async () => { sleeps += 1; }, dockerTries: 20 }), null);
    assert.equal(sleeps, 20);
    assert.deepEqual(ctx.lines, [
      'Docker is installed, but it is not running.',
      SAY.starting,
      SAY.stillWaiting,
      `Docker did not get ready. Open Docker Desktop, answer what it asks (the first time it shows its terms) and wait until it says it is running. Then run this again: ${START}`,
    ]);
  } finally { ctx.cleanup(); }
});

test('Ctrl+C while waiting for Docker: the wait ends, and start says it stopped', async () => {
  const { ctx } = stoppedDocker({ never: true });
  const ac = new AbortController();
  let sleeps = 0;
  try {
    assert.equal(await up(ctx, { signal: ac.signal, sleep: async () => { sleeps += 1; if (sleeps === 3) ac.abort(); } }), 0);
    assert.equal(sleeps, 3);
    assert.equal(ctx.lines[ctx.lines.length - 1], 'Stopped. Nothing was started.');
    assert.ok(!calls(ctx, 'docker').some((c) => c.startsWith('compose')));
  } finally { ctx.cleanup(); }
});

test('Docker not running: only start starts it. down, and Linux and Mac, say what they said before', async () => {
  const today = (then: string) => ['Docker is installed, but it is not running.', 'Start Docker Desktop and wait until it says it is running.', then];
  // the check without the help of `start` (down, update and apps use it so)
  const plain = stoppedDocker();
  try {
    assert.equal(await dockerReady(plain.ctx, 'npx scrutifai down'), null);
    assert.deepEqual(plain.ctx.lines, today(`Then run this again: npx scrutifai down   Help: ${DOCKER_URL}`));
    assert.deepEqual(calls(plain.ctx, 'docker'), ['info --format {{.MemTotal}} {{.ServerVersion}}']);
  } finally { plain.ctx.cleanup(); }
  const mac = stoppedDocker({ platform: 'darwin' });
  try {
    assert.equal(await dockerReady(mac.ctx, START, { help: true, sleep: noSleep }), null);
    assert.deepEqual(mac.ctx.lines, today(`Then run this again: ${START}   Help: ${DOCKER_URL}`));
    assert.ok(!calls(mac.ctx, 'docker').some((c) => c.startsWith('desktop')));
  } finally { mac.ctx.cleanup(); }
  const linux = stoppedDocker({ platform: 'linux' });
  try {
    assert.equal(await dockerReady(linux.ctx, START, { help: true, sleep: noSleep }), null);
    assert.equal(linux.ctx.lines[1], 'Start it with: sudo systemctl start docker   (your user also needs to be in the "docker" group)');
    assert.ok(!linux.ctx.ran.some((r) => r.args[0] === 'desktop'));
  } finally { linux.ctx.cleanup(); }
});

test('Docker not running, in the desktop app: it is started the same way, and a start that fails names the button, never a command', async () => {
  const { ctx } = stoppedDocker({ never: true });
  try {
    assert.equal(await up(ctx, { hostApp: true, sleep: noSleep, dockerTries: 2 }), 1);
    assert.deepEqual(ctx.lines, [
      'Docker is installed, but it is not running.',
      SAY.starting,
      'Docker did not get ready. Open Docker Desktop, answer what it asks (the first time it shows its terms) and wait until it says it is running. Then press Try again.',
    ]);
    assert.doesNotMatch(text(ctx), /npx /);
  } finally { ctx.cleanup(); }
});

// -- Docker is not installed -----------------------------------------------------------------------------------------

interface Winget { args: string[]; opts?: RunOptions }

/** A Windows PC without Docker. `winget`: what Windows' install command does, or absent when the PC has none. */
function noDocker(o: { winget?: (w: Winget) => RunResult | Promise<RunResult>; answers?: (string | null)[]; platform?: NodeJS.Platform } = {}) {
  const ran: Winget[] = [];
  const ctx = tempCtx({ onPath: o.winget ? ['winget'] : [], platform: o.platform, run: (file, args, opts) => {
    if (win32.basename(file).toLowerCase() !== 'winget.exe') return ok();
    const w = { args, opts: opts as RunOptions | undefined };
    ran.push(w);
    return o.winget!(w);
  } });
  const asked: string[] = [];
  if (o.answers) { const given = [...o.answers]; ctx.ask = async (q) => { asked.push(q); return given.length ? given.shift()! : null; }; }
  return { ctx, ran, asked };
}

/** What winget writes while it downloads and installs, piece by piece (bars and numbers, then its last line). */
function wingetWorks(w: Winget): RunResult {
  const pieces = ['Found Docker Desktop [Docker.DockerDesktop] Version 4.103.0\r\n', 'Downloading https://desktop.docker.com/win/main/amd64/249122/Docker%20Desktop%20Installer.exe\r\n',
    '\r  ██▒▒▒▒▒▒▒▒  30.0 MB /  600 MB', '\r  ███▒▒▒▒▒▒▒  66.0 MB /  600 MB', '\r  █████▒▒▒▒▒   301 MB /  600 MB', '\r  █████▒▒▒▒▒   305 MB /  600 MB',
    '\r  ██████████   600 MB /  600 MB\r\n', 'Successfully verified installer hash\r\n', 'Starting package install...\r\n', 'Successfully installed\r\n'];
  for (const p of pieces) w.opts?.onOutput?.(p);
  return ok(pieces.join(''));
}

test('the install command: winget, Docker\'s own package, Docker\'s installer with its own windows, and nothing that accepts anything for the person', () => {
  assert.deepEqual([...WINGET_ARGS], ['install', '--id', 'Docker.DockerDesktop', '--exact', '--source', 'winget', '--override', 'install', '--disable-interactivity']);
  // winget's list of packages starts Docker's installer with --accept-license by itself. --override puts our one
  // word in place of all of that: the installer shows its own windows, and the terms are accepted in Docker Desktop.
  const at = WINGET_ARGS.indexOf('--override');
  assert.equal(WINGET_ARGS[at + 1], 'install');
  for (const word of WINGET_ARGS) assert.doesNotMatch(word, /accept|silent|quiet|agreement|licen[cs]e/i);
  assert.equal(DOCKER_WINDOWS_URL, 'https://docs.docker.com/desktop/setup/install/windows-install/');
});

test('Docker not installed, someone to ask: start explains what Docker Desktop is, whose terms it has and who may use it without paying, then asks', async () => {
  const { ctx, asked, ran } = noDocker({ winget: wingetWorks, answers: ['no'] });
  try {
    assert.equal(await up(ctx, {}), 1);
    assert.equal(ctx.lines[0], 'ScrutifAI runs its computers in Docker, and Docker is not installed on this PC.');
    assert.equal(asked.length, 1);
    const q = asked[0]!;
    // the explanation is part of the question, so none of it is printed where nobody can answer
    assert.deepEqual(q.split('\n'), [...SAY.what, SAY.ask]);
    assert.equal(SAY.what.length, 3);
    assert.match(q, /It comes from Docker, not from ScrutifAI, and it has its own terms\./);
    assert.match(q, /without paying for personal use, for education, for open source projects that are not commercial, and in a business with fewer than 250 employees and less than 10 million US dollars of revenue a year\./);
    assert.match(q, /A larger company or a government body needs a paid Docker plan\./);
    assert.match(q, /You read and accept Docker's terms yourself, in Docker Desktop\./);
    assert.match(q, /Install Docker Desktop now\? Type yes or no, then press Enter: $/);
    assert.doesNotMatch(q, /\bfree\b/i);
    // no: nothing was run, and the page to get it from is named
    assert.deepEqual(ran, []);
    assert.deepEqual(ctx.lines.slice(1), [`Nothing was installed. When you want Docker Desktop, get it from: ${DOCKER_WINDOWS_URL}`, `Then run this again: ${START}`]);
    assert.deepEqual(ctx.opened, []);
  } finally { ctx.cleanup(); }
});

test('Docker not installed, the answer is yes: winget runs Docker\'s installer, progress is shown, and what is left for the person is said', async () => {
  const { ctx, ran } = noDocker({ winget: wingetWorks, answers: ['Yes'] });
  try {
    assert.equal(await up(ctx, {}), 1); // ScrutifAI itself is not started yet
    assert.equal(ran.length, 1);
    assert.deepEqual(ran[0]!.args, [...WINGET_ARGS]);
    assert.equal(ran[0]!.opts?.timeoutMs, undefined); // a download takes as long as it takes
    assert.deepEqual(ctx.lines, [
      'ScrutifAI runs its computers in Docker, and Docker is not installed on this PC.',
      "Getting Docker Desktop from Docker. When the download is done, Docker's installer opens: follow its steps. Windows may ask you to allow it. If you see no window, look at the taskbar.",
      'Downloaded 10%',
      'Downloaded 50%',
      'Downloaded 100%',
      "Docker's installer has finished. What is left for you:",
      '  1. If the installer or Windows asked you to restart the PC or to sign out, do that first.',
      '  2. Start Docker Desktop from the Start menu.',
      "  3. Read Docker's terms there and accept them yourself. ScrutifAI does not accept them for you.",
      '  4. Wait until Docker Desktop says it is running.',
      `Then run this again, and ScrutifAI carries on: ${START}`,
    ]);
    // nothing of Docker was run, and nothing was written to this PC
    assert.equal(ctx.ran.length, 1);
    assert.deepEqual(ctx.opened, []);
  } finally { ctx.cleanup(); }
});

test('the share of a download in what winget writes', () => {
  assert.equal(downloadPercent('  ██▒▒▒▒▒▒▒▒  30.0 MB /  600 MB'), 5);
  assert.equal(downloadPercent('\r  ▒▒  512 KB / 1.00 GB'), 0);
  assert.equal(downloadPercent('  0.50 GB / 1.00 GB'), 50);
  assert.equal(downloadPercent('a 10 MB / 100 MB b 99 MB / 100 MB'), 99); // the last one of a piece
  assert.equal(downloadPercent('  600 MB /  600 MB'), 100);
  assert.equal(downloadPercent('  700 MB /  600 MB'), 100);
  for (const none of ['', 'Successfully installed', '  - \\ | /', '5 MB / 0 MB', '12 / 34']) assert.equal(downloadPercent(none), null, none);
});

test('Docker not installed and winget is not on the PC: it offers Docker\'s download page, opens it on yes, and the line says so', async () => {
  const { ctx, asked } = noDocker({ answers: ['y'] });
  try {
    assert.equal(await up(ctx, {}), 1);
    // nothing is promised that this PC cannot do: the question is about the page
    assert.deepEqual(asked, [[...SAY.whatNoTool, SAY.askPage].join('\n')]);
    assert.deepEqual(SAY.whatNoTool.slice(0, 2), SAY.what.slice(0, 2));
    assert.match(SAY.whatNoTool[2], /ScrutifAI can open Docker's download page for you\. You read and accept Docker's terms yourself, in Docker Desktop\./);
    assert.equal(SAY.askPage, "Open Docker's download page now? Type yes or no, then press Enter: ");
    assert.deepEqual(ctx.opened, [DOCKER_WINDOWS_URL]);
    assert.deepEqual(ctx.lines.slice(1), [
      `This PC does not have the Windows tool that installs programs from a command (winget), so ScrutifAI opened Docker's download page in your browser: ${DOCKER_WINDOWS_URL}`,
      'Download Docker Desktop there, install it and start it.',
      `Then run this again: ${START}`,
    ]);
    assert.deepEqual(ctx.ran, []);
  } finally { ctx.cleanup(); }
});

test('winget is found through the file Windows keeps for it in the user\'s own folder, which a look on PATH does not see', () => {
  const ctx = tempCtx({ env: { LOCALAPPDATA: 'C:\\Users\\sam\\AppData\\Local' } });
  try {
    const alias = 'C:\\Users\\sam\\AppData\\Local\\Microsoft\\WindowsApps\\winget.exe';
    assert.equal(findWinget(ctx, (p) => p === alias), alias);
    assert.equal(findWinget(ctx, () => false), null);
    // no such folder named, or a name that is no full path on a drive
    assert.equal(findWinget({ ...ctx, env: {} }, () => true), null);
    assert.equal(findWinget({ ...ctx, env: { LOCALAPPDATA: '\\\\server\\share' } }, () => true), null);
    // on PATH: that one
    const there = tempCtx({ onPath: ['winget'] });
    try { assert.equal(findWinget(there, () => false), there.which('winget')); } finally { there.cleanup(); }
  } finally { ctx.cleanup(); }
});

test('the install did not go through (the person closed the installer, or Windows refused): it says so with Windows\' last lines and the page', async () => {
  // with the bars and turning signs winget writes over one another before it
  const stdout = '   - \r   \\ \r   | \r\r  ██▒▒▒▒  30.0 MB /  600 MB\r  ██████   600 MB /  600 MB\r\nInstaller failed with exit code: 1\r\n';
  const { ctx } = noDocker({ winget: () => ({ code: 1, stdout, stderr: '' }), answers: ['yes'] });
  try {
    assert.equal(await up(ctx, {}), 1);
    assert.deepEqual(ctx.lines.slice(2), [
      'Docker Desktop was not installed. Windows said:',
      'Installer failed with exit code: 1',
      `You can also get it from Docker's page: ${DOCKER_WINDOWS_URL}`,
      `Then run this again: ${START}`,
    ]);
    assert.doesNotMatch(text(ctx), /What is left for you/);
  } finally { ctx.cleanup(); }
});

test('Ctrl+C while Docker Desktop is being installed: winget is stopped through the signal, and start says it stopped', async () => {
  const ac = new AbortController();
  let got: AbortSignal | undefined;
  const { ctx } = noDocker({ winget: (w) => { got = w.opts?.signal; ac.abort(); return { code: -1, stdout: '', stderr: '' }; }, answers: ['yes'] });
  try {
    assert.equal(await up(ctx, { signal: ac.signal }), 0);
    assert.equal(got, ac.signal);
    assert.equal(ctx.lines[ctx.lines.length - 1], 'Stopped. Nothing was started.');
    assert.doesNotMatch(text(ctx), /was not installed|What is left/);
  } finally { ctx.cleanup(); }
});

test('Docker not installed and nobody to ask: the three lines as before, and nothing is run or opened', async () => {
  const before = [
    'ScrutifAI runs its computers in Docker, and Docker is not installed on this PC.',
    `Install Docker Desktop from: ${DOCKER_URL}`,
    `Then run this again: ${START}`,
  ];
  // 1. no terminal at all, 2. a terminal's question that gives null (its input or output is no terminal)
  for (const answers of [undefined, [null]]) {
    const { ctx, ran } = noDocker({ winget: wingetWorks, answers });
    try {
      assert.equal(await up(ctx, {}), 1);
      assert.deepEqual(ctx.lines, before);
      assert.deepEqual(ran, []);
      assert.deepEqual(ctx.opened, []);
    } finally { ctx.cleanup(); }
  }
});

test('an answer that is neither yes nor no is asked again, and three of them install nothing', async () => {
  const { ctx, asked, ran } = noDocker({ winget: wingetWorks, answers: ['maybe', '', 'ok'] });
  try {
    assert.equal(await up(ctx, {}), 1);
    assert.equal(asked.length, 3);
    assert.equal(asked[1], SAY.ask); // the explanation is said once
    assert.deepEqual(ran, []);
    assert.equal(ctx.lines[ctx.lines.length - 2], `Nothing was installed. When you want Docker Desktop, get it from: ${DOCKER_WINDOWS_URL}`);
  } finally { ctx.cleanup(); }
});

test('Linux and Mac: no install by ScrutifAI and no question, one line with the link as before', async () => {
  for (const [platform, name] of [['linux', 'Docker Engine'], ['darwin', 'Docker Desktop']] as const) {
    const { ctx, asked, ran } = noDocker({ winget: wingetWorks, answers: ['yes'], platform });
    try {
      assert.equal(await up(ctx, {}), 1);
      assert.deepEqual(ctx.lines, [
        'ScrutifAI runs its computers in Docker, and Docker is not installed on this PC.',
        `Install ${name} from: ${DOCKER_URL}`,
        `Then run this again: ${START}`,
      ]);
      assert.deepEqual(asked, []);
      assert.deepEqual(ran, []);
    } finally { ctx.cleanup(); }
  }
});

test('only start offers the install: down and the bare check say the lines as before', async () => {
  const { ctx, asked } = noDocker({ winget: wingetWorks, answers: ['yes'] });
  try {
    assert.equal(await dockerReady(ctx, 'npx scrutifai down'), null);
    assert.equal(await down(ctx), 1); // not set up here at all
    assert.deepEqual(asked, []);
    assert.deepEqual(ctx.ran, []);
  } finally { ctx.cleanup(); }
});

// -- the desktop app (--host-app) ---------------------------------------------------------------------------------------

test('Docker not installed, in the desktop app: the same explanation, no question, and the words of its two buttons', async () => {
  const { ctx, asked, ran } = noDocker({ winget: wingetWorks, answers: ['yes'] });
  try {
    assert.equal(await up(ctx, { hostApp: true }), 1);
    assert.deepEqual(ctx.lines, [
      'ScrutifAI runs its computers in Docker, and Docker is not installed on this PC.',
      ...SAY.what,
      'Press Install Docker Desktop. Or install it yourself, then press Check again.',
    ]);
    assert.deepEqual(asked, []);
    assert.deepEqual(ran, []);
    assert.doesNotMatch(text(ctx), /npx |Type yes/);
  } finally { ctx.cleanup(); }
});

test('install-docker --host-app, what the app\'s button runs: the same install with no question, and lines that name the button', async () => {
  const { ctx, asked, ran } = noDocker({ winget: wingetWorks, answers: ['no'] });
  try {
    assert.equal(await main(['install-docker', '--host-app'], ctx), 0);
    assert.deepEqual(asked, []); // the press of the button was the yes
    assert.deepEqual(ran.map((r) => r.args), [[...WINGET_ARGS]]);
    assert.equal(ctx.lines[ctx.lines.length - 1], 'Then press Check again.');
    assert.ok(ctx.lines.includes("  3. Read Docker's terms there and accept them yourself. ScrutifAI does not accept them for you."));
    assert.doesNotMatch(text(ctx), /npx /);
  } finally { ctx.cleanup(); }
  // no winget: the page is opened, and that is not "installed"
  const bare = noDocker();
  try {
    assert.equal(await main(['install-docker', '--host-app'], bare.ctx), 1);
    assert.deepEqual(bare.ctx.opened, [DOCKER_WINDOWS_URL]);
    assert.equal(bare.ctx.lines[bare.ctx.lines.length - 1], 'Then press Check again.');
    assert.doesNotMatch(text(bare.ctx), /npx /);
  } finally { bare.ctx.cleanup(); }
});

test('install-docker --host-app stops when the app closes its input: the download is ended, and nothing says it was installed', async () => {
  const ac = new AbortController();
  const input = new PassThrough();
  // a download that runs until it is stopped through the signal
  const { ctx, ran } = noDocker({ winget: (w) => new Promise((resolve) => {
    w.opts?.signal?.addEventListener('abort', () => resolve({ code: -1, stdout: '', stderr: '' }), { once: true });
    input.end('stop\n');
  }) });
  try {
    assert.equal(await main(['install-docker', '--host-app'], ctx, { signal: ac.signal, stop: () => ac.abort(), input }), 0);
    assert.equal(ran.length, 1);
    assert.equal(ran[0]!.opts?.signal, ac.signal);
    assert.deepEqual(ctx.lines.slice(1), []); // only the line that the download started
  } finally { ctx.cleanup(); }
});

test('install-docker from a terminal: it asks as start does. With Docker there it does nothing, and off Windows it gives the link', async () => {
  const asks = noDocker({ winget: wingetWorks, answers: ['yes'] });
  try {
    assert.equal(await main(['install-docker'], asks.ctx), 0);
    assert.equal(asks.asked.length, 1);
    assert.equal(asks.ran.length, 1);
    assert.equal(asks.ctx.lines[asks.ctx.lines.length - 1], `Then run this again, and ScrutifAI carries on: ${START}`);
  } finally { asks.ctx.cleanup(); }
  const has = tempCtx({ onPath: ['docker', 'winget'] });
  try {
    assert.equal(await main(['install-docker'], has), 0);
    assert.deepEqual(has.lines, ['Docker is already installed on this PC.']);
    assert.deepEqual(has.ran, []);
  } finally { has.cleanup(); }
  const linux = noDocker({ winget: wingetWorks, answers: ['yes'], platform: 'linux' });
  try {
    assert.equal(await main(['install-docker'], linux.ctx), 1);
    assert.deepEqual(linux.ctx.lines, [`ScrutifAI installs Docker only on Windows. Install Docker Engine from: ${DOCKER_URL}`]);
    assert.deepEqual(linux.ran, []);
  } finally { linux.ctx.cleanup(); }
  // and the help names it
  const help = tempCtx();
  try {
    assert.equal(await main(['--help'], help), 0);
    assert.match(help.lines.join('\n'), /^  install-docker +On Windows: install Docker Desktop/m);
  } finally { help.cleanup(); }
});
