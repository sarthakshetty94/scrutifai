// Round Z, RF-1a. Started through npx on Windows, npm puts the node_modules\.bin folder of every folder from the
// start folder up to the drive root on PATH, before the PC's own PATH. Any signed-in user can make C:\node_modules.
// So the command drops those folders from PATH before it looks anything up, and its child programs get the cleaned
// PATH (src/env.ts `cleanPath`, `defaultCtx`). The first test starts the real npx.cmd in a scratch world
// (test/npx-world.ts): no real program is looked up to be run, only to be found.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';
import { join } from 'node:path';
import { windowsShortcut } from '../src/shortcut.ts';
import { tempCtx } from './helpers.ts';
import { canRunNpx, npxWorld, runLink } from './npx-world.ts';

// The package's program for this test: the real src/env.ts of this checkout, asked what it finds.
const PROGRAM = `
import { pathToFileURL } from 'node:url';
const { defaultCtx } = await import(pathToFileURL(process.env.SCRUTIFAI_TEST_ENV_TS).href);
const before = process.env.PATH ?? process.env.Path ?? '';
const ctx = defaultCtx();
const child = await ctx.run(process.execPath, ['-e', 'console.log(process.env.PATH ?? process.env.Path)']);
console.log('RESULT ' + JSON.stringify({ home: ctx.home, before, docker: ctx.which('docker'), tool: ctx.which('scrutifai-planted-tool'), npm: ctx.which('npm'),
  path: process.env.PATH ?? process.env.Path ?? '', ctxPath: ctx.env.PATH ?? ctx.env.Path ?? '', childPath: child.stdout.trim() }));
`;

test('Z1 real npx: programs planted in a node_modules\\.bin folder above the start folder are not found by the command, and are not on the PATH of its child programs', { skip: !canRunNpx }, async () => {
  const w = await npxWorld(PROGRAM);
  const ctx = tempCtx();
  try {
    const docker = w.plant('docker.cmd', '@echo PLANTED-DOCKER-RAN %*\r\n');
    w.plant('scrutifai-planted-tool.cmd', '@echo PLANTED-TOOL-RAN %*\r\n');
    w.plant('npm.cmd', '@echo PLANTED-NPM-RAN %*\r\n');
    const s = windowsShortcut({ ...ctx, home: w.home, env: process.env }, { entry: join(w.pkg, 'dist', 'index.js'), node: process.execPath, version: '9.9.9' }, join(w.root, 'i.ico'))!;
    const r = await runLink(s.target, s.args, s.dir, { ...w.env, SCRUTIFAI_TEST_ENV_TS: fileURLToPath(new URL('../src/env.ts', import.meta.url)) });
    assert.doesNotMatch(r.out, /PLANTED/);
    const line = r.out.split(/\r?\n/).find((l) => l.startsWith('RESULT '));
    assert.ok(line, r.out);
    const got = JSON.parse(line.slice(7)) as { home: string; before: string; docker: string | null; tool: string | null; npm: string | null; path: string; ctxPath: string; childPath: string };
    const low = (p: string) => p.toLowerCase();
    const planted = low(join(w.root, 'node_modules', '.bin'));
    assert.equal(low(got.home), low(w.home));
    // npm did put the planted folder on PATH, before the PC's own folders: this test can see the hole
    const was = got.before.split(';').map(low);
    assert.ok(was.includes(planted), got.before);
    assert.ok(was.indexOf(planted) < was.findIndex((d) => /\\system32\\?$/.test(d)), got.before);
    // what the command finds
    assert.equal(got.tool, null, 'a program that is only in the planted folder is not found');
    assert.ok(got.docker === null || !low(got.docker).startsWith(low(w.root)), `docker: ${got.docker}`);
    assert.notEqual(low(got.docker ?? ''), low(docker));
    assert.ok(got.npm !== null && !low(got.npm).startsWith(low(w.root)), `npm is still found, and it is the PC's own: ${got.npm}`);
    // what is left on PATH, for the command itself and for a child program
    for (const [name, value] of [['the command', got.path], ['its Ctx', got.ctxPath], ['a child program', got.childPath]] as const) {
      const dirs = value.split(';').map(low);
      const outside = dirs.filter((d) => /\\node_modules\\\.bin\\?$/.test(d) && !d.startsWith(`${low(w.home)}\\`));
      assert.deepEqual(outside, [], `${name}: no node_modules\\.bin folder outside the home folder`);
      assert.ok(dirs.some((d) => d.startsWith(low(join(w.home, 'AppData', 'Local', 'npm-cache', '_npx'))) && d.endsWith('\\node_modules\\.bin')), `${name}: npx's own cache folder, inside the home folder, stays`);
      assert.ok(!dirs.includes(low(join(w.home, '.scrutifai', 'local', 'node_modules', '.bin'))), `${name}: ScrutifAI's own guard folder has done its work and is taken out`);
      assert.ok(dirs.some((d) => /\\system32\\?$/.test(d)), `${name}: the PC's own folders stay`);
    }
  } finally { ctx.cleanup(); w.close(); }
});

