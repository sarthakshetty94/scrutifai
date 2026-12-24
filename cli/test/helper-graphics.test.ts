// The helper kinds `graphics_status` and `graphics_set` (src/helper_graphics.ts, src/local.ts): the switch for graphics
// card computers on the app's Programs page. Docker is a stand-in and the install is a temp folder: nothing here
// touches this PC's Docker or the real ~/.scrutifai.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { HelperCall } from '../src/agents/types.ts';
import type { RunResult } from '../src/env.ts';
import { checkArgs, rememberCheck, SET_SAY } from '../src/graphics.ts';
import { checkPayload } from '../src/agents/validate.ts';
import { GRAPHICS_SET, GRAPHICS_STATUS, graphicsSet, graphicsStatusKind, registerGraphicsKinds } from '../src/helper_graphics.ts';
import { localDir, parseEnv } from '../src/local.ts';
import { tempCtx, type TestCtx } from './helpers.ts';

const ok = (stdout = ''): RunResult => ({ code: 0, stdout, stderr: '' });
const fail = (stderr = 'failed'): RunResult => ({ code: 1, stdout: '', stderr });
const SERVER = 'scrutifai-server:open-dev';
const SECRET = 'a'.repeat(64);

interface World {
  /** false: Docker is not running. */
  running?: boolean;
  /** The kernel `docker info` names: a WSL 2 one unless a test says otherwise. */
  kernel?: string;
  /** What the check container does: it finds the device unless a test says otherwise. */
  check?: RunResult;
  /** `<id> <name>` lines of this install's computers. null: Docker does not list them. */
  runs?: string[] | null;
  /** What `docker compose up` does, and the settings file as it stood at that moment. */
  composeUp?: RunResult; atRestart?: string[];
}

/** A temp PC with an install as `up` leaves it (`lines` are added to its settings file) and a stand-in Docker. */
function pc(lines: string[] = [], w: World = {}): { ctx: TestCtx; w: World; env: () => Record<string, string>; calls: () => string[]; call: HelperCall } {
  const ctx = tempCtx({ onPath: ['docker'], env: { SCRUTIFAI_REGISTRY: 'none' }, run: (_file, args): RunResult => {
    const a = args.join(' ');
    if (args[0] === 'info') {
      if (w.running === false) return fail('Cannot connect to the Docker daemon');
      return ok(a.includes('KernelVersion') ? `${w.kernel ?? '6.6.87.2-microsoft-standard-WSL2'}\n` : '29.5.3\n');
    }
    if (args[0] === 'run') return w.check ?? ok();
    if (args[0] === 'ps') return w.runs === null ? fail('request returned 500 Internal Server Error') : ok((w.runs ?? []).join('\n'));
    if (args[0] === 'compose' && args.includes('up')) {
      (w.atRestart ??= []).push(readFileSync(join(localDir(ctx), '.env'), 'utf8'));
      return w.composeUp ?? ok();
    }
    return ok();
  } });
  const dir = localDir(ctx);
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, 'docker-compose.yml'), 'services: {}\n');
  writeFileSync(join(dir, '.env'), ['SCRUTIFAI_PROJECT=scrutifai-local', 'SCRUTIFAI_PORT=8642', 'SCRUTIFAI_SLOTS=4',
    'SCRUTIFAI_RUN_LABEL=scrutifai.local.run', `SCRUTIFAI_LOCAL_TOKEN=${SECRET}`, ...lines, ''].join('\n'));
  rememberCheck(null); // each test is a fresh start of the helper
  const call = { ctx, id: 'r1', api: 'http://127.0.0.1:1', token: 't', progress: async () => undefined, deps: {} } as unknown as HelperCall;
  return {
    ctx, w, call,
    env: () => parseEnv(readFileSync(join(dir, '.env'), 'utf8')),
    calls: () => ctx.ran.map((r) => r.args.join(' ')),
  };
}
const card = (env: Record<string, string>) => [env.SCRUTIFAI_GRAPHICS_CARD, env.SCRUTIFAI_GPU_SLOTS, env.SCRUTIFAI_WSL_GPU];
const restarts = (calls: string[]) => calls.filter((c) => c.startsWith('compose ') && c.includes(' up '));
const RUNS = ['aaa scrutifai-local-run-1', 'bbb scrutifai-local-run-2'];
const ON = ['SCRUTIFAI_GRAPHICS_CARD=auto', 'SCRUTIFAI_GPU_SLOTS=1', 'SCRUTIFAI_WSL_GPU=1'];

