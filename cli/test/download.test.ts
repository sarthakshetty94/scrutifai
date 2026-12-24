// Downloading ScrutifAI's parts when they are not on the PC (src/download.ts), with a stand-in Docker.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import type { RunOptions, RunResult } from '../src/env.ts';
import { downloadParts, SAY, stillLine, TIMING, WHAT } from '../src/download.ts';
import type { Release } from '../src/release.ts';
import { tempCtx } from './helpers.ts';

const ok = (stdout = ''): RunResult => ({ code: 0, stdout, stderr: '' });
const fail = (stderr: string): RunResult => ({ code: 1, stdout: '', stderr });
const D = (c: string) => `sha256:${c.repeat(64)}`;
const rel: Release = { registry: 'ghcr.io/scrutifai', version: '1.2.0', digests: {}, sizes: {} };

function pc(run: (args: string[], o?: RunOptions) => RunResult | Promise<RunResult>) {
  const calls: string[][] = [];
  const ctx = tempCtx({ onPath: ['docker'], run: (file, args, o) => { assert.match(file, /docker/); calls.push(args); return run(args, o as RunOptions); } });
  const said: string[] = [];
  return { ctx, calls, said, docker: ctx.which('docker')!, say: (l: string) => { said.push(l); } };
}

test('the exact words', () => {
  assert.deepEqual(WHAT, { server: 'the app itself', egress: 'the internet gate for your computers', base: 'the starting set of programs for your computers' });
  assert.equal(SAY.downloading(1, 3, 'server', 0), 'Downloading ScrutifAI, part 1 of 3: the app itself. This is done once.');
  assert.equal(SAY.downloading(3, 3, 'base', 1100), 'Downloading ScrutifAI, part 3 of 3: the starting set of programs for your computers, about 1.1 GB. This is done once.');
  assert.equal(SAY.downloading(2, 2, 'egress', 180), 'Downloading ScrutifAI, part 2 of 2: the internet gate for your computers, about 180 MB. This is done once.');
  assert.equal(stillLine('Getting Beta, 1 of 2', 10), 'Getting Beta, 1 of 2. Still working: 10 minutes on this step.');
  assert.equal(stillLine('Finishing up.', 1), 'Finishing up. Still working: 1 minute on this step.');
  for (const s of [SAY.noInternet, SAY.notPublished('1.2.0'), SAY.diskFull, SAY.failed, SAY.again, ...Object.values(WHAT)]) {
    assert.ok(!/\b(image|registry|pull|container|tag)s?\b/i.test(s), s);
  }
});

test('each part is fetched with one fixed Docker call, in order, with its line first', async () => {
  const p = pc(() => ok());
  try {
    const r = await downloadParts(p.ctx, p.docker, { ...rel, sizes: { base: 1100 } }, ['server', 'egress', 'base'], { say: p.say });
    assert.deepEqual(r, { ok: true });
    assert.deepEqual(p.calls, [
      ['pull', 'ghcr.io/scrutifai/scrutifai-server:1.2.0'],
      ['pull', 'ghcr.io/scrutifai/scrutifai-egress:1.2.0'],
      ['pull', 'ghcr.io/scrutifai/scrutifai-desktop-base:1.2.0'],
    ]);
    assert.deepEqual(p.said, [SAY.downloading(1, 3, 'server', 0), SAY.downloading(2, 3, 'egress', 0), SAY.downloading(3, 3, 'base', 1100)]);
  } finally { p.ctx.cleanup(); }
});

test('a part with a digest is fetched by the digest and then given its name', async () => {
  const p = pc(() => ok());
  try {
    const r = await downloadParts(p.ctx, p.docker, { ...rel, digests: { egress: D('b') } }, ['egress'], { say: p.say });
    assert.deepEqual(r, { ok: true });
    assert.deepEqual(p.calls, [
      ['pull', `ghcr.io/scrutifai/scrutifai-egress@${D('b')}`],
      ['tag', `ghcr.io/scrutifai/scrutifai-egress@${D('b')}`, 'ghcr.io/scrutifai/scrutifai-egress:1.2.0'],
    ]);
  } finally { p.ctx.cleanup(); }
});

test('nothing is fetched without a registry, for a part that is not one of the three, or for no part', async () => {
  const p = pc(() => ok());
  try {
    await assert.rejects(downloadParts(p.ctx, p.docker, { ...rel, registry: '' }, ['server'], { say: p.say }));
    await assert.rejects(downloadParts(p.ctx, p.docker, rel, ['postgres' as never], { say: p.say }));
    await assert.rejects(downloadParts(p.ctx, p.docker, { ...rel, registry: '--help' }, ['server'], { say: p.say }));
    assert.deepEqual(await downloadParts(p.ctx, p.docker, rel, [], { say: p.say }), { ok: true });
    assert.deepEqual(p.calls, []);
    assert.deepEqual(p.said, []);
  } finally { p.ctx.cleanup(); }
});

