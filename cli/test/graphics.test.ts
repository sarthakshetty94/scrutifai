// Graphics card computers (src/graphics.ts): the setting, what it means for the two lines the part that starts
// computers reads, the check and the sentences. Docker is a stand-in: nothing here starts a container.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  CHECK_MS, checkArgs, checkGraphics, graphicsChange, graphicsLine, graphicsMode, graphicsSlots, graphicsState, graphicsWanted,
  GRAPHICS_KEY, GRAPHICS_MODES, isGraphicsMode, lastCheck, rememberCheck, SAY, SET_SAY, SLOTS_KEY, WSL_KEY,
  type GraphicsCheck,
} from '../src/graphics.ts';
import type { RunResult } from '../src/env.ts';
import { tempCtx } from './helpers.ts';

const YES: GraphicsCheck = { possible: true, wsl: true, why: '' };
const NO_CARD: GraphicsCheck = { possible: false, wsl: true, why: 'card' };
const NO_SYSTEM: GraphicsCheck = { possible: false, wsl: false, why: 'system' };
const NOT_KNOWN: GraphicsCheck = { possible: null, wsl: false, why: 'unknown' };
const NOT_KNOWN_WSL: GraphicsCheck = { possible: null, wsl: true, why: 'unknown' };
const ok = (stdout = ''): RunResult => ({ code: 0, stdout, stderr: '' });

test('the names of the lines, and the three words of the setting', () => {
  assert.deepEqual([GRAPHICS_KEY, SLOTS_KEY, WSL_KEY], ['SCRUTIFAI_GRAPHICS_CARD', 'SCRUTIFAI_GPU_SLOTS', 'SCRUTIFAI_WSL_GPU']);
  assert.deepEqual([...GRAPHICS_MODES], ['auto', 'on', 'off']);
  assert.ok(isGraphicsMode('auto') && isGraphicsMode('on') && isGraphicsMode('off'));
  for (const v of ['', 'yes', 'ON', 1, true, null, undefined, ['on']]) assert.equal(isGraphicsMode(v), false, String(v));
});

test('the setting: the line when it is one of the three words, on for a file with graphics card computers set by hand, otherwise auto', () => {
  assert.equal(graphicsMode({}), 'auto');
  assert.equal(graphicsMode({ SCRUTIFAI_GRAPHICS_CARD: 'off' }), 'off');
  assert.equal(graphicsMode({ SCRUTIFAI_GRAPHICS_CARD: ' On ' }), 'on');
  assert.equal(graphicsMode({ SCRUTIFAI_GRAPHICS_CARD: 'auto', SCRUTIFAI_GPU_SLOTS: '1' }), 'auto', 'the line wins over the two values');
  // a file from before the setting
  assert.equal(graphicsMode({ SCRUTIFAI_GPU_SLOTS: '1', SCRUTIFAI_WSL_GPU: '1' }), 'on');
  assert.equal(graphicsMode({ SCRUTIFAI_GPU_SLOTS: '0' }), 'auto');
  assert.equal(graphicsMode({ SCRUTIFAI_WSL_GPU: '1' }), 'auto', 'the second line alone turns nothing on');
  // a word that is none of the three counts as no line
  assert.equal(graphicsMode({ SCRUTIFAI_GRAPHICS_CARD: 'yes' }), 'auto');
  assert.equal(graphicsMode({ SCRUTIFAI_GRAPHICS_CARD: 'yes', SCRUTIFAI_GPU_SLOTS: '2' }), 'on');
  for (const [text, n] of [['2', 2], [' 1 ', 1], ['0', 0], ['', 0], ['-1', 0], ['1.5', 0], ['many', 0]] as const) {
    assert.equal(graphicsSlots({ SCRUTIFAI_GPU_SLOTS: text }), n, text);
  }
});

test('wanted: on and off say it themselves, auto follows the check, and a check without an answer leaves auto as it is', () => {
  for (const check of [YES, NO_CARD, NO_SYSTEM, NOT_KNOWN]) {
    assert.equal(graphicsWanted({}, 'on', check), true);
    assert.equal(graphicsWanted({ SCRUTIFAI_GPU_SLOTS: '1' }, 'off', check), false);
  }
  assert.equal(graphicsWanted({}, 'auto', YES), true);
  assert.equal(graphicsWanted({ SCRUTIFAI_GPU_SLOTS: '1' }, 'auto', NO_CARD), false);
  assert.equal(graphicsWanted({ SCRUTIFAI_GPU_SLOTS: '1' }, 'auto', NO_SYSTEM), false);
  assert.equal(graphicsWanted({ SCRUTIFAI_GPU_SLOTS: '1' }, 'auto', NOT_KNOWN), true);
  assert.equal(graphicsWanted({}, 'auto', NOT_KNOWN), false);
});

