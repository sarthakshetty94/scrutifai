// The time limit of a command ScrutifAI runs (src/env.ts `runCommand`, `timeoutMs`). The answer comes at the limit,
// also when a program the command started keeps the command's output open, and that program is ended too. Every
// program here is this Node with a small script in a scratch folder. Each test ends what it started.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { runCommand } from '../src/env.ts';

const alive = (pid: number) => { try { process.kill(pid, 0); return true; } catch { return false; } };
const endNow = (pid: number) => { try { process.kill(pid, 'SIGKILL'); } catch { /* gone */ } };
async function gone(pid: number, withinMs: number): Promise<boolean> {
  for (const end = Date.now() + withinMs; Date.now() < end;) { if (!alive(pid)) return true; await sleep(100); }
  return !alive(pid);
}
async function pidIn(file: string, withinMs: number): Promise<number> {
  for (const end = Date.now() + withinMs; Date.now() < end;) {
    const n = existsSync(file) ? Number(readFileSync(file, 'utf8')) : 0;
    if (n > 0) return n;
    await sleep(50);
  }
  return 0;
}
// A program that says a word, writes down its process id and then waits far longer than any limit here.
const WAITS = 'process.stdout.write("started\\n"); require("node:fs").writeFileSync(process.argv[2], String(process.pid)); setTimeout(() => {}, 60000);';

test('Y3 Windows: a command that runs past its limit answers at the limit, and the program it started, which holds its output open, is ended', { skip: process.platform !== 'win32' }, async () => {
  const dir = mkdtempSync(join(tmpdir(), 'scrutifai-limit-'));
  let inner = 0;
  try {
    writeFileSync(join(dir, 'waits.cjs'), WAITS);
    // Not an npm shim, so it runs through cmd.exe: cmd.exe is the command, Node is a program it started.
    writeFileSync(join(dir, 'tool.cmd'), `@"${process.execPath}" "%~dp0waits.cjs" "%~dp0pid.txt"\r\n`);
    const began = Date.now();
    const running = runCommand(join(dir, 'tool.cmd'), [], process.env, { timeoutMs: 2000 });
    inner = await pidIn(join(dir, 'pid.txt'), 15_000);
    const r = await running;
    const took = Date.now() - began;
    assert.ok(inner > 0, 'the inner program did start');
    assert.equal(r.timedOut, true);
    assert.equal(r.code, -1);
    assert.ok(took < 8000, `answered at the limit, not when the inner program ended by itself: ${took} ms`);
    assert.match(r.stdout, /started/, 'what it said before the limit is kept');
    assert.ok(await gone(inner, 10_000), 'the inner program is ended with the command');
  } finally {
    if (inner) endNow(inner);
    await sleep(200);
    rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
  }
});

test('Y3: a Node command that started a program apart from itself answers at the limit too', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'scrutifai-limit-'));
  let inner = 0;
  try {
    writeFileSync(join(dir, 'waits.cjs'), WAITS);
    // The command starts the waiting program apart from itself (so it does not end with it), with its own output.
    writeFileSync(join(dir, 'outer.cjs'), 'const { spawn } = require("node:child_process"); '
      + 'spawn(process.execPath, [process.argv[2], process.argv[3]], { detached: true, stdio: ["ignore", "inherit", "inherit"], windowsHide: true }); setTimeout(() => {}, 60000);');
    const began = Date.now();
    const running = runCommand(process.execPath, [join(dir, 'outer.cjs'), join(dir, 'waits.cjs'), join(dir, 'pid.txt')], process.env, { timeoutMs: 2000 });
    inner = await pidIn(join(dir, 'pid.txt'), 15_000);
    const r = await running;
    const took = Date.now() - began;
    assert.ok(inner > 0);
    assert.equal(r.timedOut, true);
    assert.ok(took < 8000, `${took} ms`);
    // On Windows the whole tree is ended. Elsewhere only a command started as a group takes its programs with it.
    if (process.platform === 'win32') assert.ok(await gone(inner, 10_000));
  } finally {
    if (inner) endNow(inner);
    await sleep(200);
    rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
  }
});

test('Y3 Linux and Mac: a command started as a group is ended with the programs it started', { skip: process.platform === 'win32' }, async () => {
  const dir = mkdtempSync(join(tmpdir(), 'scrutifai-limit-'));
  let inner = 0;
  try {
    writeFileSync(join(dir, 'waits.cjs'), WAITS);
    writeFileSync(join(dir, 'outer.cjs'), 'const { spawn } = require("node:child_process"); '
      + 'spawn(process.execPath, [process.argv[2], process.argv[3]], { stdio: ["ignore", "inherit", "inherit"] }); setTimeout(() => {}, 60000);');
    const began = Date.now();
    const running = runCommand(process.execPath, [join(dir, 'outer.cjs'), join(dir, 'waits.cjs'), join(dir, 'pid.txt')], process.env, { timeoutMs: 2000, detached: true });
    inner = await pidIn(join(dir, 'pid.txt'), 15_000);
    const r = await running;
    assert.equal(r.timedOut, true);
    assert.ok(Date.now() - began < 8000);
    assert.ok(inner > 0 && await gone(inner, 10_000));
  } finally {
    if (inner) endNow(inner);
    rmSync(dir, { recursive: true, force: true });
  }
});

test('Y3: a command that ends before its limit is as before, and its timer does not keep anything waiting', async () => {
  const r = await runCommand(process.execPath, ['-e', 'console.log("done")'], process.env, { timeoutMs: 30_000 });
  assert.deepEqual({ code: r.code, out: r.stdout.trim(), timedOut: r.timedOut }, { code: 0, out: 'done', timedOut: undefined });
});
