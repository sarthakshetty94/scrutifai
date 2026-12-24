// Round Z, RF-1b. The icon's npx form: npm's command file for `scrutifai` runs `node` by name, on a PATH where the
// node_modules\.bin folder of every folder above the start folder comes before the PC's own folders. Any signed-in
// user of a Windows PC can make C:\node_modules. So the icon's start folder (~/.scrutifai/local) has a node.cmd of
// its own: npm puts that folder's node_modules\.bin before the ones above it (src/shortcut.ts `startFolder`).
// These tests start the real npx.cmd of this PC's Node in a scratch world (test/npx-world.ts), with a command file
// exactly as npm 11 writes it, and a `node` planted where another user could put one.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { copyFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { system32 } from '../src/env.ts';
import { NODE_GUARD, windowsShortcut } from '../src/shortcut.ts';
import { tempCtx } from './helpers.ts';
import { canRunNpx, npxWorld, realNpx, runLink, type NpxWorld } from './npx-world.ts';

// The package's own program: it says that it ran, with which words, and in which Node.
const PROGRAM = "console.log('REAL-PROGRAM-RAN ' + process.argv.slice(2).join(' ') + ' IN ' + process.execPath);\n";
const low = (s: string) => s.toLowerCase();

function icon(w: NpxWorld) {
  const ctx = tempCtx();
  try {
    return windowsShortcut({ ...ctx, home: w.home, env: process.env }, { entry: join(w.pkg, 'dist', 'index.js'), node: process.execPath, version: '9.9.9' }, join(w.root, 'i.ico'))!;
  } finally { ctx.cleanup(); }
}

test('Z2 real npx: this test can see the hole. Without the start folder\'s node.cmd, a node.cmd planted above runs in place of Node', { skip: !canRunNpx }, async () => {
  const w = await npxWorld(PROGRAM);
  try {
    w.plant('node.cmd', '@echo PLANTED-NODE-RAN %*\r\n');
    const start = join(w.home, '.scrutifai', 'local');
    mkdirSync(start, { recursive: true });
    // the icon's command as it was before this fix, in a start folder with its package.json only
    writeFileSync(join(start, 'package.json'), '{"private":true}\n');
    const r = await runLink(system32('cmd.exe'), `/d /s /c ""${realNpx}" -y --package scrutifai@9.9.9 -- scrutifai up --wait-on-error"`, start, w.env);
    assert.match(r.out, /PLANTED-NODE-RAN .*x\.mjs" up --wait-on-error/, r.out);
    assert.doesNotMatch(r.out, /REAL-PROGRAM-RAN/);
  } finally { w.close(); }
});

test('Z2 real npx: with a node.cmd planted in a node_modules\\.bin folder above the start folder, the icon runs the package\'s program in the real Node', { skip: !canRunNpx }, async () => {
  const w = await npxWorld(PROGRAM);
  try {
    w.plant('node.cmd', '@echo PLANTED-NODE-RAN %*\r\n');
    const s = icon(w);
    assert.equal(low(s.dir), low(join(w.home, '.scrutifai', 'local')));
    const r = await runLink(s.target, s.args, s.dir, w.env);
    assert.doesNotMatch(r.out, /PLANTED/);
    assert.equal(readFileSync(join(s.dir, 'node_modules', '.bin', 'node.cmd'), 'utf8'), NODE_GUARD);
    assert.equal(low(r.out.trim()), low(`REAL-PROGRAM-RAN up --wait-on-error IN ${process.execPath}`));
    assert.equal(r.code, 0);
    assert.ok(w.asked.every((u) => u === '/scrutifai'), `only the package's own page was asked for: ${w.asked.join(' ')}`);
  } finally { w.close(); }
});

test('Z2 real npx: a planted node.exe does not run either (a folder that comes first on PATH wins, whatever the file\'s ending)', { skip: !canRunNpx }, async () => {
  const w = await npxWorld(PROGRAM);
  try {
    // a harmless program of Windows under the name node.exe: run with words it does not know, it prints an error
    const planted = join(w.root, 'node_modules', '.bin');
    mkdirSync(planted, { recursive: true });
    copyFileSync(system32('hostname.exe'), join(planted, 'node.exe'));
    assert.ok(existsSync(join(planted, 'node.exe')));
    const s = icon(w);
    const r = await runLink(s.target, s.args, s.dir, w.env);
    assert.equal(low(r.out.trim()), low(`REAL-PROGRAM-RAN up --wait-on-error IN ${process.execPath}`));
  } finally { w.close(); }
});