test('Z1 cleanPath: which folders are dropped and which are kept', async () => {
  const { cleanPath } = await import('../src/env.ts');
  const home = 'C:\\Users\\Ada';
  const keep = [
    'C:\\Users\\Ada\\AppData\\Local\\npm-cache\\_npx\\1a2b3c\\node_modules\\.bin', // npx's own cache
    'C:\\Users\\Ada\\work\\site\\node_modules\\.bin', // a project of the user's own
    'C:\\Users\\Ada\\AppData\\Roaming\\npm', // programs npm installed for the user
    'C:\\Program Files\\nodejs', 'C:\\WINDOWS\\system32', 'C:\\Program Files\\Docker\\Docker\\resources\\bin',
    'C:\\Program Files\\nodejs\\node_modules\\npm\\node_modules\\@npmcli\\run-script\\lib\\node-gyp-bin',
    'D:\\tools\\node_modules\\bin', 'D:\\tools\\.bin',
  ];
  const drop = [
    'C:\\node_modules\\.bin', 'C:\\Users\\node_modules\\.bin', 'c:\\NODE_MODULES\\.BIN', 'C:\\node_modules\\.bin\\', 'C:/node_modules/.bin', '"C:\\node_modules\\.bin"',
    'D:\\work\\site\\node_modules\\.bin', // a project outside the home folder: nothing the command looks for is there
    'C:\\Users\\Adam\\node_modules\\.bin', // another user's folder that only starts like this one
    'C:\\Users\\Ada\\..\\node_modules\\.bin', 'C:\\Users\\Ada\\..\\..\\node_modules\\.bin', // not inside it after all
    'node_modules\\.bin', '.\\node_modules\\.bin', // the folder the command was started in
    'C:\\Users\\Ada\\.scrutifai\\local\\node_modules\\.bin', // ScrutifAI's own guard folder (shortcut.ts)
  ];
  const mixed = [...drop.slice(0, 3), keep[0]!, ...drop.slice(3, 8), ...keep.slice(1, 5), ...drop.slice(8), ...keep.slice(5)];
  assert.deepEqual(cleanPath(mixed.join(';'), home, 'win32').split(';'), keep, 'the order of what stays is kept');
  for (const d of drop) assert.equal(cleanPath(d, home, 'win32'), '', d);
  // the home folder written another way is the same folder
  assert.equal(cleanPath(keep[0]!, 'c:\\users\\ada\\', 'win32'), keep[0]);
  // no home folder known: none of them can be the user's own
  assert.equal(cleanPath(`${keep[0]};C:\\WINDOWS`, '', 'win32'), 'C:\\WINDOWS');
  // other systems: unchanged
  assert.equal(cleanPath('/node_modules/.bin:/usr/bin', '/home/ada', 'linux'), '/node_modules/.bin:/usr/bin');
  assert.equal(cleanPath('', home, 'win32'), '');
});
