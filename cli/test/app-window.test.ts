// ScrutifAI's own window (E6, src/env.ts): `appWindowCommand` and `openInAppWindow`. Stand-ins only: no test here
// starts Edge or any other browser.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { appWindowCommand, appWindowDir, browserCommand, defaultCtx, openInAppWindow, startAppWindow, type AppWindowOn } from '../src/env.ts';

const LINK = 'http://127.0.0.1:8642/auth/local?code=1797983552.b77235c3b6825c14b2d517a068ed14a9.57d677fc6d22';
const HOME = 'C:\\Users\\Ada';
const EDGE_86 = 'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe';
const EDGE_64 = 'C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe';
const WIN_ENV = { 'ProgramFiles(x86)': 'C:\\Program Files (x86)', ProgramFiles: 'C:\\Program Files' };

function windows(o: { there?: string[]; env?: NodeJS.ProcessEnv } = {}): AppWindowOn {
  const there = o.there ?? [EDGE_86];
  return { platform: 'win32', env: o.env ?? WIN_ENV, home: HOME, which: () => null, isFile: (p) => there.includes(p) };
}
function linux(onPath: string[]): AppWindowOn {
  return { platform: 'linux', env: {}, home: '/home/ada', which: (c) => (onPath.includes(c) ? `/usr/bin/${c}` : null), isFile: () => false };
}

test('Windows: Microsoft Edge by its full path, with the address as an app window and a profile of ScrutifAI\'s own', () => {
  assert.deepEqual(appWindowCommand(LINK, windows()), {
    file: EDGE_86,
    args: [`--app=${LINK}`, `--user-data-dir=${join(HOME, '.scrutifai', 'local', 'app-window')}`, '--no-first-run', '--no-default-browser-check', '--disable-features=msImplicitSignin', '--window-size=1280,860'],
  });
  assert.equal(appWindowDir(HOME), join(HOME, '.scrutifai', 'local', 'app-window'));
  // the 64-bit folder when Edge is only there, and the environment's names in any case of letters
  assert.equal(appWindowCommand(LINK, windows({ there: [EDGE_64] }))!.file, EDGE_64);
  assert.equal(appWindowCommand(LINK, windows({ env: { 'PROGRAMFILES(X86)': 'C:\\Program Files (x86)' } }))!.file, EDGE_86);
});

test('Windows: no Edge, or a folder the environment names in a form that is not a plain full path: no app window', () => {
  assert.equal(appWindowCommand(LINK, windows({ there: [] })), null);
  assert.equal(appWindowCommand(LINK, windows({ env: {} })), null);
  // a relative folder, a network share, or one with a sign cmd.exe reads: never looked in (a bare name is looked for
  // in the folder ScrutifAI was started in, which can hold someone else's files)
  for (const dir of ['Program Files', '.', '\\\\server\\share', 'C:/Program Files', 'C:\\Evil&Co', 'C:\\100%']) {
    const exe = `${dir}\\Microsoft\\Edge\\Application\\msedge.exe`;
    assert.equal(appWindowCommand(LINK, { platform: 'win32', env: { ProgramFiles: dir }, home: HOME, which: () => exe, isFile: () => true }), null, dir);
  }
  // Edge on PATH is not used on Windows: only the full path under Program Files
  assert.equal(appWindowCommand(LINK, { platform: 'win32', env: {}, home: HOME, which: () => 'C:\\x\\msedge.exe', isFile: () => true }), null);
});

test('Linux: the first of Edge, Chromium, Chrome and Brave on PATH. macOS: none', () => {
  assert.equal(appWindowCommand(LINK, linux(['google-chrome', 'chromium', 'brave-browser']))!.file, '/usr/bin/chromium');
  assert.equal(appWindowCommand(LINK, linux(['brave-browser', 'chromium-browser']))!.file, '/usr/bin/chromium-browser');
  assert.equal(appWindowCommand(LINK, linux(['microsoft-edge', 'chromium']))!.file, '/usr/bin/microsoft-edge');
  assert.equal(appWindowCommand(LINK, linux(['google-chrome']))!.file, '/usr/bin/google-chrome');
  assert.equal(appWindowCommand(LINK, linux(['brave-browser']))!.args[0], `--app=${LINK}`);
  assert.equal(appWindowCommand(LINK, linux(['firefox'])), null);
  assert.equal(appWindowCommand(LINK, { ...linux(['chromium']), platform: 'darwin' }), null);
});

