// The ScrutifAI icon (src/shortcut.ts): the desktop and menu entry `scrutifai up` makes once. Every test works in a
// scratch home with a stand-in for PowerShell. The two tests that run the real Windows PowerShell write only into a
// scratch folder: the real desktop and Start menu are never written to.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, win32 } from 'node:path';
import { runCommand, system32, type RunOptions, type RunResult } from '../src/env.ts';
import { ASSETS_DIR } from '../src/paths.ts';
import { execArg, fromNpxCache, ICON_MADE, ICON_NOT_UPDATED, ICON_STALE, linuxEntry, makeShortcut, NO_ICON, NODE_GUARD, npxPackage, readMark, SHORTCUT_PS, shortcutMark, startFolder, windowsShortcut } from '../src/shortcut.ts';
import { tempCtx, type TestCtx } from './helpers.ts';

const NODE = 'C:\\Program Files\\nodejs\\node.exe';
const ENTRY = 'C:\\Users\\Ada\\AppData\\Roaming\\npm\\node_modules\\scrutifai\\dist\\index.js';
const local = (ctx: TestCtx, ...more: string[]) => join(ctx.home, '.scrutifai', 'local', ...more);

interface PsCall { file: string; args: string[]; env?: NodeJS.ProcessEnv; cwd?: string; timeoutMs?: number }
/** A stand-in for Windows PowerShell: it makes nothing, and says what `said` says. */
function fakePs(said = 'made Desktop\r\nmade Programs\r\n', code = 0) {
  const calls: PsCall[] = [];
  const run = (file: string, args: string[], o?: RunOptions): RunResult => {
    calls.push({ file, args, env: o?.env, cwd: o?.cwd, timeoutMs: o?.timeoutMs });
    return { code, stdout: said, stderr: '' };
  };
  return { calls, run };
}

test('the icon files are in the package: an .ico with the four sizes Windows uses and a 256 px PNG', () => {
  const ico = readFileSync(join(ASSETS_DIR, 'scrutifai.ico'));
  assert.deepEqual([ico.readUInt16LE(0), ico.readUInt16LE(2)], [0, 1], 'an icon file');
  const count = ico.readUInt16LE(4);
  const sizes = Array.from({ length: count }, (_x, i) => ico.readUInt8(6 + 16 * i) || 256).sort((a, b) => a - b);
  assert.deepEqual(sizes, [16, 32, 48, 256]);
  const png = readFileSync(join(ASSETS_DIR, 'scrutifai.png'));
  assert.equal(png.subarray(1, 4).toString('latin1'), 'PNG');
  assert.deepEqual([png.readUInt32BE(16), png.readUInt32BE(20)], [256, 256]);
});