test('the lines to change: 1 graphics card computer and the WSL way when turned on, 0 when turned off, nothing when they already say it', () => {
  // auto
  assert.deepEqual(graphicsChange({}, 'auto', YES), { SCRUTIFAI_GPU_SLOTS: '1', SCRUTIFAI_WSL_GPU: '1' });
  assert.equal(graphicsChange({ SCRUTIFAI_GPU_SLOTS: '1', SCRUTIFAI_WSL_GPU: '1' }, 'auto', YES), null);
  assert.deepEqual(graphicsChange({ SCRUTIFAI_GPU_SLOTS: '3' }, 'auto', YES), { SCRUTIFAI_WSL_GPU: '1' }, 'a number that is there is kept');
  assert.deepEqual(graphicsChange({ SCRUTIFAI_GPU_SLOTS: '0', SCRUTIFAI_WSL_GPU: '1' }, 'auto', YES), { SCRUTIFAI_GPU_SLOTS: '1' });
  assert.deepEqual(graphicsChange({ SCRUTIFAI_GPU_SLOTS: '1', SCRUTIFAI_WSL_GPU: '1' }, 'auto', NO_CARD), { SCRUTIFAI_GPU_SLOTS: '0' });
  assert.equal(graphicsChange({}, 'auto', NO_CARD), null);
  assert.equal(graphicsChange({}, 'auto', NO_SYSTEM), null);
  assert.equal(graphicsChange({ SCRUTIFAI_WSL_GPU: '1' }, 'auto', NO_SYSTEM), null, 'off: the second line is left alone');
  // off
  assert.deepEqual(graphicsChange({ SCRUTIFAI_GPU_SLOTS: '2', SCRUTIFAI_WSL_GPU: '1' }, 'off', YES), { SCRUTIFAI_GPU_SLOTS: '0' });
  assert.equal(graphicsChange({}, 'off', YES), null);
  assert.equal(graphicsChange({ SCRUTIFAI_GPU_SLOTS: '0' }, 'off', YES), null);
  // on: values written by hand are kept as they are, whatever the check says
  for (const check of [YES, NO_CARD, NO_SYSTEM, NOT_KNOWN]) {
    assert.equal(graphicsChange({ SCRUTIFAI_GPU_SLOTS: '1', SCRUTIFAI_WSL_GPU: '1' }, 'on', check), null);
    assert.equal(graphicsChange({ SCRUTIFAI_GPU_SLOTS: '4' }, 'on', check), null);
  }
  // on with nothing written yet: the second line follows Docker's system
  assert.deepEqual(graphicsChange({}, 'on', NO_CARD), { SCRUTIFAI_GPU_SLOTS: '1', SCRUTIFAI_WSL_GPU: '1' });
  assert.deepEqual(graphicsChange({}, 'on', NO_SYSTEM), { SCRUTIFAI_GPU_SLOTS: '1' });
  assert.deepEqual(graphicsChange({ SCRUTIFAI_WSL_GPU: '1' }, 'on', NO_SYSTEM), { SCRUTIFAI_GPU_SLOTS: '1', SCRUTIFAI_WSL_GPU: '0' });
});

test('a check without an answer changes nothing by itself: auto stays, and on is written only when Docker\'s system is known', () => {
  assert.equal(graphicsChange({}, 'auto', NOT_KNOWN), null);
  assert.equal(graphicsChange({ SCRUTIFAI_GPU_SLOTS: '1', SCRUTIFAI_WSL_GPU: '1' }, 'auto', NOT_KNOWN), null);
  assert.equal(graphicsChange({ SCRUTIFAI_GPU_SLOTS: '1' }, 'auto', NOT_KNOWN_WSL), null);
  assert.equal(graphicsChange({}, 'on', NOT_KNOWN), null);
  assert.deepEqual(graphicsChange({}, 'on', NOT_KNOWN_WSL), { SCRUTIFAI_GPU_SLOTS: '1', SCRUTIFAI_WSL_GPU: '1' });
  // turning off needs no check
  assert.deepEqual(graphicsChange({ SCRUTIFAI_GPU_SLOTS: '1' }, 'off', NOT_KNOWN), { SCRUTIFAI_GPU_SLOTS: '0' });
});