test('Linux: a browser installed as a snap is passed over, because a snap may not write in a hidden folder of the home folder', () => {
  const on = (paths: Record<string, string>): AppWindowOn =>
    ({ platform: 'linux', env: {}, home: '/home/ada', which: (c) => paths[c] ?? null, isFile: () => false });
  assert.equal(appWindowCommand(LINK, on({ chromium: '/snap/bin/chromium' })), null);
  // the next program in the list is used instead
  assert.equal(appWindowCommand(LINK, on({ chromium: '/snap/bin/chromium', 'google-chrome': '/usr/bin/google-chrome' }))!.file, '/usr/bin/google-chrome');
  // Ubuntu's chromium-browser is a small script that starts the Chromium snap: passed over with it
  assert.equal(appWindowCommand(LINK, on({ chromium: '/snap/bin/chromium', 'chromium-browser': '/usr/bin/chromium-browser' })), null);
  assert.equal(appWindowCommand(LINK, on({ 'chromium-browser': '/usr/bin/chromium-browser', 'brave-browser': '/var/lib/snapd/snap/bin/brave-browser' }))!.file, '/usr/bin/chromium-browser');
  assert.equal(appWindowCommand(LINK, on({ 'brave-browser': '/var/lib/snapd/snap/bin/brave-browser' })), null);
});

test('only ScrutifAI on this PC opens in the app window: an address anywhere else never does', () => {
  for (const ok of ['http://127.0.0.1:8642/', 'http://localhost:8642/teams/1', 'http://[::1]:8642/', LINK]) {
    assert.ok(appWindowCommand(ok, windows()), ok);
  }
  for (const no of ['https://app.scrutifai.com/', 'http://127.0.0.1.evil.test/', 'http://evil.test/?a=127.0.0.1', 'http://localhost.evil.test:8642/',
    'http://192.168.1.5:8642/', 'http://0.0.0.0:8642/', 'http://127.0.0.2:8642/', 'http://2130706433:8642/x', 'http://user@127.0.0.1:8642/',
    'http://localhost@evil.test/', 'file:///C:/Windows/win.ini', 'javascript:alert(1)', 'chrome://settings', '--app=http://127.0.0.1/', '', 7, null, undefined]) {
    if (no === 'http://2130706433:8642/x') {
      // the URL reader turns this number into 127.0.0.1: then it IS this PC, and it is opened as that plain address
      assert.equal(appWindowCommand(no, windows())?.args[0], '--app=http://127.0.0.1:8642/x');
      continue;
    }
    assert.equal(appWindowCommand(no, windows()), null, String(no));
  }
});

test('the address passes the same checks as the browser\'s: nothing a program could read as more than an address', () => {
  for (const bad of ['http://127.0.0.1:8642/ --remote-debugging-port=9222', 'http://127.0.0.1:8642/"x', 'http://127.0.0.1:8642/\n--x', 'http://127.0.0.1:8642/a&b',
    'http://127.0.0.1:8642/%22', 'http://127.0.0.1:8642/a|b', 'http://127.0.0.1:8642/' + 'a'.repeat(2100)]) {
    assert.equal(appWindowCommand(bad, windows()), null, bad);
    assert.equal(browserCommand(bad, 'win32', WIN_ENV), null, bad);
  }
  // one argument for the address, whatever is in it: an array with no shell
  const cmd = appWindowCommand('http://127.0.0.1:8642/auth/local?code=1.2.3#x', windows())!;
  assert.equal(cmd.args.filter((a) => a.includes('127.0.0.1')).length, 1);
  assert.ok(cmd.args.every((a) => a.startsWith('--')));
});

test('openInAppWindow: starts the window\'s program and says "window"; with no program for it, the browser, and says so', async () => {
  const started: { file: string; args: string[] }[] = [];
  const browser: string[] = [];
  const start = (file: string, args: string[]) => { started.push({ file, args }); return true; };
  assert.equal(await openInAppWindow(LINK, windows(), { start, browser: (u) => { browser.push(u); } }), 'window');
  assert.deepEqual(started.map((s) => s.file), [EDGE_86]);
  assert.equal(started[0]!.args[0], `--app=${LINK}`);
  assert.deepEqual(browser, []);
  // no Edge on this PC
  assert.equal(await openInAppWindow(LINK, windows({ there: [] }), { start, browser: (u) => { browser.push(u); } }), 'browser');
  assert.equal(started.length, 1);
  assert.deepEqual(browser, [LINK]);
  // an address that is not this PC's goes to the browser, never to the app window
  assert.equal(await openInAppWindow('https://app.scrutifai.com/', windows(), { start, browser: (u) => { browser.push(u); } }), 'browser');
  assert.equal(started.length, 1);
  assert.deepEqual(browser, [LINK, 'https://app.scrutifai.com/']);
});