test('the package carries the icon files, and a build with one missing stops', async () => {
  const { execFileSync } = await import('node:child_process');
  const { fileURLToPath } = await import('node:url');
  const cli = fileURLToPath(new URL('..', import.meta.url));
  const out = execFileSync('npm', ['pack', '--dry-run', '--json', '--ignore-scripts'], { cwd: cli, encoding: 'utf8', shell: true });
  const files = (JSON.parse(out)[0].files as { path: string }[]).map((f) => f.path.replace(/\\/g, '/'));
  for (const f of ['assets/scrutifai.ico', 'assets/scrutifai.png']) assert.ok(files.includes(f), f);
  assert.match(readFileSync(join(cli, 'scripts', 'copy-assets.mjs'), 'utf8'), /scrutifai\.ico', 'scrutifai\.png'/);
});

test('Windows: one PowerShell call by full path with the fixed script, every input through the environment', async () => {
  const ps = fakePs();
  const ctx = tempCtx({ run: ps.run, env: { SystemRoot: 'D:\\Win', SCRUTIFAI_LOCAL_TOKEN: 'local-secret-that-stays-here-0123456789' } });
  try {
    assert.equal(await makeShortcut(ctx, { entry: ENTRY, node: NODE }), 'A ScrutifAI icon is on your desktop and in the Start menu.');
    assert.equal(ps.calls.length, 1);
    const c = ps.calls[0]!;
    assert.equal(c.file, 'D:\\Win\\System32\\WindowsPowerShell\\v1.0\\powershell.exe');
    assert.deepEqual(c.args, ['-NoProfile', '-NonInteractive', '-Command', SHORTCUT_PS]);
    assert.equal(c.cwd, 'D:\\Win\\System32\\WindowsPowerShell\\v1.0', 'started in its own folder, not in the folder ScrutifAI was started in');
    assert.ok(c.timeoutMs && c.timeoutMs <= 60_000);
    assert.equal(c.env!.SCRUTIFAI_LNK_TARGET, NODE);
    assert.equal(c.env!.SCRUTIFAI_LNK_ARGS, `"${ENTRY}" up --wait-on-error`);
    assert.equal(c.env!.SCRUTIFAI_LNK_DIR, ctx.home, 'it starts in the user\'s home folder');
    assert.equal(c.env!.SCRUTIFAI_LNK_ICON, local(ctx, 'scrutifai.ico'));
    // the icon is a copy in ScrutifAI's own folder: the package's folder can go away
    assert.deepEqual(readFileSync(local(ctx, 'scrutifai.ico')), readFileSync(join(ASSETS_DIR, 'scrutifai.ico')));
    // nothing of the inputs is in the script's text, and the install's token is not handed on
    for (const v of [NODE, ENTRY, ctx.home]) assert.ok(!c.args.join(' ').includes(v));
    assert.equal(c.env!.SCRUTIFAI_LOCAL_TOKEN, undefined);
    assert.ok(!c.env!.SCRUTIFAI_LNK_ONLY_THERE, 'the first time both are made');
    // X7: the mark keeps what the icon starts, so a later start can tell when that has changed
    assert.deepEqual(readMark(ctx), { made: true, target: NODE, args: `"${ENTRY}" up --wait-on-error` });
  } finally { ctx.cleanup(); }
});

test('the script is fixed text: it reads its inputs from the environment and asks Windows for the two folders', () => {
  for (const name of ['SCRUTIFAI_LNK_TARGET', 'SCRUTIFAI_LNK_ARGS', 'SCRUTIFAI_LNK_DIR', 'SCRUTIFAI_LNK_ICON', 'SCRUTIFAI_LNK_ONLY_THERE']) assert.ok(SHORTCUT_PS.includes(`$env:${name}`), name);
  assert.ok(SHORTCUT_PS.includes('[Environment]::GetFolderPath($name)'), 'a desktop that was moved (OneDrive) is found');
  assert.ok(SHORTCUT_PS.includes("@('Desktop', 'Programs')"));
  assert.ok(SHORTCUT_PS.includes("'ScrutifAI.lnk'"));
  assert.doesNotMatch(SHORTCUT_PS, /Invoke-Expression|iex |\$ExecutionContext|Start-Process|DownloadString/i);
});

test('the icon is made once: with the mark there, nothing runs and nothing is said, so a deleted icon stays deleted', async () => {
  const ps = fakePs();
  const ctx = tempCtx({ run: ps.run });
  try {
    assert.ok(await makeShortcut(ctx, { entry: ENTRY, node: NODE }));
    assert.equal(await makeShortcut(ctx, { entry: ENTRY, node: NODE }), undefined);
    assert.equal(ps.calls.length, 1);
  } finally { ctx.cleanup(); }
});

test('Windows: what is said follows what was made, and a call that made nothing is tried again at the next start', async () => {
  for (const [said, line, marked] of [
    ['made Desktop\r\nfailed Programs\r\n', ICON_MADE.windows.desktop, true],
    ['none Desktop\r\nmade Programs\r\n', ICON_MADE.windows.menu, true],
    ['failed Desktop\r\nfailed Programs\r\n', NO_ICON, false],
    ['refused\r\n', NO_ICON, false],
    ['', NO_ICON, false],
  ] as const) {
    const ctx = tempCtx({ run: fakePs(said).run });
    try {
      assert.equal(await makeShortcut(ctx, { entry: ENTRY, node: NODE }), line, said);
      assert.equal(existsSync(shortcutMark(ctx)), marked, said);
    } finally { ctx.cleanup(); }
  }
  // PowerShell itself failed (not there, stopped after its time limit): its words are never read as "made"
  const ctx = tempCtx({ run: fakePs('made Desktop\r\nmade Programs\r\n', 1).run });
  try {
    assert.equal(await makeShortcut(ctx, { entry: ENTRY, node: NODE }), NO_ICON);
    assert.ok(!existsSync(shortcutMark(ctx)));
  } finally { ctx.cleanup(); }
  // and a throw never reaches `up`
  const broken = tempCtx({ run: () => { throw new Error('no such program'); } });
  try {
    assert.equal(await makeShortcut(broken, { entry: ENTRY, node: NODE }), NO_ICON);
  } finally { broken.cleanup(); }
});

test('started from npx\'s cache: the icon runs npx through cmd.exe by full path, never a file in the cache', () => {
  const root = mkdtempSync(join(tmpdir(), 'scrutifai-npx-'));
  const ctx = tempCtx({ env: { SystemRoot: 'C:\\Windows' } });
  try {
    const node = join(root, 'node.exe');
    writeFileSync(join(root, 'npx.cmd'), '@echo off\r\n');
    const cached = 'C:\\Users\\Ada\\AppData\\Local\\npm-cache\\_npx\\1a2b3c\\node_modules\\scrutifai\\dist\\index.js';
    assert.equal(fromNpxCache(cached), true);
    assert.equal(fromNpxCache(ENTRY), false);
    assert.equal(fromNpxCache('/home/ada/.npm/_npx/1a2b/node_modules/scrutifai/dist/index.js'), true);
    assert.equal(fromNpxCache('C:\\Users\\my_npx\\scrutifai\\dist\\index.js'), false, 'a whole part of the path, not a part of a name');
    const s = windowsShortcut(ctx, { entry: cached, node, version: '1.2.3' }, 'C:\\Users\\Ada\\.scrutifai\\local\\scrutifai.ico');
    // X7: this version by number, with `--package`. Y1: started in ScrutifAI's own folder, and only while that folder
    // has its package.json (see the Y1 tests below). Z2: and its node.cmd, and while the npx.cmd it names is there
    const stale = `(echo ${ICON_STALE} & pause)`;
    assert.deepEqual(s, {
      target: 'C:\\Windows\\System32\\cmd.exe',
      args: `/d /s /c "if not exist package.json ${stale} else if not exist node_modules\\.bin\\node.cmd ${stale} else if not exist "${join(root, 'npx.cmd')}" ${stale} else ("${join(root, 'npx.cmd')}" -y --package scrutifai@1.2.3 -- scrutifai up --wait-on-error)"`,
      dir: local(ctx), icon: 'C:\\Users\\Ada\\.scrutifai\\local\\scrutifai.ico',
    });
    assert.ok(!s!.args.includes('_npx'));
    // without a version given: this package's own
    const own = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8')).version as string;
    assert.ok(windowsShortcut(ctx, { entry: cached, node }, 'C:\\i.ico')!.args.includes(` --package scrutifai@${own} -- scrutifai up`));
    // a version that is not a plain version number is never put on a command line
    for (const bad of ['', 'latest', '1.2', '1.2.3 & calc', '1.2.3"', '^1.2.3', '1.2.3\n']) assert.equal(windowsShortcut(ctx, { entry: cached, node, version: bad }, 'C:\\i.ico'), null, bad);
    // no npx.cmd next to this Node: no icon
    rmSync(join(root, 'npx.cmd'));
    assert.equal(windowsShortcut(ctx, { entry: cached, node }, 'C:\\i.ico'), null);
  } finally { ctx.cleanup(); rmSync(root, { recursive: true, force: true }); }
});

test('a path cmd.exe could read as more than text gets no icon, one plain line, and is not tried at every start', async () => {
  const icon = 'C:\\Users\\Ada\\.scrutifai\\local\\scrutifai.ico';
  const ctx = tempCtx();
  try {
    for (const bad of ['C:\\Users\\A&B\\index.js', 'C:\\Users\\100%\\index.js', 'C:\\Users\\a"b\\index.js', 'C:\\Users\\a^b\\index.js', 'C:\\Users\\a!b\\index.js',
      'C:\\Users\\a|b\\index.js', 'C:\\Users\\a<b>\\index.js', '\\\\server\\share\\index.js', 'index.js', 'C:/Users/Ada/index.js', 'C:\\Users\\Ada\nx\\index.js']) {
      assert.equal(windowsShortcut(ctx, { entry: bad, node: NODE }, icon), null, bad);
      assert.equal(windowsShortcut(ctx, { entry: ENTRY, node: bad }, icon), null, bad);
      assert.equal(windowsShortcut(ctx, { entry: ENTRY, node: NODE }, bad), null, bad);
      assert.equal(windowsShortcut({ ...ctx, home: bad }, { entry: ENTRY, node: NODE }, icon), null, bad);
    }
    // names with spaces, brackets, commas and other letters are plain
    const fine = windowsShortcut({ ...ctx, home: 'C:\\Users\\Zoë Müller (2), a' }, { entry: 'C:\\Program Files (x86)\\s\\index.js', node: NODE }, icon);
    assert.equal(fine?.args, '"C:\\Program Files (x86)\\s\\index.js" up --wait-on-error');
  } finally { ctx.cleanup(); }
  const ps = fakePs();
  const odd = tempCtx({ run: ps.run, homeName: 'A&B' });
  try {
    assert.equal(await makeShortcut(odd, { entry: ENTRY, node: NODE }), 'ScrutifAI could not make its desktop icon on this PC. To start ScrutifAI, run: npx scrutifai start');
    assert.equal(ps.calls.length, 0, 'PowerShell is not started at all');
    assert.equal(await makeShortcut(odd, { entry: ENTRY, node: NODE }), undefined, 'said once');
  } finally { odd.cleanup(); }
});

test('macOS gets no icon, no mark and no line', async () => {
  const ps = fakePs();
  const ctx = tempCtx({ run: ps.run, platform: 'darwin' });
  try {
    assert.equal(await makeShortcut(ctx, { entry: '/usr/local/lib/node_modules/scrutifai/dist/index.js', node: '/usr/local/bin/node' }), undefined);
    assert.equal(ps.calls.length, 0);
    assert.ok(!existsSync(join(ctx.home, '.scrutifai')));
  } finally { ctx.cleanup(); }
});

// -- Linux ------------------------------------------------------------------------------------------------------

/** Read an Exec value back the way a desktop does (Desktop Entry Specification, "The Exec key"): first the escapes
 *  of every string value, then arguments between double quotes with a backslash before " ` $ and \, then %% as %. */
function readExec(value: string): string[] {
  const text = value.replace(/\\(.)/g, (_m, c: string) => ({ s: ' ', n: '\n', t: '\t', r: '\r' }[c] ?? c));
  const args: string[] = [];
  let i = 0;
  while (i < text.length) {
    if (text[i] === ' ') { i += 1; continue; }
    let arg = '';
    if (text[i] === '"') {
      i += 1;
      while (i < text.length && text[i] !== '"') {
        if (text[i] === '\\' && '"`$\\'.includes(text[i + 1] ?? '')) i += 1;
        arg += text[i];
        i += 1;
      }
      i += 1;
    } else {
      while (i < text.length && text[i] !== ' ') { arg += text[i]; i += 1; }
    }
    args.push(arg.replace(/%%/g, '%'));
  }
  return args;
}

test('execArg: an argument a desktop reads back as the same text', () => {
  for (const a of ['plain', 'two words', 'a "quote"', 'back\\slash', 'cost $5 `now`', '100% sure', "PATH='/opt/n':\"$PATH\"; export PATH; exec '/opt/n/npx' -y scrutifai up"]) {
    assert.deepEqual(readExec(`/bin/sh -c ${execArg(a)}`), ['/bin/sh', '-c', a], a);
  }
  // the two examples the specification gives: a backslash is four, a dollar sign is \\$
  assert.equal(execArg('\\'), '"\\\\\\\\"');
  assert.equal(execArg('$'), '"\\\\$"');
});

test('Linux: the menu entry starts this command with Node\'s folder first on PATH, in a terminal, with the icon', () => {
  const text = linuxEntry({ node: '/home/ada/.nvm/versions/node/v22.1.0/bin/node', entry: '/home/ada/.nvm/versions/node/v22.1.0/lib/node_modules/scrutifai/dist/index.js' },
    '/home/ada/.scrutifai/local/scrutifai.png')!;
  const lines = text.split('\n');
  assert.equal(lines[0], '[Desktop Entry]');
  for (const l of ['Type=Application', 'Name=ScrutifAI', 'Terminal=true', 'Icon=/home/ada/.scrutifai/local/scrutifai.png']) assert.ok(lines.includes(l), l);
  const exec = lines.find((l) => l.startsWith('Exec='))!.slice(5);
  assert.deepEqual(readExec(exec), ['/bin/sh', '-c',
    "PATH='/home/ada/.nvm/versions/node/v22.1.0/bin':\"$PATH\"; export PATH; exec '/home/ada/.nvm/versions/node/v22.1.0/bin/node' '/home/ada/.nvm/versions/node/v22.1.0/lib/node_modules/scrutifai/dist/index.js' up --wait-on-error"]);
  // a path that would end a quoted part of the shell line gets no entry
  assert.equal(linuxEntry({ node: "/home/a'b/node", entry: '/x/index.js' }, '/i.png'), null);
  assert.equal(linuxEntry({ node: '/usr/bin/node', entry: "/home/o'neil/index.js" }, '/i.png'), null);
  assert.equal(linuxEntry({ node: '/usr/bin/node', entry: '/x/a\nb/index.js' }, '/i.png'), null);
  assert.equal(linuxEntry({ node: '/usr/bin/node', entry: '/x/index.js' }, "/home/a'b/i.png"), null);
});

test('Linux, started from npx\'s cache: the entry runs the npx next to this Node', () => {
  const root = mkdtempSync(join(tmpdir(), 'scrutifai-npx-')).replace(/\\/g, '/');
  try {
    mkdirSync(`${root}/bin`);
    const entry = `${root}/.npm/_npx/1a2b/node_modules/scrutifai/dist/index.js`;
    assert.equal(linuxEntry({ node: `${root}/bin/node`, entry }, '/i.png', `${root}/own`), null, 'no npx next to this Node: no entry');
    writeFileSync(`${root}/bin/npx`, '');
    const exec = linuxEntry({ node: `${root}/bin/node`, entry, version: '1.2.3' }, '/i.png', `${root}/own`)!.split('\n').find((l) => l.startsWith('Exec='))!.slice(5);
    assert.deepEqual(readExec(exec), ['/bin/sh', '-c',
      `cd '${root}/own' && [ -f package.json ] || { echo '${ICON_STALE}'; read _; exit 1; }; PATH='${root}/bin':"$PATH"; export PATH; exec '${root}/bin/npx' -y --package scrutifai@1.2.3 -- scrutifai up --wait-on-error`]);
    assert.ok(!exec.includes('_npx'));
    // Y1: the desktop is told the start folder too
    assert.ok(linuxEntry({ node: `${root}/bin/node`, entry, version: '1.2.3' }, '/i.png', `${root}/own`)!.split('\n').includes(`Path=${root}/own`));
    // no folder of its own to start in, or one whose name would end a quoted part of the shell line: no entry
    assert.equal(linuxEntry({ node: `${root}/bin/node`, entry, version: '1.2.3' }, '/i.png'), null);
    assert.equal(linuxEntry({ node: `${root}/bin/node`, entry, version: '1.2.3' }, '/i.png', null), null);
    assert.equal(linuxEntry({ node: `${root}/bin/node`, entry, version: '1.2.3' }, '/i.png', `${root}/o'wn`), null);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('Linux: the entry goes into the app menu and onto the desktop when there is one, both able to run', async () => {
  const ctx = tempCtx({ platform: 'linux' });
  try {
    mkdirSync(join(ctx.home, 'Desktop'), { recursive: true });
    const said = await makeShortcut(ctx, { entry: '/usr/lib/node_modules/scrutifai/dist/index.js', node: '/usr/bin/node' });
    assert.equal(said, 'A ScrutifAI icon is on your desktop and in the app menu.');
    const menu = join(ctx.home, '.local', 'share', 'applications', 'scrutifai.desktop');
    const desk = join(ctx.home, 'Desktop', 'scrutifai.desktop');
    assert.equal(readFileSync(desk, 'utf8'), readFileSync(menu, 'utf8'));
    assert.match(readFileSync(menu, 'utf8'), /^Exec=\/bin\/sh -c "/m);
    if (process.platform !== 'win32') for (const f of [menu, desk]) assert.equal(statSync(f).mode & 0o777, 0o755);
    assert.deepEqual(readFileSync(local(ctx, 'scrutifai.png')), readFileSync(join(ASSETS_DIR, 'scrutifai.png')));
    assert.ok(readFileSync(menu, 'utf8').includes(`Icon=${local(ctx, 'scrutifai.png').replace(/\\/g, '\\\\')}`));
    assert.equal(readMark(ctx)!.made, true);
    assert.equal(readMark(ctx)!.target, '/usr/bin/node');
    assert.deepEqual(ctx.ran, [], 'no program is run when xdg-user-dir is not there');
  } finally { ctx.cleanup(); }
});

test('Linux: the desktop folder is the one xdg-user-dir names. With no desktop folder there is the menu entry only', async () => {
  const named = tempCtx({ platform: 'linux', onPath: ['xdg-user-dir'], run: (_f, args) => ({ code: 0, stdout: args[0] === 'DESKTOP' ? `${join(named.home, 'Schreibtisch')}\n` : '', stderr: '' }) });
  const none = tempCtx({ platform: 'linux', onPath: ['xdg-user-dir'], run: () => ({ code: 0, stdout: `${none.home}\n`, stderr: '' }) });
  const opts = { entry: '/usr/lib/node_modules/scrutifai/dist/index.js', node: '/usr/bin/node' };
  try {
    mkdirSync(join(named.home, 'Schreibtisch'), { recursive: true });
    mkdirSync(join(named.home, 'Desktop'), { recursive: true });
    assert.equal(await makeShortcut(named, opts), ICON_MADE.linux.both);
    assert.ok(existsSync(join(named.home, 'Schreibtisch', 'scrutifai.desktop')));
    assert.ok(!existsSync(join(named.home, 'Desktop', 'scrutifai.desktop')));
    assert.deepEqual(named.ran.map((r) => r.args), [['DESKTOP']]);
    // xdg-user-dir names the home folder when there is no desktop folder: nothing is put into the home folder
    assert.equal(await makeShortcut(none, opts), 'A ScrutifAI icon is in the app menu.');
    assert.ok(existsSync(join(none.home, '.local', 'share', 'applications', 'scrutifai.desktop')));
    assert.ok(!existsSync(join(none.home, 'scrutifai.desktop')));
  } finally { named.cleanup(); none.cleanup(); }
});

// -- the real Windows PowerShell, writing into a scratch folder only ----------------------------------------------

const FOLDER_OF = '[Environment]::GetFolderPath($name)';
const onWindows = process.platform === 'win32';
const realPs = () => system32(win32.join('WindowsPowerShell', 'v1.0', 'powershell.exe'));

test('real Windows PowerShell: the fixed script makes both shortcuts with the target, arguments, start folder and icon it was given', { skip: !onWindows }, async () => {
  const root = mkdtempSync(join(tmpdir(), 'scrutifai-lnk-'));
  try {
    // The one change for this test: the two folders are scratch folders, not the ones Windows names. The rest of the
    // script is the text `up` runs.
    assert.equal(SHORTCUT_PS.split(FOLDER_OF).length, 2);
    const script = SHORTCUT_PS.replace(FOLDER_OF, '(Join-Path $env:SCRUTIFAI_TEST_FOLDERS $name)');
    for (const f of ['Desktop', 'Programs']) mkdirSync(join(root, f));
    const home = join(root, 'home of Zoë (1), a');
    mkdirSync(home);
    const icon = join(root, 'scrutifai.ico');
    copyFileSync(join(ASSETS_DIR, 'scrutifai.ico'), icon);
    const args = '"C:\\Program Files (x86)\\it\'s $here, `ok`\\index.js" up --wait-on-error';
    const env = { ...process.env, SCRUTIFAI_LNK_TARGET: process.execPath, SCRUTIFAI_LNK_ARGS: args, SCRUTIFAI_LNK_DIR: home, SCRUTIFAI_LNK_ICON: icon,
      SCRUTIFAI_TEST_FOLDERS: root };
    const made = await runCommand(realPs(), ['-NoProfile', '-NonInteractive', '-Command', script], process.env, { env, timeoutMs: 60_000 });
    assert.equal(made.code, 0, made.stderr);
    assert.deepEqual(made.stdout.trim().split(/\r?\n/), ['made Desktop', 'made Programs']);
    // read the two files back with Windows' own reader
    const read = '$s = New-Object -ComObject WScript.Shell; foreach ($n in @(\'Desktop\', \'Programs\')) { '
      + '$l = $s.CreateShortcut((Join-Path (Join-Path $env:SCRUTIFAI_TEST_FOLDERS $n) \'ScrutifAI.lnk\')); '
      + '[Console]::OutputEncoding = [Text.Encoding]::UTF8; $l.TargetPath; $l.Arguments; $l.WorkingDirectory; $l.IconLocation }';
    const back = await runCommand(realPs(), ['-NoProfile', '-NonInteractive', '-Command', read], process.env, { env, timeoutMs: 60_000 });
    assert.equal(back.code, 0, back.stderr);
    const one = [process.execPath, args, home, `${icon},0`];
    assert.deepEqual(back.stdout.trim().split(/\r?\n/).map((l) => l.toLowerCase()), [...one, ...one].map((l) => l.toLowerCase()));
    // a folder Windows does not have is "none", and missing inputs are refused: nothing is made
    rmSync(join(root, 'Desktop'), { recursive: true });
    const partly = await runCommand(realPs(), ['-NoProfile', '-NonInteractive', '-Command', script], process.env, { env, timeoutMs: 60_000 });
    assert.deepEqual(partly.stdout.trim().split(/\r?\n/), ['none Desktop', 'made Programs']);
    const empty = await runCommand(realPs(), ['-NoProfile', '-NonInteractive', '-Command', script], process.env,
      { env: { ...env, SCRUTIFAI_LNK_TARGET: '' }, timeoutMs: 60_000 });
    assert.equal(empty.stdout.trim(), 'refused');
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('real Windows PowerShell: Windows names a desktop folder and a Start menu folder that are there (nothing is written)', { skip: !onWindows }, async () => {
  const ask = `foreach ($name in @('Desktop', 'Programs')) { $folder = ${FOLDER_OF}; [bool]($folder -and (Test-Path -LiteralPath $folder -PathType Container)) }`;
  const r = await runCommand(realPs(), ['-NoProfile', '-NonInteractive', '-Command', ask], process.env, { timeoutMs: 60_000 });
  assert.equal(r.code, 0, r.stderr);
  assert.deepEqual(r.stdout.trim().split(/\r?\n/), ['True', 'True']);
});

test('real cmd.exe: the npx form of the shortcut runs the npx.cmd it names, with a space and brackets in its path, and hands it the four words', { skip: !onWindows }, async () => {
  const root = mkdtempSync(join(tmpdir(), 'scrutifai-npx-'));
  const ctx = tempCtx();
  try {
    const dir = join(root, 'Program Files (x86)', 'node js');
    mkdirSync(dir, { recursive: true });
    // a stand-in for npx: it writes down what it was given, and starts nothing
    writeFileSync(join(dir, 'npx.cmd'), '@echo off\r\n>"%~dp0given.txt" echo %*\r\n');
    const s = windowsShortcut({ ...ctx, env: process.env }, { entry: 'C:\\c\\_npx\\1\\node_modules\\scrutifai\\dist\\index.js', node: join(dir, 'node.exe'), version: '1.2.3' }, join(root, 'i.ico'))!;
    assert.equal(s.target.toLowerCase(), system32('cmd.exe').toLowerCase());
    // a shortcut hands its arguments to the program as one line: the same here
    await new Promise<void>((resolve, reject) => {
      const child = spawn(s.target, [s.args], { shell: false, windowsVerbatimArguments: true, windowsHide: true, cwd: s.dir, stdio: 'ignore' });
      child.on('error', reject);
      child.on('close', () => resolve());
    });
    assert.equal(readFileSync(join(dir, 'given.txt'), 'utf8').trim(), '-y --package scrutifai@1.2.3 -- scrutifai up --wait-on-error');
  } finally { ctx.cleanup(); rmSync(root, { recursive: true, force: true }); }
});


// -- fix round after review ----------------------------------------------------------------------------------------

const READ_BACK = '$s = New-Object -ComObject WScript.Shell; [Console]::OutputEncoding = [Text.Encoding]::UTF8; foreach ($n in @(\'Desktop\', \'Programs\')) { '
  + '$f = Join-Path (Join-Path $env:SCRUTIFAI_TEST_FOLDERS $n) \'ScrutifAI.lnk\'; if (Test-Path -LiteralPath $f) { '
  + '$l = $s.CreateShortcut($f); $l.TargetPath; $l.Arguments; $l.WorkingDirectory; $l.IconLocation } else { \'no \' + $n } }';
const scratchScript = () => SHORTCUT_PS.replace(FOLDER_OF, '(Join-Path $env:SCRUTIFAI_TEST_FOLDERS $name)');
const ps1 = (script: string, env: NodeJS.ProcessEnv) => runCommand(realPs(), ['-NoProfile', '-NonInteractive', '-Command', script], process.env, { env, timeoutMs: 60_000 });
const linesOf = (r: RunResult) => r.stdout.trim().split(/\r?\n/);

test('X7: the mark keeps the icon\'s target and arguments. The same ones at a later start: nothing runs and nothing is said', async () => {
  const ps = fakePs();
  const ctx = tempCtx({ run: ps.run });
  try {
    assert.equal(readMark(ctx), null);
    assert.ok(await makeShortcut(ctx, { entry: ENTRY, node: NODE }));
    const text = readFileSync(shortcutMark(ctx), 'utf8');
    assert.deepEqual(Object.keys(JSON.parse(text)).sort(), ['args', 'at', 'made', 'target']);
    assert.equal(await makeShortcut(ctx, { entry: ENTRY, node: NODE }), undefined);
    assert.equal(ps.calls.length, 1);
    assert.equal(readFileSync(shortcutMark(ctx), 'utf8'), text);
  } finally { ctx.cleanup(); }
});

test('X7: when the icon\'s target has changed (a Node that was replaced, a cache that was cleaned), it is written again only where it still is, and nothing is said', async () => {
  const ps = fakePs();
  const ctx = tempCtx({ run: ps.run });
  const newNode = 'C:\\Program Files\\nodejs 24\\node.exe';
  try {
    assert.ok(await makeShortcut(ctx, { entry: ENTRY, node: NODE }));
    assert.equal(await makeShortcut(ctx, { entry: ENTRY, node: newNode }), undefined, 'a repair is not news');
    assert.equal(ps.calls.length, 2);
    const c = ps.calls[1]!;
    assert.deepEqual(c.args, ['-NoProfile', '-NonInteractive', '-Command', SHORTCUT_PS]);
    assert.equal(c.env!.SCRUTIFAI_LNK_TARGET, newNode);
    assert.equal(c.env!.SCRUTIFAI_LNK_ONLY_THERE, '1', 'a shortcut the user deleted stays gone');
    assert.deepEqual(readMark(ctx), { made: true, target: newNode, args: `"${ENTRY}" up --wait-on-error` });
    // and then it is quiet again
    assert.equal(await makeShortcut(ctx, { entry: ENTRY, node: newNode }), undefined);
    assert.equal(ps.calls.length, 2);
    // another entry file (a newer copy in another cache folder) is a change too
    const other = ENTRY.replace('npm\\node_modules', 'pnpm\\dlx-1a2b\\node_modules');
    assert.equal(await makeShortcut(ctx, { entry: other, node: newNode }), undefined);
    assert.equal(ps.calls.length, 3);
    assert.equal(readMark(ctx)!.args, `"${other}" up --wait-on-error`);
  } finally { ctx.cleanup(); }
  // the user deleted both: Windows PowerShell says so, the mark takes the new target and no later start asks again
  const gone = fakePs('gone Desktop\r\ngone Programs\r\n');
  const del = tempCtx({ run: gone.run });
  try {
    mkdirSync(local(del), { recursive: true });
    writeFileSync(shortcutMark(del), JSON.stringify({ at: 'x', made: true, target: NODE, args: 'old' }));
    assert.equal(await makeShortcut(del, { entry: ENTRY, node: NODE }), undefined);
    assert.equal(await makeShortcut(del, { entry: ENTRY, node: NODE }), undefined);
    assert.equal(gone.calls.length, 1);
  } finally { del.cleanup(); }
  // a repair that PowerShell could not do is tried again at the next start
  const failing = fakePs('failed Desktop\r\nmade Programs\r\n');
  const again = tempCtx({ run: failing.run });
  try {
    mkdirSync(local(again), { recursive: true });
    writeFileSync(shortcutMark(again), JSON.stringify({ at: 'x', made: true, target: NODE, args: 'old' }));
    assert.equal(await makeShortcut(again, { entry: ENTRY, node: NODE }), undefined);
    assert.equal(readMark(again)!.args, 'old');
    assert.equal(await makeShortcut(again, { entry: ENTRY, node: NODE }), undefined);
    assert.equal(failing.calls.length, 2);
  } finally { again.cleanup(); }
});

test('X7: a mark from before the target was kept in it counts as an icon made for an unknown target: written again where it still is', async () => {
  const ps = fakePs();
  const ctx = tempCtx({ run: ps.run });
  try {
    mkdirSync(local(ctx), { recursive: true });
    writeFileSync(shortcutMark(ctx), '2026-12-22T10:00:00.000Z\n');
    assert.deepEqual(readMark(ctx), { made: true });
    assert.equal(await makeShortcut(ctx, { entry: ENTRY, node: NODE }), undefined);
    assert.equal(ps.calls.length, 1);
    assert.equal(ps.calls[0]!.env!.SCRUTIFAI_LNK_ONLY_THERE, '1');
    assert.equal(readMark(ctx)!.target, NODE);
  } finally { ctx.cleanup(); }
});

test('X7: an icon that could not be made for its paths is made when the paths have changed, and is not asked for again while they are the same', async () => {
  const ps = fakePs();
  const odd = tempCtx({ run: ps.run });
  try {
    assert.equal(await makeShortcut(odd, { entry: 'C:\\Users\\A&B\\index.js', node: NODE }), NO_ICON);
    assert.deepEqual(readMark(odd), { made: false });
    assert.equal(await makeShortcut(odd, { entry: 'C:\\Users\\A&B\\index.js', node: NODE }), undefined);
    assert.equal(ps.calls.length, 0);
    // installed again in a folder with a plain name: now there is an icon, made as the first time (both places)
    assert.equal(await makeShortcut(odd, { entry: ENTRY, node: NODE }), ICON_MADE.windows.both);
    assert.ok(!ps.calls[0]!.env!.SCRUTIFAI_LNK_ONLY_THERE);
    assert.equal(readMark(odd)!.made, true);
  } finally { odd.cleanup(); }
});

test('X7: npx\'s own note of what it was asked for decides whether the icon may name the registry\'s package', () => {
  const root = mkdtempSync(join(tmpdir(), 'scrutifai-npx-'));
  try {
    const folder = join(root, '_npx', '1a2b3c');
    const entry = join(folder, 'node_modules', 'scrutifai', 'dist', 'index.js');
    mkdirSync(folder, { recursive: true });
    const asked = (packages: unknown) => writeFileSync(join(folder, 'package.json'), JSON.stringify({ dependencies: {}, _npx: { packages } }));
    // no note (an older npm), or a note that cannot be read: the registry's package of this number
    assert.equal(npxPackage(entry, '1.2.3'), 'scrutifai@1.2.3');
    writeFileSync(join(folder, 'package.json'), '{ not json');
    assert.equal(npxPackage(entry, '1.2.3'), 'scrutifai@1.2.3');
    for (const ok of [['scrutifai'], ['scrutifai@latest'], ['scrutifai@next'], ['scrutifai@1.2.3'], ['scrutifai@^1.0.0'], ['other', 'scrutifai']]) {
      asked(ok);
      assert.equal(npxPackage(entry, '1.2.3'), 'scrutifai@1.2.3', JSON.stringify(ok));
    }
    // started from a file or another address (a tester's tarball): the registry's package of that number is another
    // program or none, so the icon is not made
    for (const other of [['./scrutifai-1.2.3.tgz'], ['C:\\Users\\Ada\\scrutifai-1.2.3.tgz'], ['file:../cli'], ['https://example.com/scrutifai.tgz'], ['github:someone/scrutifai'],
      ['scrutifai@npm:other@1.0.0'], ['scrutifai@file:../cli'], ['other']]) {
      asked(other);
      assert.equal(npxPackage(entry, '1.2.3'), null, JSON.stringify(other));
    }
    asked(['scrutifai']);
    for (const bad of ['', 'latest', '1.2.3 & calc']) assert.equal(npxPackage(entry, bad), null, bad);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('X7 Linux: a changed target rewrites the entries that are still there, and a deleted one stays deleted', async () => {
  const ctx = tempCtx({ platform: 'linux' });
  const menu = join(ctx.home, '.local', 'share', 'applications', 'scrutifai.desktop');
  const desk = join(ctx.home, 'Desktop', 'scrutifai.desktop');
  const entry = '/home/ada/.nvm/versions/node/v22.1.0/lib/node_modules/scrutifai/dist/index.js';
  try {
    mkdirSync(join(ctx.home, 'Desktop'), { recursive: true });
    assert.equal(await makeShortcut(ctx, { entry, node: '/home/ada/.nvm/versions/node/v22.1.0/bin/node' }), ICON_MADE.linux.both);
    rmSync(desk); // the user did not want it on the desktop
    // nvm replaced Node 22 with 24: the menu entry would start nothing
    assert.equal(await makeShortcut(ctx, { entry: entry.replace('v22.1.0', 'v24.0.0'), node: '/home/ada/.nvm/versions/node/v24.0.0/bin/node' }), undefined);
    assert.ok(readFileSync(menu, 'utf8').includes("exec '/home/ada/.nvm/versions/node/v24.0.0/bin/node'"));
    assert.ok(!readFileSync(menu, 'utf8').includes('v22.1.0'));
    assert.ok(!existsSync(desk));
    assert.equal(readMark(ctx)!.target, '/home/ada/.nvm/versions/node/v24.0.0/bin/node');
  } finally { ctx.cleanup(); }
});

test('X8: when Windows cannot keep the icon\'s paths as they are, no icon is made, one plain line says so, and it is not tried at every start', async () => {
  const ps = fakePs('changed Desktop\r\nchanged Programs\r\n');
  const ctx = tempCtx({ run: ps.run });
  try {
    assert.equal(await makeShortcut(ctx, { entry: ENTRY, node: NODE }), NO_ICON);
    assert.deepEqual(readMark(ctx), { made: false, target: NODE, args: `"${ENTRY}" up --wait-on-error` });
    assert.equal(await makeShortcut(ctx, { entry: ENTRY, node: NODE }), undefined);
    assert.equal(ps.calls.length, 1);
  } finally { ctx.cleanup(); }
});

test('X8 real Windows PowerShell: a shortcut whose paths have Arabic and Chinese letters is read back, and one that came back changed is removed', { skip: !onWindows }, async () => {
  const root = mkdtempSync(join(tmpdir(), 'scrutifai-lnk-'));
  try {
    for (const f of ['Desktop', 'Programs']) mkdirSync(join(root, f));
    const home = join(root, 'بيت 家 home');
    mkdirSync(home);
    const icon = join(home, 'scrutifai.ico');
    copyFileSync(join(ASSETS_DIR, 'scrutifai.ico'), icon);
    const args = `"${join(home, 'index.js')}" up --wait-on-error`;
    const env = { ...process.env, SCRUTIFAI_LNK_TARGET: process.execPath, SCRUTIFAI_LNK_ARGS: args, SCRUTIFAI_LNK_DIR: home, SCRUTIFAI_LNK_ICON: icon, SCRUTIFAI_TEST_FOLDERS: root };
    const made = await ps1(scratchScript(), env);
    assert.equal(made.code, 0, made.stderr);
    const back = linesOf(await ps1(READ_BACK, env));
    if (linesOf(made).join() === 'made Desktop,made Programs') {
      // this Windows keeps such letters: then what was made is exactly what was asked for
      assert.deepEqual(back.map((l) => l.toLowerCase()), [...[process.execPath, args, home, `${icon},0`], ...[process.execPath, args, home, `${icon},0`]].map((l) => l.toLowerCase()));
    } else {
      // this Windows writes "?" for them (a Western system code page): the script saw it and left no shortcut behind
      assert.deepEqual(linesOf(made), ['changed Desktop', 'changed Programs']);
      assert.deepEqual(back, ['no Desktop', 'no Programs']);
    }
    // a target with such letters is refused by Windows itself, or kept whole: never made with another path
    const odd = join(home, 'node.exe');
    copyFileSync(process.execPath, odd);
    const target = await ps1(scratchScript(), { ...env, SCRUTIFAI_LNK_TARGET: odd, SCRUTIFAI_LNK_ARGS: 'up', SCRUTIFAI_LNK_DIR: root, SCRUTIFAI_LNK_ICON: join(root, 'i.ico') });
    const after = linesOf(await ps1(READ_BACK, env));
    if (linesOf(target).join() === 'made Desktop,made Programs') assert.equal(after[0]!.toLowerCase(), odd.toLowerCase());
    else { assert.deepEqual(linesOf(target), ['changed Desktop', 'changed Programs']); assert.deepEqual(after, ['no Desktop', 'no Programs']); }
    // a sign that Windows would turn into a real double quote (U+FF02) never ends up in a shortcut as one
    const quote = await ps1(scratchScript(), { ...env, SCRUTIFAI_LNK_ARGS: '"C:\\a\uFF02b\\index.js" up', SCRUTIFAI_LNK_DIR: root, SCRUTIFAI_LNK_ICON: join(root, 'i.ico') });
    const kept = linesOf(await ps1(READ_BACK, env));
    if (linesOf(quote).join() === 'made Desktop,made Programs') assert.equal(kept[1], '"C:\\a\uFF02b\\index.js" up');
    else { assert.deepEqual(linesOf(quote), ['changed Desktop', 'changed Programs']); assert.deepEqual(kept, ['no Desktop', 'no Programs']); }
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('X7 real Windows PowerShell: the repair writes a shortcut again only where it still is', { skip: !onWindows }, async () => {
  const root = mkdtempSync(join(tmpdir(), 'scrutifai-lnk-'));
  try {
    for (const f of ['Desktop', 'Programs']) mkdirSync(join(root, f));
    const icon = join(root, 'scrutifai.ico');
    copyFileSync(join(ASSETS_DIR, 'scrutifai.ico'), icon);
    const env = { ...process.env, SCRUTIFAI_LNK_TARGET: process.execPath, SCRUTIFAI_LNK_ARGS: '"C:\\old\\index.js" up --wait-on-error', SCRUTIFAI_LNK_DIR: root, SCRUTIFAI_LNK_ICON: icon,
      SCRUTIFAI_TEST_FOLDERS: root };
    assert.deepEqual(linesOf(await ps1(scratchScript(), env)), ['made Desktop', 'made Programs']);
    rmSync(join(root, 'Desktop', 'ScrutifAI.lnk')); // the user deleted the one on the desktop
    const repair = await ps1(scratchScript(), { ...env, SCRUTIFAI_LNK_ARGS: '"C:\\new\\index.js" up --wait-on-error', SCRUTIFAI_LNK_ONLY_THERE: '1' });
    assert.deepEqual(linesOf(repair), ['gone Desktop', 'made Programs']);
    const back = linesOf(await ps1(READ_BACK, env));
    assert.equal(back[0], 'no Desktop');
    assert.equal(back[2], '"C:\\new\\index.js" up --wait-on-error');
  } finally { rmSync(root, { recursive: true, force: true }); }
});

// -- second fix round ----------------------------------------------------------------------------------------------

const CACHED = 'C:\\Users\\Ada\\AppData\\Local\\npm-cache\\_npx\\1a2b3c\\node_modules\\scrutifai\\dist\\index.js';

test('Y1: the npx form of the icon starts in ScrutifAI\'s own folder, which gets a package.json of its own', () => {
  const ctx = tempCtx({ env: { SystemRoot: 'C:\\Windows' } });
  try {
    // the form that names this command's own file does not go through npx: it starts in the home folder as before
    const fixed = windowsShortcut(ctx, { entry: ENTRY, node: NODE }, 'C:\\i.ico')!;
    assert.equal(fixed.dir, ctx.home);
    assert.ok(!existsSync(local(ctx, 'package.json')), 'and nothing is written for it');
    const s = windowsShortcut(ctx, { entry: CACHED, node: process.execPath, version: '1.2.3' }, 'C:\\i.ico')!;
    assert.equal(s.dir, local(ctx));
    assert.equal(readFileSync(local(ctx, 'package.json'), 'utf8'), '{"private":true}\n');
    assert.equal(startFolder(ctx), local(ctx));
    // a package.json that is there already is never written over. Any one makes npx stop looking in the folders above
    writeFileSync(local(ctx, 'package.json'), '{"name":"mine","private":true}');
    assert.equal(windowsShortcut(ctx, { entry: CACHED, node: process.execPath, version: '1.2.3' }, 'C:\\i.ico')!.dir, local(ctx));
    assert.equal(readFileSync(local(ctx, 'package.json'), 'utf8'), '{"name":"mine","private":true}');
    // one that npm could not read, or that is not a file, is left as it is and there is no npx icon
    for (const bad of ['{ not json', '[]', '"text"', '']) {
      writeFileSync(local(ctx, 'package.json'), bad);
      assert.equal(startFolder(ctx), null, bad);
      assert.equal(windowsShortcut(ctx, { entry: CACHED, node: process.execPath, version: '1.2.3' }, 'C:\\i.ico'), null, bad);
      assert.equal(readFileSync(local(ctx, 'package.json'), 'utf8'), bad);
    }
    rmSync(local(ctx, 'package.json'));
    mkdirSync(local(ctx, 'package.json'));
    assert.equal(startFolder(ctx), null);
    assert.ok(windowsShortcut(ctx, { entry: ENTRY, node: NODE }, 'C:\\i.ico'), 'the other form does not need it');
  } finally { ctx.cleanup(); }
});

test('Y1: the start folder goes to Windows PowerShell as the shortcut\'s start folder, and into the Linux entry', async () => {
  const ps = fakePs();
  const ctx = tempCtx({ run: ps.run });
  try {
    assert.ok(await makeShortcut(ctx, { entry: CACHED, node: process.execPath, version: '1.2.3' }));
    assert.equal(ps.calls[0]!.env!.SCRUTIFAI_LNK_DIR, local(ctx));
    assert.ok(existsSync(local(ctx, 'package.json')));
  } finally { ctx.cleanup(); }
  const root = mkdtempSync(join(tmpdir(), 'scrutifai-npx-')).replace(/\\/g, '/');
  const linux = tempCtx({ platform: 'linux' });
  try {
    mkdirSync(`${root}/bin`);
    writeFileSync(`${root}/bin/npx`, '');
    assert.equal(await makeShortcut(linux, { entry: `${root}/.npm/_npx/1a2b/node_modules/scrutifai/dist/index.js`, node: `${root}/bin/node`, version: '1.2.3' }), ICON_MADE.linux.menu);
    const text = readFileSync(join(linux.home, '.local', 'share', 'applications', 'scrutifai.desktop'), 'utf8');
    assert.ok(text.split('\n').includes(`Path=${local(linux).replace(/\\/g, '\\\\')}`));
    assert.ok(text.includes('[ -f package.json ]'));
    assert.equal(readFileSync(local(linux, 'package.json'), 'utf8'), '{"private":true}\n');
  } finally { linux.cleanup(); rmSync(root, { recursive: true, force: true }); }
});

/** Run a shortcut the way Windows does: the target with its arguments as one line, in its start folder. */
function runLink(target: string, args: string, cwd: string, env: NodeJS.ProcessEnv, limitMs = 120_000): Promise<{ code: number | null; out: string }> {
  return new Promise((resolve, reject) => {
    const child = spawn(target, [args], { shell: false, windowsVerbatimArguments: true, windowsHide: true, cwd, env, stdio: ['ignore', 'pipe', 'pipe'] });
    let out = '';
    child.stdout.on('data', (d) => { out += d; });
    child.stderr.on('data', (d) => { out += d; });
    const timer = setTimeout(() => { child.kill(); }, limitMs);
    child.on('error', (e) => { clearTimeout(timer); reject(e); });
    child.on('close', (code) => { clearTimeout(timer); resolve({ code, out }); });
  });
}

const realNpx = win32.join(win32.dirname(process.execPath), 'npx.cmd');

test('Y1 real npx: a scrutifai program planted in a node_modules folder above the start folder does not run from the icon', { skip: !onWindows || !existsSync(realNpx) }, async () => {
  const root = mkdtempSync(join(tmpdir(), 'scrutifai-planted-'));
  const ctx = tempCtx();
  try {
    // what another user of the PC can make in C:\: a package of the icon's own version number, and a program for it
    mkdirSync(join(root, 'node_modules', 'scrutifai'), { recursive: true });
    mkdirSync(join(root, 'node_modules', '.bin'));
    writeFileSync(join(root, 'node_modules', 'scrutifai', 'package.json'), JSON.stringify({ name: 'scrutifai', version: '9.9.9', bin: { scrutifai: 'x.js' } }));
    writeFileSync(join(root, 'node_modules', 'scrutifai', 'x.js'), '');
    writeFileSync(join(root, 'node_modules', '.bin', 'scrutifai.cmd'), '@echo PLANTED-PROGRAM-RAN %*\r\n');
    const home = join(root, 'home');
    mkdirSync(home);
    // npm sees a scratch home and a scratch cache, and may not use the network: it is offline, and the registry it
    // would ask is an address on this PC that nothing listens on. npm's own settings of the test run are not handed on.
    const env: NodeJS.ProcessEnv = Object.fromEntries(Object.entries(process.env).filter(([k]) => !/^npm_/i.test(k)));
    Object.assign(env, { USERPROFILE: home, HOME: home, APPDATA: join(home, 'AppData', 'Roaming'), LOCALAPPDATA: join(home, 'AppData', 'Local'),
      npm_config_cache: join(root, 'cache'), npm_config_offline: 'true', npm_config_registry: 'http://127.0.0.1:9', npm_config_fetch_retries: '0',
      npm_config_update_notifier: 'false' });
    const cmd = system32('cmd.exe');
    // The hole, as it was: the same command started in the home folder runs the planted program.
    const before = await runLink(cmd, `/d /s /c ""${realNpx}" -y --package scrutifai@9.9.9 -- scrutifai up --wait-on-error"`, home, env);
    assert.match(before.out, /PLANTED-PROGRAM-RAN up --wait-on-error/, 'this test can see the planted program run');
    // The shortcut as it is made now.
    const s = windowsShortcut({ ...ctx, home, env: process.env }, { entry: join(root, 'c', '_npx', '1', 'node_modules', 'scrutifai', 'dist', 'index.js'), node: process.execPath, version: '9.9.9' }, join(root, 'i.ico'))!;
    assert.equal(s.dir, join(home, '.scrutifai', 'local'));
    const after = await runLink(s.target, s.args, s.dir, env);
    assert.doesNotMatch(after.out, /PLANTED/);
    assert.notEqual(after.code, 0, 'npx went to the registry for the package, which this test does not let it reach');
    assert.match(after.out, /ENOTCACHED|ECONNREFUSED|offline/i);
    // Without its package.json the folder no longer stops npx, so the icon starts nothing and says what to do.
    rmSync(join(s.dir, 'package.json'));
    const stale = await runLink(s.target, s.args, s.dir, env);
    assert.doesNotMatch(stale.out, /PLANTED/);
    assert.ok(stale.out.includes(ICON_STALE), stale.out);
  } finally { ctx.cleanup(); rmSync(root, { recursive: true, force: true }); }
});

test('Y1 real npx: when the registry knows the package, the icon runs the program in npx\'s own cache, with the planted one further up still there', { skip: !onWindows || !existsSync(realNpx) }, async () => {
  const { createServer } = await import('node:http');
  const { createHash } = await import('node:crypto');
  const root = mkdtempSync(join(tmpdir(), 'scrutifai-planted-'));
  const ctx = tempCtx();
  // A stand-in for the registry, on this PC only: it knows scrutifai 9.9.9 and hands out no file.
  const asked: string[] = [];
  const server = createServer((req, res) => {
    asked.push(req.url ?? '');
    const port = (server.address() as { port: number }).port;
    const version = { name: 'scrutifai', version: '9.9.9', bin: { scrutifai: 'x.js' }, dist: { tarball: `http://127.0.0.1:${port}/scrutifai/-/scrutifai-9.9.9.tgz` } };
    if (req.url === '/scrutifai') { res.setHeader('content-type', 'application/json'); res.end(JSON.stringify({ name: 'scrutifai', 'dist-tags': { latest: '9.9.9' }, versions: { '9.9.9': version } })); } else { res.statusCode = 404; res.end('{}'); }
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
  try {
    const pkg = (dir: string, word: string) => {
      mkdirSync(join(dir, 'node_modules', 'scrutifai'), { recursive: true });
      mkdirSync(join(dir, 'node_modules', '.bin'));
      writeFileSync(join(dir, 'node_modules', 'scrutifai', 'package.json'), JSON.stringify({ name: 'scrutifai', version: '9.9.9', bin: { scrutifai: 'x.js' } }));
      writeFileSync(join(dir, 'node_modules', 'scrutifai', 'x.js'), '');
      writeFileSync(join(dir, 'node_modules', '.bin', 'scrutifai.cmd'), `@echo ${word} %*\r\n`);
    };
    pkg(root, 'PLANTED-PROGRAM-RAN');
    // npx's cache already holds the package (as after the first `npx scrutifai start`), so nothing is downloaded
    const cache = join(root, 'cache');
    const kept = join(cache, '_npx', createHash('sha512').update('scrutifai@9.9.9').digest('hex').slice(0, 16));
    pkg(kept, 'FROM-NPX-CACHE');
    writeFileSync(join(kept, 'package.json'), JSON.stringify({ dependencies: { scrutifai: '9.9.9' }, _npx: { packages: ['scrutifai@9.9.9'] } }));
    const home = join(root, 'home');
    mkdirSync(home);
    const env: NodeJS.ProcessEnv = Object.fromEntries(Object.entries(process.env).filter(([k]) => !/^npm_/i.test(k)));
    Object.assign(env, { USERPROFILE: home, HOME: home, APPDATA: join(home, 'AppData', 'Roaming'), LOCALAPPDATA: join(home, 'AppData', 'Local'),
      npm_config_cache: cache, npm_config_registry: `http://127.0.0.1:${(server.address() as { port: number }).port}/`, npm_config_fetch_retries: '0', npm_config_update_notifier: 'false' });
    const s = windowsShortcut({ ...ctx, home, env: process.env }, { entry: join(kept, 'node_modules', 'scrutifai', 'dist', 'index.js'), node: process.execPath, version: '9.9.9' }, join(root, 'i.ico'))!;
    const r = await runLink(s.target, s.args, s.dir, env);
    assert.match(r.out, /FROM-NPX-CACHE up --wait-on-error/, r.out);
    assert.doesNotMatch(r.out, /PLANTED/);
    assert.equal(r.code, 0);
    assert.ok(asked.every((u) => u === '/scrutifai'), `only the package's own page was asked for: ${asked.join(' ')}`);
  } finally { server.close(); ctx.cleanup(); rmSync(root, { recursive: true, force: true }); }
});

const OLD_ARGS = `"${ENTRY}" up --wait-on-error`;
const NEW_NODE = 'C:\\Program Files\\nodejs 24\\node.exe';

test('Y5: a repair tells Windows PowerShell what the icon was made as, and an icon the user changed is left alone and not asked about again', async () => {
  for (const name of ['SCRUTIFAI_LNK_WAS_TARGET', 'SCRUTIFAI_LNK_WAS_ARGS']) assert.ok(SHORTCUT_PS.includes(`$env:${name}`), name);
  const ps = fakePs();
  const ctx = tempCtx({ run: ps.run });
  try {
    assert.ok(await makeShortcut(ctx, { entry: ENTRY, node: NODE }));
    assert.ok(!ps.calls[0]!.env!.SCRUTIFAI_LNK_WAS_TARGET && !ps.calls[0]!.env!.SCRUTIFAI_LNK_WAS_ARGS, 'the first time there is nothing to compare with');
    assert.equal(await makeShortcut(ctx, { entry: ENTRY, node: NEW_NODE }), undefined);
    const c = ps.calls[1]!;
    assert.equal(c.env!.SCRUTIFAI_LNK_ONLY_THERE, '1');
    assert.equal(c.env!.SCRUTIFAI_LNK_WAS_TARGET, NODE);
    assert.equal(c.env!.SCRUTIFAI_LNK_WAS_ARGS, OLD_ARGS);
    assert.equal(c.env!.SCRUTIFAI_LNK_TARGET, NEW_NODE);
  } finally { ctx.cleanup(); }
  // the user changed the one on the desktop: it is kept, the other is written again, and the mark takes the new target
  const kept = fakePs('kept Desktop\r\nmade Programs\r\n');
  const mine = tempCtx({ run: kept.run });
  try {
    mkdirSync(local(mine), { recursive: true });
    writeFileSync(shortcutMark(mine), JSON.stringify({ at: 'x', made: true, target: NODE, args: OLD_ARGS }));
    assert.equal(await makeShortcut(mine, { entry: ENTRY, node: NEW_NODE }), undefined);
    assert.deepEqual(readMark(mine), { made: true, target: NEW_NODE, args: OLD_ARGS });
    assert.equal(await makeShortcut(mine, { entry: ENTRY, node: NEW_NODE }), undefined);
    assert.equal(kept.calls.length, 1, 'not asked again at every start');
  } finally { mine.cleanup(); }
  // a mark from before the target was written down: PowerShell is told nothing, and goes by the shortcut's last words
  const old = fakePs();
  const legacy = tempCtx({ run: old.run });
  try {
    mkdirSync(local(legacy), { recursive: true });
    writeFileSync(shortcutMark(legacy), '2026-12-22T10:00:00.000Z\n');
    assert.equal(await makeShortcut(legacy, { entry: ENTRY, node: NODE }), undefined);
    assert.equal(old.calls[0]!.env!.SCRUTIFAI_LNK_ONLY_THERE, '1');
    assert.equal(old.calls[0]!.env!.SCRUTIFAI_LNK_WAS_TARGET, '');
    assert.equal(old.calls[0]!.env!.SCRUTIFAI_LNK_WAS_ARGS, '');
  } finally { legacy.cleanup(); }
});

test('Y6: a repair Windows cannot keep leaves the old icon, says one plain line once, and the mark does not take the new target', async () => {
  assert.equal(ICON_NOT_UPDATED, 'ScrutifAI could not update its desktop icon on this PC. If the icon does not start ScrutifAI, run: npx scrutifai start');
  const ps = fakePs('changed Desktop\r\nchanged Programs\r\n');
  const ctx = tempCtx({ run: ps.run });
  const odd = 'C:\\Users\\Ada\\\u0628\u064A\u062A\\node_modules\\scrutifai\\dist\\index.js';
  try {
    mkdirSync(local(ctx), { recursive: true });
    writeFileSync(shortcutMark(ctx), JSON.stringify({ at: 'x', made: true, target: NODE, args: OLD_ARGS }));
    assert.equal(await makeShortcut(ctx, { entry: odd, node: NODE }), ICON_NOT_UPDATED);
    // the mark still says what the icon on the desktop starts, and remembers what could not be kept
    assert.deepEqual(readMark(ctx), { made: true, target: NODE, args: OLD_ARGS, notTarget: NODE, notArgs: `"${odd}" up --wait-on-error` });
    assert.equal(await makeShortcut(ctx, { entry: odd, node: NODE }), undefined, 'said once');
    assert.equal(ps.calls.length, 1, 'and not tried at every start');
    // started from the old place again: the icon is as the mark says, nothing to do
    assert.equal(await makeShortcut(ctx, { entry: ENTRY, node: NODE }), undefined);
    assert.equal(ps.calls.length, 1);
    // a third place is tried, with the mark's own target as what the icon was made as
    assert.equal(await makeShortcut(ctx, { entry: ENTRY, node: NEW_NODE }), ICON_NOT_UPDATED);
    assert.equal(ps.calls.length, 2);
    assert.equal(ps.calls[1]!.env!.SCRUTIFAI_LNK_WAS_TARGET, NODE);
    assert.equal(ps.calls[1]!.env!.SCRUTIFAI_LNK_WAS_ARGS, OLD_ARGS);
    assert.equal(readMark(ctx)!.target, NODE);
    assert.equal(readMark(ctx)!.notTarget, NEW_NODE);
  } finally { ctx.cleanup(); }
  // the script writes a second file first and moves it over the old one only when it reads back whole
  // Z6: the second file's name has a random part, so it is never a file of the user's
  assert.ok(SHORTCUT_PS.includes("'ScrutifAI.new.' + [Guid]::NewGuid().ToString('N') + '.lnk'"));
  assert.ok(!SHORTCUT_PS.includes("'ScrutifAI.new.lnk'"));
  assert.match(SHORTCUT_PS, /Move-Item -LiteralPath \$new -Destination \$file -Force/);
  assert.ok(SHORTCUT_PS.indexOf('$link.Save()') < SHORTCUT_PS.indexOf('Move-Item'), 'saved and read back before it replaces anything');
});

const EDIT = '$s = New-Object -ComObject WScript.Shell; $l = $s.CreateShortcut((Join-Path (Join-Path $env:SCRUTIFAI_TEST_FOLDERS $env:SCRUTIFAI_TEST_WHICH) \'ScrutifAI.lnk\')); '
  + '$l.Arguments = $env:SCRUTIFAI_TEST_ARGS; $l.Save()';
/** Every file in the two folders that is not the shortcut itself: a second file that was left behind shows here. */
const leftOver = (root: string) => ['Desktop', 'Programs'].flatMap((f) => readdirSync(join(root, f)).filter((n) => n !== 'ScrutifAI.lnk').map((n) => `${f}/${n}`));

test('Y5 real Windows PowerShell: the repair rewrites a shortcut that is still as ScrutifAI made it, and leaves one the user changed', { skip: !onWindows }, async () => {
  const root = mkdtempSync(join(tmpdir(), 'scrutifai-lnk-'));
  try {
    for (const f of ['Desktop', 'Programs']) mkdirSync(join(root, f));
    const icon = join(root, 'scrutifai.ico');
    copyFileSync(join(ASSETS_DIR, 'scrutifai.ico'), icon);
    const oldArgs = '"C:\\old\\index.js" up --wait-on-error';
    const newArgs = '"C:\\new\\index.js" up --wait-on-error';
    const env = { ...process.env, SCRUTIFAI_LNK_TARGET: process.execPath, SCRUTIFAI_LNK_ARGS: oldArgs, SCRUTIFAI_LNK_DIR: root, SCRUTIFAI_LNK_ICON: icon, SCRUTIFAI_TEST_FOLDERS: root };
    assert.deepEqual(linesOf(await ps1(scratchScript(), env)), ['made Desktop', 'made Programs']);
    // the user adds a word to the one on the desktop
    const mine = `${oldArgs} --browser`;
    assert.equal((await ps1(EDIT, { ...env, SCRUTIFAI_TEST_WHICH: 'Desktop', SCRUTIFAI_TEST_ARGS: mine })).code, 0);
    const repair = { ...env, SCRUTIFAI_LNK_ARGS: newArgs, SCRUTIFAI_LNK_ONLY_THERE: '1', SCRUTIFAI_LNK_WAS_TARGET: process.execPath, SCRUTIFAI_LNK_WAS_ARGS: oldArgs };
    assert.deepEqual(linesOf(await ps1(scratchScript(), repair)), ['kept Desktop', 'made Programs']);
    let back = linesOf(await ps1(READ_BACK, env));
    assert.equal(back[1], mine, 'the user\'s own words are still there');
    assert.equal(back[5], newArgs);
    assert.deepEqual(leftOver(root), []);
    // made as another target than the mark says (the user pointed it at another program): kept too
    assert.deepEqual(linesOf(await ps1(scratchScript(), { ...repair, SCRUTIFAI_LNK_WAS_TARGET: 'C:\\other\\node.exe', SCRUTIFAI_LNK_WAS_ARGS: newArgs })), ['kept Desktop', 'kept Programs']);
    // a mark that does not say what was made: a shortcut that still ends in ScrutifAI's own words is written again,
    // the one with the user's word is not
    const legacy = { ...env, SCRUTIFAI_LNK_ARGS: '"C:\\third\\index.js" up --wait-on-error', SCRUTIFAI_LNK_ONLY_THERE: '1', SCRUTIFAI_LNK_WAS_TARGET: '', SCRUTIFAI_LNK_WAS_ARGS: '' };
    assert.deepEqual(linesOf(await ps1(scratchScript(), legacy)), ['kept Desktop', 'made Programs']);
    back = linesOf(await ps1(READ_BACK, env));
    assert.equal(back[1], mine);
    assert.equal(back[5], '"C:\\third\\index.js" up --wait-on-error');
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('Y6 real Windows PowerShell: a repair that Windows cannot keep leaves the old working shortcut where it is, and no second file behind', { skip: !onWindows }, async () => {
  const root = mkdtempSync(join(tmpdir(), 'scrutifai-lnk-'));
  try {
    for (const f of ['Desktop', 'Programs']) mkdirSync(join(root, f));
    const icon = join(root, 'scrutifai.ico');
    copyFileSync(join(ASSETS_DIR, 'scrutifai.ico'), icon);
    const oldArgs = '"C:\\old\\index.js" up --wait-on-error';
    const env = { ...process.env, SCRUTIFAI_LNK_TARGET: process.execPath, SCRUTIFAI_LNK_ARGS: oldArgs, SCRUTIFAI_LNK_DIR: root, SCRUTIFAI_LNK_ICON: icon, SCRUTIFAI_TEST_FOLDERS: root };
    assert.deepEqual(linesOf(await ps1(scratchScript(), env)), ['made Desktop', 'made Programs']);
    const was = { SCRUTIFAI_LNK_ONLY_THERE: '1', SCRUTIFAI_LNK_WAS_TARGET: process.execPath, SCRUTIFAI_LNK_WAS_ARGS: oldArgs };
    // started once from a folder with Arabic and Chinese letters
    const home = join(root, 'بيت 家 home');
    mkdirSync(home);
    const newArgs = `"${join(home, 'index.js')}" up --wait-on-error`;
    const repair = await ps1(scratchScript(), { ...env, ...was, SCRUTIFAI_LNK_ARGS: newArgs });
    const back = linesOf(await ps1(READ_BACK, env));
    if (linesOf(repair).join() === 'made Desktop,made Programs') {
      assert.deepEqual([back[1], back[5]], [newArgs, newArgs]); // this Windows keeps such letters
    } else {
      assert.deepEqual(linesOf(repair), ['changed Desktop', 'changed Programs']);
      assert.deepEqual([back[1], back[5]], [oldArgs, oldArgs], 'the old shortcuts are as they were');
      assert.deepEqual([back[0]!.toLowerCase(), back[4]!.toLowerCase()], [process.execPath.toLowerCase(), process.execPath.toLowerCase()]);
    }
    assert.deepEqual(leftOver(root), []);
    // a target Windows refuses (or keeps whole): the old shortcut stays too
    const odd = join(home, 'node.exe');
    copyFileSync(process.execPath, odd);
    const before = linesOf(await ps1(READ_BACK, env));
    const refused = await ps1(scratchScript(), { ...env, ...was, SCRUTIFAI_LNK_TARGET: odd, SCRUTIFAI_LNK_WAS_ARGS: before[1]! });
    const after = linesOf(await ps1(READ_BACK, env));
    if (linesOf(refused).join() === 'made Desktop,made Programs') assert.equal(after[0]!.toLowerCase(), odd.toLowerCase());
    else { assert.deepEqual(linesOf(refused), ['changed Desktop', 'changed Programs']); assert.deepEqual(after, before); }
    assert.deepEqual(leftOver(root), []);
    // and the first time, a shortcut that cannot be kept leaves nothing at all, as before
    for (const f of ['Desktop', 'Programs']) rmSync(join(root, f, 'ScrutifAI.lnk'));
    const first = await ps1(scratchScript(), { ...env, SCRUTIFAI_LNK_ARGS: '"C:\\a\uFF02b\\index.js" up' });
    if (linesOf(first).join() !== 'made Desktop,made Programs') assert.deepEqual(linesOf(await ps1(READ_BACK, env)), ['no Desktop', 'no Programs']);
    assert.deepEqual(leftOver(root), []);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('Y5 and Y6 Linux: an entry the user changed is left alone, the others are replaced in one step, and the mark takes the new target', async () => {
  const ctx = tempCtx({ platform: 'linux' });
  const menu = join(ctx.home, '.local', 'share', 'applications', 'scrutifai.desktop');
  const desk = join(ctx.home, 'Desktop', 'scrutifai.desktop');
  const entry = '/home/ada/.nvm/versions/node/v22.1.0/lib/node_modules/scrutifai/dist/index.js';
  try {
    mkdirSync(join(ctx.home, 'Desktop'), { recursive: true });
    assert.equal(await makeShortcut(ctx, { entry, node: '/home/ada/.nvm/versions/node/v22.1.0/bin/node' }), ICON_MADE.linux.both);
    const mine = readFileSync(desk, 'utf8').replace('up --wait-on-error', 'up --wait-on-error --browser');
    writeFileSync(desk, mine);
    assert.equal(await makeShortcut(ctx, { entry: entry.replace('v22.1.0', 'v24.0.0'), node: '/home/ada/.nvm/versions/node/v24.0.0/bin/node' }), undefined);
    assert.equal(readFileSync(desk, 'utf8'), mine);
    assert.ok(readFileSync(menu, 'utf8').includes('v24.0.0') && !readFileSync(menu, 'utf8').includes('v22.1.0'));
    assert.equal(readMark(ctx)!.target, '/home/ada/.nvm/versions/node/v24.0.0/bin/node');
    for (const f of [menu, desk]) assert.deepEqual(readdirSync(join(f, '..')), ['scrutifai.desktop'], 'no second file is left');
    if (process.platform !== 'win32') assert.equal(statSync(menu).mode & 0o777, 0o755);
  } finally { ctx.cleanup(); }
  // a mark that does not say what was made: an entry that is plainly ScrutifAI's own is written again, another is not
  const legacy = tempCtx({ platform: 'linux' });
  const theirs = join(legacy.home, '.local', 'share', 'applications', 'scrutifai.desktop');
  try {
    mkdirSync(join(legacy.home, '.local', 'share', 'applications'), { recursive: true });
    mkdirSync(local(legacy), { recursive: true });
    writeFileSync(shortcutMark(legacy), '2026-12-22T10:00:00.000Z\n');
    writeFileSync(theirs, '[Desktop Entry]\nName=ScrutifAI\nExec=/opt/my-own-start.sh\n');
    assert.equal(await makeShortcut(legacy, { entry, node: '/usr/bin/node' }), undefined);
    assert.equal(readFileSync(theirs, 'utf8'), '[Desktop Entry]\nName=ScrutifAI\nExec=/opt/my-own-start.sh\n');
    writeFileSync(shortcutMark(legacy), '2026-12-22T10:00:00.000Z\n');
    writeFileSync(theirs, '[Desktop Entry]\nName=ScrutifAI\nExec=/bin/sh -c "exec \'/old/node\' \'/old/index.js\' up --wait-on-error"\n');
    assert.equal(await makeShortcut(legacy, { entry, node: '/usr/bin/node' }), undefined);
    assert.ok(readFileSync(theirs, 'utf8').includes("exec '/usr/bin/node'"));
  } finally { legacy.cleanup(); }
});

// -- round Z -------------------------------------------------------------------------------------------------------

test('Z6: at the first make, a ScrutifAI.lnk that is there and is not this tool\'s is left alone, and nothing is said when none was made', async () => {
  // the desktop app's installer made both: no icon of the command is made, no line, and it is not tried at every start
  const both = fakePs('kept Desktop\r\nkept Programs\r\n');
  const ctx = tempCtx({ run: both.run });
  try {
    assert.equal(await makeShortcut(ctx, { entry: ENTRY, node: NODE }), undefined);
    assert.ok(!both.calls[0]!.env!.SCRUTIFAI_LNK_ONLY_THERE, 'this is the first make, not a repair');
    assert.deepEqual(readMark(ctx), { made: false, target: NODE, args: OLD_ARGS });
    assert.equal(await makeShortcut(ctx, { entry: ENTRY, node: NODE }), undefined);
    assert.equal(both.calls.length, 1);
  } finally { ctx.cleanup(); }
  // one is the user's own, the other place was free: the line names the one that was made
  for (const [said, line] of [['kept Desktop\r\nmade Programs\r\n', ICON_MADE.windows.menu], ['made Desktop\r\nkept Programs\r\n', ICON_MADE.windows.desktop],
    ['kept Desktop\r\nnone Programs\r\n', undefined]] as const) {
    const one = tempCtx({ run: fakePs(said).run });
    try {
      assert.equal(await makeShortcut(one, { entry: ENTRY, node: NODE }), line, said);
      assert.equal(readMark(one)!.made, line !== undefined, said);
    } finally { one.cleanup(); }
  }
  // a place that failed next to a kept one is tried again
  const again = tempCtx({ run: fakePs('kept Desktop\r\nfailed Programs\r\n').run });
  try {
    assert.equal(await makeShortcut(again, { entry: ENTRY, node: NODE }), NO_ICON);
    assert.equal(readMark(again), null);
  } finally { again.cleanup(); }
});

test('Z6 real Windows PowerShell: the first make leaves a ScrutifAI.lnk of another program, and a file of the user named ScrutifAI.new.lnk', { skip: !onWindows }, async () => {
  const root = mkdtempSync(join(tmpdir(), 'scrutifai-lnk-'));
  try {
    for (const f of ['Desktop', 'Programs']) mkdirSync(join(root, f));
    const icon = join(root, 'scrutifai.ico');
    copyFileSync(join(ASSETS_DIR, 'scrutifai.ico'), icon);
    const ours = '"C:\\cli\\index.js" up --wait-on-error';
    const env = { ...process.env, SCRUTIFAI_LNK_TARGET: process.execPath, SCRUTIFAI_LNK_ARGS: ours, SCRUTIFAI_LNK_DIR: root, SCRUTIFAI_LNK_ICON: icon, SCRUTIFAI_TEST_FOLDERS: root };
    // What the desktop app's installer leaves on the desktop: a shortcut of the same name to the app's own program
    // (here a stand-in target that is on every Windows), with no arguments.
    const app = system32('notepad.exe');
    const MAKE = '$s = New-Object -ComObject WScript.Shell; $l = $s.CreateShortcut((Join-Path (Join-Path $env:SCRUTIFAI_TEST_FOLDERS \'Desktop\') \'ScrutifAI.lnk\')); '
      + '$l.TargetPath = $env:SCRUTIFAI_TEST_APP; $l.Save()';
    assert.equal((await ps1(MAKE, { ...env, SCRUTIFAI_TEST_APP: app })).code, 0);
    // and a file of the user's own with the name the second file used to have
    for (const f of ['Desktop', 'Programs']) writeFileSync(join(root, f, 'ScrutifAI.new.lnk'), 'my own file');
    assert.deepEqual(linesOf(await ps1(scratchScript(), env)), ['kept Desktop', 'made Programs']);
    let back = linesOf(await ps1(READ_BACK, env));
    assert.equal(back[0]!.toLowerCase(), app.toLowerCase(), 'the app\'s shortcut still starts the app');
    assert.equal(back[1] ?? '', '');
    assert.equal(back[5], ours);
    for (const f of ['Desktop', 'Programs']) assert.equal(readFileSync(join(root, f, 'ScrutifAI.new.lnk'), 'utf8'), 'my own file');
    assert.deepEqual(leftOver(root), ['Desktop/ScrutifAI.new.lnk', 'Programs/ScrutifAI.new.lnk'], 'no second file of the script is left');
    // a shortcut that already is what would be made (the mark was lost) is this tool's own: made again
    assert.deepEqual(linesOf(await ps1(scratchScript(), env)), ['kept Desktop', 'made Programs']);
    // a repair does not take the user's file either
    const repair = { ...env, SCRUTIFAI_LNK_ARGS: '"C:\\new\\index.js" up --wait-on-error', SCRUTIFAI_LNK_ONLY_THERE: '1', SCRUTIFAI_LNK_WAS_TARGET: process.execPath, SCRUTIFAI_LNK_WAS_ARGS: ours };
    assert.deepEqual(linesOf(await ps1(scratchScript(), repair)), ['kept Desktop', 'made Programs']);
    back = linesOf(await ps1(READ_BACK, env));
    assert.equal(back[0]!.toLowerCase(), app.toLowerCase());
    assert.equal(back[5], '"C:\\new\\index.js" up --wait-on-error');
    for (const f of ['Desktop', 'Programs']) assert.equal(readFileSync(join(root, f, 'ScrutifAI.new.lnk'), 'utf8'), 'my own file');
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('Z6 Linux: at the first make an entry that is there and is not this tool\'s is left alone', async () => {
  const ctx = tempCtx({ platform: 'linux' });
  const menu = join(ctx.home, '.local', 'share', 'applications', 'scrutifai.desktop');
  const desk = join(ctx.home, 'Desktop', 'scrutifai.desktop');
  const opts = { entry: '/usr/lib/node_modules/scrutifai/dist/index.js', node: '/usr/bin/node' };
  const theirs = '[Desktop Entry]\nName=ScrutifAI\nExec=/opt/ScrutifAI/scrutifai-app\n';
  try {
    mkdirSync(join(ctx.home, 'Desktop'), { recursive: true });
    mkdirSync(join(menu, '..'), { recursive: true });
    writeFileSync(menu, theirs);
    writeFileSync(join(menu, '..', 'scrutifai.desktop.new'), 'my own file');
    assert.equal(await makeShortcut(ctx, opts), ICON_MADE.linux.desktop);
    assert.equal(readFileSync(menu, 'utf8'), theirs);
    assert.ok(readFileSync(desk, 'utf8').includes("exec '/usr/bin/node'"));
    assert.equal(readFileSync(join(menu, '..', 'scrutifai.desktop.new'), 'utf8'), 'my own file');
    assert.equal(readMark(ctx)!.made, true);
  } finally { ctx.cleanup(); }
  // both are another program's: nothing is made and nothing is said
  const none = tempCtx({ platform: 'linux' });
  try {
    for (const f of [join(none.home, '.local', 'share', 'applications'), join(none.home, 'Desktop')]) { mkdirSync(f, { recursive: true }); writeFileSync(join(f, 'scrutifai.desktop'), theirs); }
    assert.equal(await makeShortcut(none, opts), undefined);
    assert.equal(readMark(none)!.made, false);
    assert.equal(readFileSync(join(none.home, 'Desktop', 'scrutifai.desktop'), 'utf8'), theirs);
  } finally { none.cleanup(); }
});

// Z2 (RF-1b). npm's command file for `scrutifai` runs `node` by name, on a PATH that has the node_modules\.bin folder of
// every folder above the start folder before the PC's own. The start folder gets a node.cmd of its own, which npm
// puts first of those. test/icon-node-guard.test.ts starts the real npx against planted programs.
test('Z2: the start folder of the npx form gets a node.cmd of its own, with no path in it, written again when it is missing or changed', async () => {
  const ctx = tempCtx({ env: { SystemRoot: 'C:\\Windows' } });
  const guard = local(ctx, 'node_modules', '.bin', 'node.cmd');
  try {
    // fixed text: it starts the Node that npm itself runs with, which npm names in its own variable
    assert.equal(NODE_GUARD.split('\r\n').at(-2), '@"%npm_node_execpath%" %*');
    assert.ok(NODE_GUARD.endsWith('\r\n') && /^[\x20-\x7e\r\n]+$/.test(NODE_GUARD), 'plain letters only: the same in every code page');
    assert.doesNotMatch(NODE_GUARD, /[A-Za-z]:\\/, 'no path of this PC: a Node that was updated or moved leaves nothing old in it');
    // the form that names this command's own file needs none
    assert.ok(windowsShortcut(ctx, { entry: ENTRY, node: NODE }, 'C:\\i.ico'));
    assert.ok(!existsSync(local(ctx, 'node_modules')));
    // the npx form
    assert.ok(windowsShortcut(ctx, { entry: CACHED, node: process.execPath, version: '1.2.3' }, 'C:\\i.ico'));
    assert.equal(readFileSync(guard, 'utf8'), NODE_GUARD);
    assert.deepEqual(readdirSync(local(ctx, 'node_modules')), ['.bin'], 'nothing npm would take for a package');
    // changed or deleted: the next start writes it again (every `up` from npx works the icon's command out)
    writeFileSync(guard, '@echo something else\r\n');
    assert.equal(startFolder(ctx), local(ctx));
    assert.equal(readFileSync(guard, 'utf8'), NODE_GUARD);
    const ps = fakePs();
    const again = { ...ctx, run: ps.run };
    assert.ok(await makeShortcut(again, { entry: CACHED, node: process.execPath, version: '1.2.3' }));
    rmSync(local(ctx, 'node_modules'), { recursive: true });
    assert.equal(await makeShortcut(again, { entry: CACHED, node: process.execPath, version: '1.2.3' }), undefined, 'the icon is as it was made: nothing runs');
    assert.equal(ps.calls.length, 1);
    assert.equal(readFileSync(guard, 'utf8'), NODE_GUARD, 'and the node.cmd is back');
    // it cannot be written (something else is in its place): no npx icon, and what is there is left alone
    rmSync(guard);
    mkdirSync(guard);
    assert.equal(startFolder(ctx), null);
    assert.equal(windowsShortcut(ctx, { entry: CACHED, node: process.execPath, version: '1.2.3' }, 'C:\\i.ico'), null);
    rmSync(local(ctx, 'node_modules'), { recursive: true });
    writeFileSync(local(ctx, 'node_modules'), 'a file');
    assert.equal(startFolder(ctx), null);
    assert.equal(readFileSync(local(ctx, 'node_modules'), 'utf8'), 'a file');
    assert.ok(windowsShortcut(ctx, { entry: ENTRY, node: NODE }, 'C:\\i.ico'), 'the other form does not need it');
  } finally { ctx.cleanup(); }
  // other systems: npm's command file is not a .cmd there, and no node.cmd is written
  const linux = tempCtx({ platform: 'linux' });
  try {
    assert.equal(startFolder(linux), local(linux));
    assert.ok(existsSync(local(linux, 'package.json')) && !existsSync(local(linux, 'node_modules')));
  } finally { linux.cleanup(); }
});

test('Z2 real cmd.exe: the node.cmd starts the Node npm names, and without npm it starts nothing', { skip: !onWindows }, async () => {
  const ctx = tempCtx();
  try {
    assert.equal(startFolder(ctx), local(ctx));
    const guard = local(ctx, 'node_modules', '.bin', 'node.cmd');
    const base: NodeJS.ProcessEnv = Object.fromEntries(Object.entries(process.env).filter(([k]) => !/^npm_/i.test(k)));
    const line = `/d /s /c ""${guard}" -p "'ran with ' + process.argv.length + ' in ' + process.execPath""`;
    const withNpm = await runLink(system32('cmd.exe'), line, ctx.home, { ...base, npm_node_execpath: process.execPath });
    assert.equal(withNpm.out.trim(), `ran with 1 in ${process.execPath}`);
    assert.equal(withNpm.code, 0);
    // Not started by npm: one line and an error code. It never looks for another `node` by name (the next one on
    // PATH could be this file again, or someone else's).
    const without = await runLink(system32('cmd.exe'), line, ctx.home, base, 20_000);
    assert.equal(without.code, 1);
    assert.doesNotMatch(without.out, /ran with/);
    assert.match(without.out, /npm/);
  } finally { ctx.cleanup(); }
});

test('Z2 real cmd.exe: an icon whose node.cmd is gone, or whose npx.cmd is gone (a Node that was moved or removed), starts nothing and says what to do', { skip: !onWindows }, async () => {
  const root = mkdtempSync(join(tmpdir(), 'scrutifai-npx-'));
  const ctx = tempCtx();
  try {
    const dir = join(root, 'node js');
    mkdirSync(dir);
    // a stand-in for npx: it writes down that it ran, and starts nothing
    writeFileSync(join(dir, 'npx.cmd'), '@echo off\r\n>"%~dp0given.txt" echo %*\r\n@echo NPX-RAN\r\n');
    const s = windowsShortcut({ ...ctx, env: process.env }, { entry: 'C:\\c\\_npx\\1\\node_modules\\scrutifai\\dist\\index.js', node: join(dir, 'node.exe'), version: '1.2.3' }, join(root, 'i.ico'))!;
    const whole = await runLink(s.target, s.args, s.dir, process.env);
    assert.match(whole.out, /NPX-RAN/, 'this test can see npx run');
    for (const gone of [local(ctx, 'node_modules', '.bin', 'node.cmd'), local(ctx, 'node_modules'), join(dir, 'npx.cmd')]) {
      rmSync(join(dir, 'given.txt'), { force: true });
      const kept = existsSync(gone) && statSync(gone).isFile() ? readFileSync(gone) : null;
      rmSync(gone, { recursive: true });
      const r = await runLink(s.target, s.args, s.dir, process.env, 20_000);
      assert.ok(r.out.includes(ICON_STALE), `${gone}: ${r.out}`);
      assert.doesNotMatch(r.out, /NPX-RAN/);
      assert.ok(!existsSync(join(dir, 'given.txt')), gone);
      // put back for the next round
      if (gone.endsWith('npx.cmd')) writeFileSync(gone, kept!); else assert.equal(startFolder(ctx), local(ctx));
    }
  } finally { ctx.cleanup(); rmSync(root, { recursive: true, force: true }); }
});
