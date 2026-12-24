// The time limit of a command (src/env.ts `runCommand`), when the command itself has ended before the limit and a
// program it left behind still holds its output open (RF-3). The command's process number is free by then, and
// Windows may have given it to another program: nothing may be ended by that number. In this file the start of
// taskkill.exe is caught and written down, never run, so no test here can end a program that is not its own.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import cp from 'node:child_process';
import { EventEmitter } from 'node:events';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { syncBuiltinESMExports } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';

const caught: { file: string; args: string[] }[] = [];
const realSpawn = cp.spawn;
(cp as { spawn: unknown }).spawn = function spawn(this: unknown, file: string, args: string[], opts: object) {
  if (/taskkill\.exe$/i.test(String(file))) {
    caught.push({ file, args });
    return Object.assign(new EventEmitter(), { unref() { /* nothing was started */ } });
  }
  return (realSpawn as (...a: unknown[]) => unknown).call(this, file, args, opts);
};
syncBuiltinESMExports();
const { runCommand } = await import('../src/env.ts');

const alive = (pid: number) => { try { process.kill(pid, 0); return true; } catch { return false; } };
const endNow = (pid: number) => { try { process.kill(pid, 'SIGKILL'); } catch { /* gone */ } };
async function pidIn(file: string, withinMs: number): Promise<number> {
  for (const end = Date.now() + withinMs; Date.now() < end;) {
    const n = existsSync(file) ? Number(readFileSync(file, 'utf8')) : 0;
    if (n > 0) return n;
    await sleep(50);
  }
  return 0;
}
async function gone(pid: number, withinMs: number): Promise<boolean> {
  for (const end = Date.now() + withinMs; Date.now() < end;) { if (!alive(pid)) return true; await sleep(50); }
  return !alive(pid);
}
// The inner program writes down its number, says a word on the output it was handed, and waits.
const INNER = 'require("node:fs").writeFileSync(process.argv[2], String(process.pid)); process.stdout.write("inner holds the output\\n"); setTimeout(() => {}, 20000);';
// The command starts the inner program apart from itself, with its own output, and then ends (or stays, with "stay").
const OUTER = 'const { spawn } = require("node:child_process"); require("node:fs").writeFileSync(process.argv[3], String(process.pid)); '
  + 'spawn(process.execPath, [process.argv[2], process.argv[4]], { detached: true, stdio: ["ignore", "inherit", "inherit"], windowsHide: true }).unref(); '
  + 'process.stdout.write("outer started inner\\n"); if (process.argv[5] === "stay") setTimeout(() => {}, 20000);';

async function run(dir: string, stay: boolean) {
  writeFileSync(join(dir, 'inner.cjs'), INNER);
  writeFileSync(join(dir, 'outer.cjs'), OUTER);
  caught.length = 0;
  const began = Date.now();
  const running = runCommand(process.execPath, [join(dir, 'outer.cjs'), join(dir, 'inner.cjs'), join(dir, 'outer.pid'), join(dir, 'inner.pid'), ...(stay ? ['stay'] : [])],
    process.env, { timeoutMs: 2500 });
  const outer = await pidIn(join(dir, 'outer.pid'), 15_000);
  const inner = await pidIn(join(dir, 'inner.pid'), 15_000);
  return { began, running, outer, inner };
}

test('Z5 Windows: a command that ended before its limit is not ended by its number at the limit. The answer still comes at the limit, and the program it left behind is not ended', { skip: process.platform !== 'win32' }, async () => {
  const dir = mkdtempSync(join(tmpdir(), 'scrutifai-limit-'));
  let ids = { outer: 0, inner: 0 };
  try {
    const r = await run(dir, false);
    ids = r;
    assert.ok(r.outer > 0 && r.inner > 0);
    assert.ok(await gone(r.outer, 2000), 'the command itself ends well before the limit');
    const answer = await r.running;
    const took = Date.now() - r.began;
    assert.equal(answer.timedOut, true);
    assert.equal(answer.code, -1);
    assert.ok(took >= 2400 && took < 4500, `at the limit, with no extra wait for a command that is gone: ${took} ms`);
    assert.match(answer.stdout, /outer started inner/);
    assert.deepEqual(caught, [], 'no program is ended by a number the command no longer has');
    assert.ok(alive(r.inner), 'the program that was left behind is still running: it is not ended');
  } finally {
    endNow(ids.inner); endNow(ids.outer);
    await sleep(300);
    rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
  }
});

test('Z5 Windows: a command that is still running at its limit is ended with its tree, by its own number', { skip: process.platform !== 'win32' }, async () => {
  const dir = mkdtempSync(join(tmpdir(), 'scrutifai-limit-'));
  let ids = { outer: 0, inner: 0 };
  try {
    const r = await run(dir, true);
    ids = r;
    const answer = await r.running;
    assert.equal(answer.timedOut, true);
    assert.equal(caught.length, 1);
    assert.match(caught[0]!.file, /\\System32\\taskkill\.exe$/i);
    assert.deepEqual(caught[0]!.args, ['/pid', String(r.outer), '/T', '/F']);
  } finally {
    endNow(ids.inner); endNow(ids.outer);
    await sleep(300);
    rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
  }
});