test('the state: on is what the part that starts computers was started with, and pending says the setting asks for the other', () => {
  assert.deepEqual(graphicsState({ SCRUTIFAI_GRAPHICS_CARD: 'auto', SCRUTIFAI_GPU_SLOTS: '1', SCRUTIFAI_WSL_GPU: '1' }, YES),
    { mode: 'auto', possible: true, why: '', on: true, pending: false });
  assert.deepEqual(graphicsState({ SCRUTIFAI_GRAPHICS_CARD: 'auto' }, YES), { mode: 'auto', possible: true, why: '', on: false, pending: true });
  assert.deepEqual(graphicsState({ SCRUTIFAI_GRAPHICS_CARD: 'off', SCRUTIFAI_GPU_SLOTS: '1' }, YES), { mode: 'off', possible: true, why: '', on: true, pending: true });
  assert.deepEqual(graphicsState({ SCRUTIFAI_GRAPHICS_CARD: 'auto' }, NO_SYSTEM), { mode: 'auto', possible: false, why: 'system', on: false, pending: false });
  assert.deepEqual(graphicsState({ SCRUTIFAI_GPU_SLOTS: '1' }, NO_CARD), { mode: 'on', possible: false, why: 'card', on: true, pending: false });
});

test('the line of the window, word for word, in each state', () => {
  const line = (env: Record<string, string>, check: GraphicsCheck, waits?: 'running' | 'notListed') => graphicsLine(graphicsState(env, check), waits);
  assert.equal(line({ SCRUTIFAI_GRAPHICS_CARD: 'auto', SCRUTIFAI_GPU_SLOTS: '1' }, YES), 'Graphics card computers are on.');
  assert.equal(line({ SCRUTIFAI_GRAPHICS_CARD: 'on', SCRUTIFAI_GPU_SLOTS: '1' }, YES), 'Graphics card computers are on.');
  assert.equal(line({ SCRUTIFAI_GRAPHICS_CARD: 'on', SCRUTIFAI_GPU_SLOTS: '1' }, NO_CARD),
    'Graphics card computers are on. This PC did not pass the graphics card check, so a graphics card computer may not work.');
  assert.equal(line({ SCRUTIFAI_GRAPHICS_CARD: 'off' }, YES), 'Graphics card computers are off. To turn them on, open Programs in the app.');
  assert.equal(line({ SCRUTIFAI_GRAPHICS_CARD: 'off' }, NOT_KNOWN), 'Graphics card computers are off. To turn them on, open Programs in the app.');
  assert.equal(line({ SCRUTIFAI_GRAPHICS_CARD: 'auto' }, NO_SYSTEM),
    'Graphics card computers are not possible on this PC. They need Windows with Docker Desktop set to use WSL 2.');
  assert.equal(line({ SCRUTIFAI_GRAPHICS_CARD: 'off' }, NO_SYSTEM),
    'Graphics card computers are not possible on this PC. They need Windows with Docker Desktop set to use WSL 2.');
  assert.equal(line({ SCRUTIFAI_GRAPHICS_CARD: 'auto' }, NO_CARD),
    'Graphics card computers are not possible on this PC. Docker on this PC could not give a computer a graphics card. It works with an NVIDIA card and a current driver.');
  assert.equal(line({ SCRUTIFAI_GRAPHICS_CARD: 'auto' }, NOT_KNOWN),
    'Graphics card computers are off. Docker did not answer when ScrutifAI checked the graphics card. Start ScrutifAI again to check once more.');
  assert.equal(line({ SCRUTIFAI_GRAPHICS_CARD: 'auto' }, YES, 'running'),
    'Graphics card computers turn on the next time ScrutifAI starts. Computers are running now, and this change would end them.');
  assert.equal(line({ SCRUTIFAI_GRAPHICS_CARD: 'off', SCRUTIFAI_GPU_SLOTS: '1' }, YES, 'notListed'),
    'Graphics card computers turn off the next time ScrutifAI starts. Docker did not say whether computers are running, and this change would end them.');
  assert.equal(line({ SCRUTIFAI_GRAPHICS_CARD: 'on' }, NOT_KNOWN),
    'Graphics card computers turn on the next time ScrutifAI starts. Docker did not answer when ScrutifAI checked the graphics card. Start ScrutifAI again to check once more.');
});

test('the sentences say graphics card, never GPU, and name no command', () => {
  for (const s of [...Object.values(SAY), ...Object.values(SET_SAY)]) {
    assert.doesNotMatch(s, /\bGPU\b|npx|scrutifai (up|down|update)|\.env|container|[—;]/i, s);
  }
});