test('the two kinds are registered under their names, and index.ts loads them', () => {
  const seen: [string, unknown][] = [];
  registerGraphicsKinds((kind, handler) => { seen.push([kind, handler]); });
  assert.deepEqual(seen, [['graphics_status', graphicsStatusKind], ['graphics_set', graphicsSet]]);
  assert.deepEqual([GRAPHICS_STATUS, GRAPHICS_SET], ['graphics_status', 'graphics_set']);
  assert.match(readFileSync(new URL('../src/index.ts', import.meta.url), 'utf8'), /import '\.\/helper_graphics\.ts';/);
});

test('the exact words the page is told', () => {
  assert.deepEqual(SET_SAY, {
    bad: 'Choose on or off.',
    notSetUp: 'ScrutifAI is not set up on this PC.',
    noDocker: 'Docker is not running on this PC, so nothing was changed.',
    closing: 'ScrutifAI is closing, so nothing was changed.',
    running: 'Computers are running, so the change is made the next time ScrutifAI starts. The running computers are not touched.',
    notListed: 'Docker did not say whether computers are running, so the change is made the next time ScrutifAI starts.',
    failed: 'ScrutifAI could not restart the part that starts computers, so the change is made the next time ScrutifAI starts.',
  });
});

test('graphics_status: the setting and the state, in fixed words. It changes nothing and restarts nothing', async () => {
  const p = pc(ON);
  try {
    const before = readFileSync(join(localDir(p.ctx), '.env'), 'utf8');
    assert.deepEqual(await graphicsStatusKind({}, p.call), { result: { available: true, mode: 'auto', possible: true, why: '', on: true, pending: false } });
    assert.equal(readFileSync(join(localDir(p.ctx), '.env'), 'utf8'), before);
    // a helper that `up` did not start makes the check itself, once: the second look asks Docker nothing
    assert.deepEqual(p.calls(), ['info --format {{.KernelVersion}}', checkArgs(SERVER).join(' ')]);
    p.ctx.ran.length = 0;
    await graphicsStatusKind({}, p.call);
    assert.deepEqual(p.calls(), []);
    assert.deepEqual(p.ctx.lines, []);
  } finally { p.ctx.cleanup(); }
});

test('graphics_status: off, not possible, and an install from before the setting', async () => {
  const off = pc(['SCRUTIFAI_GRAPHICS_CARD=off', 'SCRUTIFAI_GPU_SLOTS=0', 'SCRUTIFAI_WSL_GPU=1']);
  const never = pc([], { kernel: '6.8.0-52-generic' });
  const noCard = pc(['SCRUTIFAI_GRAPHICS_CARD=auto'], { check: fail('could not select device driver') });
  const byHand = pc(['SCRUTIFAI_GPU_SLOTS=1', 'SCRUTIFAI_WSL_GPU=1'], { check: fail() });
  const none = tempCtx();
  try {
    assert.deepEqual((await graphicsStatusKind({}, off.call) as { result: unknown }).result, { available: true, mode: 'off', possible: true, why: '', on: false, pending: false });
    rememberCheck(null);
    assert.deepEqual((await graphicsStatusKind({}, never.call) as { result: unknown }).result, { available: true, mode: 'auto', possible: false, why: 'system', on: false, pending: false });
    rememberCheck(null);
    assert.deepEqual((await graphicsStatusKind({}, noCard.call) as { result: unknown }).result, { available: true, mode: 'auto', possible: false, why: 'card', on: false, pending: false });
    rememberCheck(null);
    assert.deepEqual((await graphicsStatusKind({}, byHand.call) as { result: unknown }).result, { available: true, mode: 'on', possible: false, why: 'card', on: true, pending: false });
    // no install on this PC: nothing to say it of
    assert.deepEqual((await graphicsStatusKind({}, { ...off.call, ctx: none }) as { result: unknown }).result, { available: false });
  } finally { for (const x of [off, never, noCard, byHand]) x.ctx.cleanup(); none.cleanup(); }
});

