// The app's log (src/log.js): never a sign-in link, and never more than a few hundred kB.
'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { openLog, MAX_BYTES, KEEP_BYTES } = require('../src/log.js');

function scratch() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'scrutifai-desktop-test-'));
  return { dir, file: path.join(dir, '.scrutifai', 'local', 'app.log'), cleanup: () => fs.rmSync(dir, { recursive: true, force: true }) };
}
const at = () => new Date('2026-12-23T10:00:00.000Z');

test('the log makes its folder and writes one line with the time in front', () => {
  const s = scratch();
  try {
    const log = openLog(s.file, { now: at });
    log.write('Starting ScrutifAI on this PC...');
    log.write('two\r\nlines');
    assert.equal(fs.readFileSync(s.file, 'utf8'), '2026-12-23T10:00:00.000Z Starting ScrutifAI on this PC...\n2026-12-23T10:00:00.000Z two lines\n');
  } finally { s.cleanup(); }
});

test('the log never holds a sign-in link', () => {
  const s = scratch();
  try {
    const log = openLog(s.file, { now: at });
    const link = 'http://127.0.0.1:8642/auth/local?code=1766500000.abcdef.SIGNATURE';
    log.write(`{"event":"open","url":"${link}"}`);
    log.write(`  {"event":"open","url":"${link}"}`);
    log.write(`Opening it in your browser: ${link}`);
    const text = fs.readFileSync(s.file, 'utf8');
    assert.ok(!text.includes('SIGNATURE') && !text.includes('1766500000') && !text.includes('"event"'), text);
    assert.equal(text.trim().split('\n').length, 1);
    assert.match(text, /code=\[hidden\]/);
  } finally { s.cleanup(); }
});

test('the log is kept to a few hundred kB: past the limit only the newest part stays, from a whole line', () => {
  const s = scratch();
  try {
    assert.ok(MAX_BYTES <= 400 * 1024 && KEEP_BYTES < MAX_BYTES);
    const log = openLog(s.file, { now: at, maxBytes: 2000, keepBytes: 800 });
    for (let n = 0; n < 200; n++) {
      log.write(`line number ${n}`);
      assert.ok(fs.statSync(s.file).size <= 2000, `after line ${n}`);
    }
    const lines = fs.readFileSync(s.file, 'utf8').trimEnd().split('\n');
    assert.equal(lines.at(-1), '2026-12-23T10:00:00.000Z line number 199');
    for (const l of lines) assert.match(l, /^2026-12-23T10:00:00\.000Z line number \d+$/);
    // a log from an earlier start counts too
    const again = openLog(s.file, { now: at, maxBytes: 2000, keepBytes: 800 });
    for (let n = 0; n < 100; n++) again.write(`second start ${n}`);
    assert.ok(fs.statSync(s.file).size <= 2000);
  } finally { s.cleanup(); }
});

test('a log that cannot be written never stops the app', () => {
  const s = scratch();
  try {
    const blocked = path.join(s.dir, 'a-file');
    fs.writeFileSync(blocked, 'x');
    const log = openLog(path.join(blocked, 'local', 'app.log')); // its folder cannot be made
    log.write('nothing happens');
    log.write('still nothing');
  } finally { s.cleanup(); }
});