const CASES: [string, string, string[]][] = [
  ['no internet', 'Error response from daemon: Get "https://ghcr.io/v2/": dial tcp: lookup ghcr.io: no such host', [SAY.noInternet]],
  ['the site does not answer', 'Error response from daemon: Get "https://ghcr.io/v2/": net/http: request canceled while waiting for connection (Client.Timeout exceeded while awaiting headers)', [SAY.noInternet]],
  ['connection refused', 'Error response from daemon: Get "https://localhost:5000/v2/": dial tcp 127.0.0.1:5000: connect: connection refused', [SAY.noInternet]],
  ['not published', 'Error response from daemon: manifest unknown', [SAY.notPublished('1.2.0')]],
  ['not published (no such name)', 'Error response from daemon: pull access denied for x/scrutifai-server, repository does not exist or may require \'docker login\': denied: requested access to the resource is denied', [SAY.notPublished('1.2.0')]],
  ['not published (not found)', 'Error response from daemon: failed to resolve reference "ghcr.io/scrutifai/scrutifai-server:1.2.0": ghcr.io/scrutifai/scrutifai-server:1.2.0: not found', [SAY.notPublished('1.2.0')]],
  ['disk full', 'failed to register layer: write /usr/lib/x: no space left on device', [SAY.diskFull]],
  ['something else', 'line 1\nline 2\nline 3\nline 4\nline 5\nline 6\nline 7\nError response from daemon: toomanyrequests', [SAY.failed, 'line 3\nline 4\nline 5\nline 6\nline 7\nError response from daemon: toomanyrequests']],
];
for (const [name, stderr, lines] of CASES) {
  test(`a download that fails says why in plain words: ${name}`, async () => {
    const p = pc((args) => (args[1]!.includes('egress') ? fail(stderr) : ok()));
    try {
      const r = await downloadParts(p.ctx, p.docker, rel, ['server', 'egress', 'base'], { say: p.say });
      assert.deepEqual(r, { ok: false, lines, hint: SAY.again });
      // the parts after it are not tried, and the failure is the caller's to say
      assert.deepEqual(p.calls.map((c) => c[1]), ['ghcr.io/scrutifai/scrutifai-server:1.2.0', 'ghcr.io/scrutifai/scrutifai-egress:1.2.0']);
      assert.deepEqual(p.said, [SAY.downloading(1, 3, 'server', 0), SAY.downloading(2, 3, 'egress', 0)]);
    } finally { p.ctx.cleanup(); }
  });
}

test('a part that came but could not be given its name is a failure too', async () => {
  const p = pc((args) => (args[0] === 'tag' ? fail('Error response from daemon: no such image') : ok()));
  try {
    const r = await downloadParts(p.ctx, p.docker, { ...rel, digests: { server: D('a') } }, ['server'], { say: p.say });
    assert.deepEqual(r, { ok: false, lines: [SAY.failed, 'Error response from daemon: no such image'], hint: SAY.again });
  } finally { p.ctx.cleanup(); }
});

test('Ctrl+C stops the download, and nothing more is said or fetched', async () => {
  const ac = new AbortController();
  const p = pc((_args, o) => { assert.equal(o?.signal, ac.signal, 'the Docker call ends with the signal'); ac.abort(); return fail('context canceled'); });
  try {
    const r = await downloadParts(p.ctx, p.docker, rel, ['server', 'egress'], { say: p.say, signal: ac.signal });
    assert.deepEqual(r, { ok: false, stopped: true, lines: [] });
    assert.equal(p.calls.length, 1);
    assert.deepEqual(p.said, [SAY.downloading(1, 2, 'server', 0)]);
    // already stopped before it began: no call at all
    p.calls.length = 0;
    assert.deepEqual(await downloadParts(p.ctx, p.docker, rel, ['server'], { say: p.say, signal: ac.signal }), { ok: false, stopped: true, lines: [] });
    assert.deepEqual(p.calls, []);
  } finally { p.ctx.cleanup(); }
});

test('a long download says every few minutes that it still works, when asked to, and stops saying so at its end', async () => {
  const before = TIMING.stillMs;
  TIMING.stillMs = 25;
  // the download lasts until the line was said twice more (not a fixed time: a busy PC runs timers late)
  let long = true;
  const p: ReturnType<typeof pc> = pc(async () => { for (const end = Date.now() + 10_000; long && p.said.length < 3 && Date.now() < end;) await new Promise((r) => setTimeout(r, 10)); return ok(); });
  try {
    await downloadParts(p.ctx, p.docker, rel, ['base'], { say: p.say, still: true });
    const first = SAY.downloading(1, 1, 'base', 0);
    assert.equal(p.said[0], first);
    assert.ok(p.said.length >= 3 && p.said.slice(1).every((l) => l === stillLine(first, 0)), p.said.join(' | '));
    const n = p.said.length;
    await new Promise((r) => setTimeout(r, 80));
    assert.equal(p.said.length, n);
    // not asked: one line only (the app's page has its own such line)
    p.said.length = 0;
    long = false;
    await downloadParts(p.ctx, p.docker, rel, ['base'], { say: p.say });
    assert.deepEqual(p.said, [first]);
  } finally { TIMING.stillMs = before; p.ctx.cleanup(); }
});
