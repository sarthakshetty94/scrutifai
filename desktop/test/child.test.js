// The command-line tool as a child (src/child.js), with a stand-in program run by this same Node.
'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawn } = require('node:child_process');
const { startTool, freshLink } = require('../src/child.js');

const FAKE = path.join(__dirname, 'fixtures', 'fake-up.js');
const KEY = 'test-shared-value-0123456789abcdef';
const ENV = { ...process.env, SCRUTIFAI_HOST_APP_KEY: KEY };

/** Start the stand-in and collect what the app is told. `done` resolves with the exit code. */
function start(mode, o = {}) {
  const seen = { text: [], err: [], events: [] };
  const run = { seen, tool: null, done: null };
  run.done = new Promise((resolve) => {
    run.tool = startTool(o.file ?? process.execPath, [FAKE, ...(mode ? [mode] : [])], { env: o.env ?? ENV, cwd: __dirname, input: true, key: 'key' in o ? o.key : KEY }, {
      text: (l) => seen.text.push(l),
      errText: (l) => seen.err.push(l),
      event: (e) => { seen.events.push(e); if (o.stopAtLink) setImmediate(() => run.tool.stop()); },
      exit: resolve,
    });
  });
  return run;
}

test('the link reaches the app as an event and is in no line of text, and closing the input stops the child', async () => {
  const run = start('', { stopAtLink: true, env: { ...ENV, PATH: `C:\\carried\\node;${process.env.PATH}` } });
  const code = await run.done;
  assert.equal(code, 0);
  assert.deepEqual(run.seen.events, [{ event: 'open', url: 'http://127.0.0.1:8642/auth/local?code=SECRET', attached: false }]);
  assert.deepEqual(run.seen.text, [
    'Starting ScrutifAI on this PC...',
    'PATH starts with C:\\carried\\node',
    'Stopping ScrutifAI... (the input said: stop)',
    'ScrutifAI is stopped.', // the last line had no line break
  ]);
  assert.ok(!JSON.stringify([run.seen.text, run.seen.err]).includes('SECRET'), 'the link is in no line, also not from the error output');
  // stopping again after the end does nothing
  run.tool.stop();
});

test('a start that fails: its words, its error output apart, and its exit code', async () => {
  const run = start('fail');
  assert.equal(await run.done, 1);
  assert.deepEqual(run.seen.text, ['Docker is installed, but it is not running.']);
  assert.deepEqual(run.seen.err, ['a warning on the error output']);
  assert.deepEqual(run.seen.events, []);
});

test('a program that is not there: one exit with -1, and the reason on the error lines', async () => {
  const run = start('', { file: path.join(__dirname, 'fixtures', 'no-such-node.exe') });
  assert.equal(await run.done, -1);
  assert.equal(run.seen.err.length, 1);
  assert.match(run.seen.err[0], /could not start/);
});

test('a line that looks like the line with the link but has not the app\'s shared value is dropped: no event, and never shown', async () => {
  const run = start('forged');
  assert.equal(await run.done, 0);
  assert.deepEqual(run.seen.events, [{ event: 'open', url: 'http://127.0.0.1:8642/auth/local?code=REAL', attached: false }]);
  assert.deepEqual(run.seen.text, ['Docker could not start ScrutifAI. Docker said:']);
  assert.ok(!JSON.stringify(run.seen).includes(KEY), 'the shared value is handed to nobody');
  // a tool that gives no value back (an old one), or an app with no value: no line is an event
  for (const o of [{ env: process.env }, { key: undefined }, { key: '' }]) {
    const none = start('', { ...o, stopAtLink: true });
    setTimeout(() => none.tool.stop(), 1500);
    await none.done;
    assert.deepEqual(none.seen.events, []);
    assert.ok(!JSON.stringify(none.seen.text).includes('SECRET'));
  }
  // the same for the fresh link of `open --host-app`
  assert.equal(await freshLink(process.execPath, [FAKE, 'forged'], { env: ENV, cwd: __dirname, key: KEY }), 'http://127.0.0.1:8642/auth/local?code=REAL');
  assert.equal(await freshLink(process.execPath, [FAKE, 'open'], { env: process.env, cwd: __dirname, key: KEY }), null);
});

test('a fresh link: the link `open --host-app` writes, or null when it writes none or takes too long', async () => {
  const text = [];
  const o = { env: ENV, cwd: __dirname, key: KEY };
  assert.equal(await freshLink(process.execPath, [FAKE, 'open'], o, { text: (l) => text.push(l) }), 'http://127.0.0.1:8642/auth/local?code=FRESH');
  assert.deepEqual(text, []);
  assert.equal(await freshLink(process.execPath, [FAKE, 'fail'], o, { text: (l) => text.push(l) }), null);
  assert.deepEqual(text.sort(), ['Docker is installed, but it is not running.', 'a warning on the error output']);
  assert.equal(await freshLink(process.execPath, [FAKE, 'hang'], { ...o, timeoutMs: 300 }), null);
});

test('no time limit on up: hours after its last line it is still running, and it ends only when it is asked to', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout', 'setInterval'] });
  const run = start('');
  let ended = false;
  run.done.then(() => { ended = true; });
  // its first lines came (real input, no timer)
  await new Promise((resolve) => {
    const check = () => (run.seen.events.length ? resolve() : setImmediate(check));
    check();
  });
  t.mock.timers.tick(6 * 60 * 60 * 1000); // a first start may download for a long time
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(ended, false);
  run.tool.stop();
  assert.equal(await run.done, 0);
});

test('up outlives an app that is ended by force, sees its input close and stops what it started', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'scrutifai-desktop-test-'));
  const marker = path.join(dir, 'stopped.txt');
  const app = spawn(process.execPath, [path.join(__dirname, 'fixtures', 'crash-app.js'), marker, 'outlive'], { stdio: ['ignore', 'pipe', 'inherit'], windowsHide: true });
  try {
    await new Promise((resolve, reject) => {
      app.stdout.on('data', resolve);
      app.on('exit', () => reject(new Error('the stand-in app ended too early')));
    });
    const gone = new Promise((resolve) => app.on('exit', resolve));
    app.kill(); // on Windows this ends it at once, with no say, as a crash does
    await gone;
    for (let n = 0; n < 100 && !fs.existsSync(marker); n++) await new Promise((r) => setTimeout(r, 100));
    assert.ok(fs.existsSync(marker), 'the child was still there to stop what it started');
    assert.equal(fs.readFileSync(marker, 'utf8'), 'stopped');
  } finally {
    app.kill();
    fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
});