test('X10 openInAppWindow: a program that cannot start gives the browser before the answer comes, so a command that ends right after has opened it', async () => {
  const browser: string[] = [];
  const open = { browser: (u: string) => { browser.push(u); } };
  // it throws at the start
  assert.equal(await openInAppWindow(LINK, windows(), { ...open, start: () => { throw new Error('EACCES'); } }), 'browser');
  assert.deepEqual(browser, [LINK]);
  // it fails a moment after the start was asked for (the file went away, Windows refused it): the answer waits for
  // that, says "browser" so the caller's line is true, and the browser has the address by then
  const later = openInAppWindow(LINK, windows(), { ...open, start: () => new Promise<boolean>((r) => { setTimeout(() => r(false), 30); }) });
  assert.equal(browser.length, 1);
  assert.equal(await later, 'browser');
  assert.deepEqual(browser, [LINK, LINK]);
});

test('openInAppWindow: SCRUTIFAI_NO_BROWSER=1 opens nothing at all', async () => {
  const started: unknown[] = [];
  const browser: string[] = [];
  const quiet = windows({ env: { ...WIN_ENV, SCRUTIFAI_NO_BROWSER: '1' } });
  assert.equal(await openInAppWindow(LINK, quiet, { start: (f) => { started.push(f); return true; }, browser: (u) => { browser.push(u); } }), 'browser');
  assert.deepEqual([started, browser], [[], []]);
  // the command's own Ctx is wired to the same function: with the same setting it opens nothing and says "browser"
  const before = process.env.SCRUTIFAI_NO_BROWSER;
  process.env.SCRUTIFAI_NO_BROWSER = '1';
  try { assert.equal(await defaultCtx().openApp(LINK), 'browser'); }
  finally { if (before === undefined) delete process.env.SCRUTIFAI_NO_BROWSER; else process.env.SCRUTIFAI_NO_BROWSER = before; }
});

// N3: the real start, never with a browser: the program is this Node with a small script that writes down what it got.
test('N3 startAppWindow: the real start hands the program its arguments as they are, with no shell and without the install\'s token', async () => {
  const root = mkdtempSync(join(tmpdir(), 'scrutifai-window-'));
  try {
    const script = join(root, 'stand in.cjs');
    writeFileSync(script, 'require("fs").writeFileSync(require("path").join(__dirname, "got.json"), JSON.stringify({ args: process.argv.slice(2), '
      + 'token: process.env.SCRUTIFAI_LOCAL_TOKEN ?? null, kept: process.env.SCRUTIFAI_TEST_KEPT ?? null }));');
    const args = [`--app=${LINK}`, '--user-data-dir=C:\\Users\\A B\\.scrutifai\\local\\app-window', 'a "quoted" & odd %PATH% $HOME word', '--window-size=1280,860'];
    const env = { ...process.env, SCRUTIFAI_LOCAL_TOKEN: 'local-secret-that-stays-here-0123456789', SCRUTIFAI_TEST_KEPT: 'yes' };
    assert.equal(await startAppWindow(process.execPath, [script, ...args], env), true);
    const got = join(root, 'got.json');
    for (const end = Date.now() + 15_000; !existsSync(got) && Date.now() < end;) await new Promise((r) => setTimeout(r, 25));
    await new Promise((r) => setTimeout(r, 50)); // the file is whole
    assert.deepEqual(JSON.parse(readFileSync(got, 'utf8')), { args, token: null, kept: 'yes' });
    // a program that cannot be started: false, and no throw
    assert.equal(await startAppWindow(join(root, 'no-such-program.exe'), args, env), false);
    // a program that gives no sign in time counts as started: the answer does not hang
    const t0 = Date.now();
    assert.equal(await startAppWindow(process.execPath, [script, ...args], env, 0), true);
    assert.ok(Date.now() - t0 < 5000);
  } finally { await new Promise((r) => setTimeout(r, 300)); rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }); }
});

test('X10, with the real start: a window program that is not there gives the browser, and the answer says so', async () => {
  const root = mkdtempSync(join(tmpdir(), 'scrutifai-window-'));
  const browser: string[] = [];
  try {
    const on: AppWindowOn = { platform: 'linux', env: {}, home: root, which: (c) => (c === 'chromium' ? join(root, 'no-such-browser') : null), isFile: () => false };
    assert.equal(await openInAppWindow(LINK, on, { browser: (u) => { browser.push(u); } }), 'browser');
    assert.deepEqual(browser, [LINK]);
  } finally { rmSync(root, { recursive: true, force: true }); }
});