test('the check container: removed when it ends, no download, no network, no folder of the PC, no rights, started as a graphics card computer is', () => {
  const args = checkArgs('scrutifai-server:open-dev');
  assert.deepEqual(args, ['run', '--rm', '--pull', 'never', '--network', 'none', '--read-only', '--cap-drop', 'ALL',
    '--security-opt', 'no-new-privileges', '--user', '65534:65534', '--gpus', 'all', '--entrypoint', 'sh',
    'scrutifai-server:open-dev', '-c', 'test -c /dev/dxg']);
  for (const never of ['-v', '--volume', '--mount', '-d', '--detach', '--privileged', '--restart', '--name', '-p', '--publish']) {
    assert.ok(!args.includes(never), never);
  }
  assert.ok(CHECK_MS <= 60_000);
});

/** A Docker that answers `info` with `kernel` and the check container with `run`. */
function world(o: { kernel?: RunResult; run?: RunResult }) {
  const seen: { args: string[]; timeoutMs?: number }[] = [];
  const ctx = tempCtx({ onPath: ['docker'], run: (_file, args, opts) => {
    seen.push({ args, timeoutMs: opts?.timeoutMs });
    if (args[0] === 'info') return o.kernel ?? ok('6.6.87.2-microsoft-standard-WSL2\n');
    return o.run ?? ok();
  } });
  return { ctx, seen };
}

test('the check: Docker on WSL 2 and a container that finds the device say yes, in two calls that each have a time limit', async () => {
  const { ctx, seen } = world({});
  try {
    assert.deepEqual(await checkGraphics(ctx, 'docker', 'scrutifai-server:open-dev'), { possible: true, wsl: true, why: '' });
    assert.deepEqual(seen.map((s) => s.args), [['info', '--format', '{{.KernelVersion}}'], checkArgs('scrutifai-server:open-dev')]);
    assert.deepEqual(seen.map((s) => s.timeoutMs), [CHECK_MS, CHECK_MS]);
  } finally { ctx.cleanup(); }
});

test('the check: a Docker that is not on WSL 2 says no at once, and no container is started', async () => {
  for (const kernel of ['6.8.0-52-generic', '6.10.14-linuxkit', '']) {
    const { ctx, seen } = world({ kernel: ok(`${kernel}\n`) });
    try {
      assert.deepEqual(await checkGraphics(ctx, 'docker', 'scrutifai-server:open-dev'), { possible: false, wsl: false, why: 'system' }, kernel);
      assert.equal(seen.length, 1);
    } finally { ctx.cleanup(); }
  }
});

test('the check: Docker refuses the container, or the device is not in it: no', async () => {
  for (const run of [{ code: 125, stdout: '', stderr: 'could not select device driver "" with capabilities: [[gpu]]' }, { code: 1, stdout: '', stderr: '' }]) {
    const { ctx } = world({ run });
    try {
      assert.deepEqual(await checkGraphics(ctx, 'docker', 'scrutifai-server:open-dev'), { possible: false, wsl: true, why: 'card' });
    } finally { ctx.cleanup(); }
  }
});

test('the check: no answer in time, a Docker that does not answer, or a stop: not known, never a no', async () => {
  const slow = world({ run: { code: 1, stdout: '', stderr: '', timedOut: true } });
  const silent = world({ kernel: { code: 1, stdout: '', stderr: 'Cannot connect to the Docker daemon' } });
  const stopped = world({});
  const ac = new AbortController();
  ac.abort();
  try {
    assert.deepEqual(await checkGraphics(slow.ctx, 'docker', 'scrutifai-server:open-dev'), { possible: null, wsl: true, why: 'unknown' });
    assert.deepEqual(await checkGraphics(silent.ctx, 'docker', 'scrutifai-server:open-dev'), { possible: null, wsl: false, why: 'unknown' });
    assert.equal(silent.seen.length, 1);
    assert.deepEqual(await checkGraphics(stopped.ctx, 'docker', 'scrutifai-server:open-dev', { signal: ac.signal }), { possible: null, wsl: false, why: 'unknown' });
    assert.equal(stopped.seen.length, 0);
  } finally { slow.ctx.cleanup(); silent.ctx.cleanup(); stopped.ctx.cleanup(); }
});

test('the check: a name Docker would read as an option never reaches it', async () => {
  const { ctx, seen } = world({});
  try {
    assert.deepEqual(await checkGraphics(ctx, 'docker', '--privileged'), { possible: false, wsl: true, why: 'card' });
    assert.deepEqual(seen.map((s) => s.args[0]), ['info']);
  } finally { ctx.cleanup(); }
});

test('the check of this start is kept for the page, and can be forgotten', () => {
  rememberCheck(YES);
  assert.deepEqual(lastCheck(), YES);
  rememberCheck(null);
  assert.equal(lastCheck(), null);
});