test('graphics_set off with no computer running: the lines are written, and only the part that starts computers is started again', async () => {
  const p = pc(ON);
  try {
    const r = await graphicsSet({ mode: 'off' }, p.call);
    assert.deepEqual(r, { ok: true, message: '', result: { available: true, mode: 'off', possible: true, why: '', on: false, pending: false } });
    assert.deepEqual(card(p.env()), ['off', '0', '1']);
    const dir = localDir(p.ctx);
    assert.deepEqual(restarts(p.calls()), [`compose -p scrutifai-local --env-file ${join(dir, '.env')} -f ${join(dir, 'docker-compose.yml')} up -d --no-deps host-agent`]);
    assert.deepEqual(card(parseEnv(p.w.atRestart![0]!)), ['off', '0', '1'], 'the lines were in the file before Docker read it');
    // the computers are looked for after the check and right before the restart
    const calls = p.calls();
    const look = calls.findIndex((c) => c.startsWith('ps -a --filter label=scrutifai.local.run'));
    assert.ok(look > calls.findIndex((c) => c.startsWith('run ')) && look < calls.findIndex((c) => c.includes(' up -d ')), calls.join('\n'));
    // nothing else of Docker's is changed: no stop, no removal, no download
    assert.ok(!calls.some((c) => /^(rm|stop|kill|pull|build|tag) | down| --force-recreate/.test(c)), calls.join('\n'));
    assert.deepEqual(p.ctx.lines, ['Graphics card computers are off. To turn them on, open Programs in the app.']);
    assert.equal(p.env().SCRUTIFAI_LOCAL_TOKEN, SECRET, 'the other lines of the file are kept');
  } finally { p.ctx.cleanup(); }
});

test('graphics_set auto on a PC that can: turned on now, with 1 graphics card computer and the WSL way', async () => {
  const p = pc(['SCRUTIFAI_GRAPHICS_CARD=off']);
  try {
    const r = await graphicsSet({ mode: 'auto' }, p.call);
    assert.deepEqual(r, { ok: true, message: '', result: { available: true, mode: 'auto', possible: true, why: '', on: true, pending: false } });
    assert.deepEqual(card(p.env()), ['auto', '1', '1']);
    assert.equal(restarts(p.calls()).length, 1);
    assert.deepEqual(p.ctx.lines, ['Graphics card computers are on.']);
    // pressed again: nothing to change, so nothing is restarted
    p.ctx.ran.length = 0;
    await graphicsSet({ mode: 'auto' }, p.call);
    assert.deepEqual(restarts(p.calls()), []);
  } finally { p.ctx.cleanup(); }
});

test('graphics_set auto on a PC that cannot: the setting is saved, nothing is restarted, and the answer says it is not possible', async () => {
  const p = pc(['SCRUTIFAI_GRAPHICS_CARD=off'], { check: fail('could not select device driver') });
  try {
    const r = await graphicsSet({ mode: 'auto' }, p.call);
    assert.deepEqual(r, { ok: true, message: '', result: { available: true, mode: 'auto', possible: false, why: 'card', on: false, pending: false } });
    assert.deepEqual(card(p.env()), ['auto', undefined, undefined]);
    assert.deepEqual(restarts(p.calls()), []);
  } finally { p.ctx.cleanup(); }
});

test('graphics_set while computers run: no computer is ended, nothing is restarted, only the setting is saved and the change waits', async () => {
  for (const mode of ['off', 'auto'] as const) {
    const p = pc(mode === 'off' ? ON : ['SCRUTIFAI_GRAPHICS_CARD=off'], { runs: [...RUNS] });
    try {
      const r = await graphicsSet({ mode }, p.call) as { ok: boolean; message: string; result: Record<string, unknown> };
      assert.equal(r.ok, true);
      assert.equal(r.message, 'Computers are running, so the change is made the next time ScrutifAI starts. The running computers are not touched.');
      // the two lines the part that starts computers reads are as they were
      assert.deepEqual(card(p.env()), mode === 'off' ? ['off', '1', '1'] : ['auto', undefined, undefined]);
      assert.deepEqual(r.result, { available: true, mode, possible: true, why: '', on: mode === 'off', pending: true });
      const calls = p.calls();
      assert.deepEqual(restarts(calls), []);
      assert.ok(!calls.some((c) => /^(rm|stop|kill) |^compose /.test(c)), calls.join('\n'));
    } finally { p.ctx.cleanup(); }
  }
});

test('graphics_set when Docker does not say whether computers run: the same care, with its own sentence', async () => {
  const p = pc(ON, { runs: null });
  try {
    const r = await graphicsSet({ mode: 'off' }, p.call) as { ok: boolean; message: string };
    assert.deepEqual([r.ok, r.message], [true, SET_SAY.notListed]);
    assert.deepEqual(card(p.env()), ['off', '1', '1']);
    assert.deepEqual(restarts(p.calls()), []);
  } finally { p.ctx.cleanup(); }
});

test('a change that waited is made by the next press once no computer runs', async () => {
  const p = pc(ON, { runs: [...RUNS] });
  try {
    await graphicsSet({ mode: 'off' }, p.call);
    assert.deepEqual(card(p.env()), ['off', '1', '1']);
    p.w.runs = [];
    const r = await graphicsSet({ mode: 'off' }, p.call) as { message: string; result: { pending: boolean; on: boolean } };
    assert.deepEqual([r.message, r.result.on, r.result.pending], ['', false, false]);
    assert.deepEqual(card(p.env()), ['off', '0', '1']);
    assert.equal(restarts(p.calls()).length, 1);
  } finally { p.ctx.cleanup(); }
});

test('graphics_set when Docker cannot restart the part: the two lines go back to what runs, the setting stays, and Docker\'s words stay in the window', async () => {
  const p = pc(ON, { composeUp: fail('Error response from daemon: secret-looking detail') });
  try {
    const r = await graphicsSet({ mode: 'off' }, p.call) as { ok: boolean; message: string; result: Record<string, unknown> };
    assert.equal(r.ok, false);
    assert.equal(r.message, SET_SAY.failed);
    assert.deepEqual(card(p.env()), ['off', '1', '1']);
    assert.deepEqual(r.result, { available: true, mode: 'off', possible: true, why: '', on: true, pending: true });
    assert.ok(p.ctx.lines.some((l) => l.includes('secret-looking detail')), 'the window shows what Docker said');
    assert.ok(!JSON.stringify(r).includes('secret-looking'), 'the page is told a fixed sentence only');
    // lines that were not in the file before are taken out again
    const q = pc(['SCRUTIFAI_GRAPHICS_CARD=off'], { composeUp: fail() });
    try {
      await graphicsSet({ mode: 'auto' }, q.call);
      assert.deepEqual(card(q.env()), ['auto', undefined, undefined]);
    } finally { q.ctx.cleanup(); }
  } finally { p.ctx.cleanup(); }
});

test('graphics_set takes one of the three words and nothing else: anything else changes nothing and asks Docker nothing', async () => {
  const p = pc(ON);
  try {
    for (const payload of [{}, { mode: 'yes' }, { mode: 'ON' }, { mode: 1 }, { mode: ['off'] }, { mode: 'off; rm -rf' }, { on: false }]) {
      assert.deepEqual(await graphicsSet(payload, p.call), { ok: false, message: 'Choose on or off.' });
    }
    assert.deepEqual(p.calls(), []);
    assert.deepEqual(card(p.env()), ['auto', '1', '1']);
  } finally { p.ctx.cleanup(); }
});

test('graphics_set with Docker stopped, with ScrutifAI closing, and with no install: nothing is changed, and one fixed sentence says why', async () => {
  const stopped = pc(ON, { running: false });
  const closing = pc(ON);
  const none = tempCtx({ onPath: ['docker'] });
  const ac = new AbortController();
  ac.abort();
  try {
    const a = await graphicsSet({ mode: 'off' }, stopped.call) as { ok: boolean; message: string };
    assert.deepEqual([a.ok, a.message], [false, 'Docker is not running on this PC, so nothing was changed.']);
    assert.deepEqual(card(stopped.env()), ['auto', '1', '1']);
    const b = await graphicsSet({ mode: 'off' }, { ...closing.call, signal: ac.signal }) as { ok: boolean; message: string };
    assert.deepEqual([b.ok, b.message], [false, 'ScrutifAI is closing, so nothing was changed.']);
    assert.deepEqual(card(closing.env()), ['auto', '1', '1']);
    assert.deepEqual(restarts(closing.calls()), []);
    assert.deepEqual(await graphicsSet({ mode: 'off' }, { ...closing.call, ctx: none }), { ok: false, message: 'ScrutifAI is not set up on this PC.', result: { available: false } });
  } finally { stopped.ctx.cleanup(); closing.ctx.cleanup(); none.cleanup(); }
});

test('two presses at once: one change at a time, in the order they came, and the later one stands', async () => {
  const p = pc(ON);
  try {
    const [a, b] = await Promise.all([graphicsSet({ mode: 'off' }, p.call), graphicsSet({ mode: 'auto' }, p.call)]) as { result: { on: boolean } }[];
    assert.deepEqual([a!.result.on, b!.result.on], [false, true]);
    assert.deepEqual(card(p.env()), ['auto', '1', '1']);
    assert.deepEqual(p.w.atRestart!.map((text) => parseEnv(text).SCRUTIFAI_GPU_SLOTS), ['0', '1']);
  } finally { p.ctx.cleanup(); }
});

test('the helper\'s own check of every payload lets the request through, so the handler is what decides', () => {
  // helper.ts runs checkPayload before the handler of any kind, and gives the handler's answer back as it is
  for (const mode of ['auto', 'on', 'off']) assert.doesNotThrow(() => checkPayload({ mode }));
  assert.doesNotThrow(() => checkPayload({}));
});
