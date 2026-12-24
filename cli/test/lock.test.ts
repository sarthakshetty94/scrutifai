// A lock file one start holds while it sets ScrutifAI up (src/lock.ts): a second start waits its turn, and a holder
// that crashed never blocks the next start.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync, statSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir, uptime } from 'node:os';
import { join } from 'node:path';
import { holdLock, LOCK_STALE_MINUTES, SEAM, TIMING } from '../src/lock.ts';

const scratch = () => mkdtempSync(join(tmpdir(), 'scrutifai-cli-lock-'));

test('one holder at a time, and the file is gone when it lets go', () => {
  const dir = scratch();
  try {
    const path = join(dir, 'setup.lock');
    const a = holdLock(path);
    assert.ok(a);
    assert.equal(JSON.parse(readFileSync(path, 'utf8')).pid, process.pid);
    assert.equal(holdLock(path), null, 'a second start in the same program');
    a.free();
    assert.ok(!existsSync(path));
    const b = holdLock(path);
    assert.ok(b);
    b.free();
    b.free(); // twice does no harm
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('another program that is alive holds it', () => {
  const dir = scratch();
  try {
    const path = join(dir, 'setup.lock');
    writeFileSync(path, JSON.stringify({ pid: process.ppid }));
    assert.equal(holdLock(path), null);
    assert.equal(JSON.parse(readFileSync(path, 'utf8')).pid, process.ppid, 'its file is not touched');
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('a holder that is gone does not block: its program ended, the PC was restarted since, the file is not a lock, or it is this program\'s own from before', () => {
  const dir = scratch();
  try {
    const path = join(dir, 'setup.lock');
    const ended = spawnSync(process.execPath, ['-e', '']).pid!;
    for (const left of [JSON.stringify({ pid: ended }), 'not json', JSON.stringify({ pid: -1 }), JSON.stringify({ pid: process.pid }), '']) {
      writeFileSync(path, left);
      const old = new Date(Date.now() - 10_000);
      utimesSync(path, old, old);
      const got = holdLock(path);
      assert.ok(got, left);
      got.free();
    }
    // written before this PC last started: whichever program has that number now is another one
    writeFileSync(path, JSON.stringify({ pid: process.ppid }));
    const before = new Date(Date.now() - (uptime() + 3600) * 1000);
    utimesSync(path, before, before);
    const got = holdLock(path);
    assert.ok(got);
    got.free();
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('a file made this very moment with nothing in it yet is another start\'s, not a leftover', () => {
  const dir = scratch();
  try {
    const path = join(dir, 'setup.lock');
    writeFileSync(path, '');
    assert.equal(holdLock(path), null);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('a folder that is not there yet is no reason to stop', () => {
  const dir = scratch();
  try {
    const got = holdLock(join(dir, 'new', 'deeper', 'setup.lock'));
    assert.ok(got);
    got.free();
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

// -- round M ----------------------------------------------------------------------------------------------------

const aged = (path: string, seconds: number) => { const at = new Date(Date.now() - seconds * 1000); utimesSync(path, at, at); };

test('M3: the holder gives a sign of life, and a lock without one for 3 minutes is left behind even when its number names a running program', async () => {
  const dir = scratch();
  const beat = TIMING.beatMs;
  TIMING.beatMs = 20;
  try {
    assert.equal(LOCK_STALE_MINUTES, 3);
    const path = join(dir, 'setup.lock');
    const a = holdLock(path);
    assert.ok(a);
    aged(path, 100);
    await new Promise((r) => setTimeout(r, 120));
    assert.ok(Date.now() - statSync(path).mtimeMs < 5000, 'touched while it is held');
    a.free();
    await new Promise((r) => setTimeout(r, 60));
    assert.ok(!existsSync(path), 'and not made again after it let go');
    // another program's number (the number of a start that is long gone, given to another program by Windows)
    writeFileSync(path, JSON.stringify({ pid: process.ppid }));
    aged(path, 100);
    assert.equal(holdLock(path), null, 'under 3 minutes: it may be busy');
    aged(path, 200);
    const b = holdLock(path);
    assert.ok(b, 'over 3 minutes without a sign: left behind');
    assert.equal(JSON.parse(readFileSync(path, 'utf8')).pid, process.pid);
    b.free();
  } finally { TIMING.beatMs = beat; rmSync(dir, { recursive: true, force: true }); }
});

test('M3: a lock left behind is taken over by one start: while another start is taking it over, it counts as held', () => {
  const dir = scratch();
  try {
    const path = join(dir, 'setup.lock');
    const ended = spawnSync(process.execPath, ['-e', '']).pid!;
    const left = JSON.stringify({ pid: ended });
    writeFileSync(path, left);
    writeFileSync(`${path}.takeover`, '');
    assert.equal(holdLock(path), null);
    assert.equal(readFileSync(path, 'utf8'), left, 'the other start deals with it');
    assert.ok(existsSync(`${path}.takeover`));
    // a take-over that never ended (a start that was cut off in that instant) does not block for ever
    aged(`${path}.takeover`, 60);
    const got = holdLock(path);
    assert.ok(got);
    assert.ok(!existsSync(`${path}.takeover`));
    got.free();
    assert.ok(!existsSync(path));
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('M3: what cannot be done counts as held, it is not an error', () => {
  const dir = scratch();
  try {
    const file = join(dir, 'a-file');
    writeFileSync(file, '');
    assert.equal(holdLock(join(file, 'inside', 'setup.lock')), null);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

// -- round N ----------------------------------------------------------------------------------------------------

test('N4: a lock that was let go at the moment of the look is made anew, never taken over: a third start\'s fresh lock is not removed', () => {
  const dir = scratch();
  try {
    const path = join(dir, 'setup.lock');
    const third = JSON.stringify({ pid: process.ppid });
    writeFileSync(path, JSON.stringify({ pid: process.ppid })); // start B holds it
    let let_go = 0;
    let thirdMade = false;
    SEAM.at = (step) => {
      // B lets go just after this start failed to make the file
      if (step === 'look' && let_go++ === 0) rmSync(path);
      // the gap of a take-over, between its look and its remove: start C makes the lock that is free
      if (step === 'remove') { writeFileSync(path, third); thirdMade = true; }
    };
    const a = holdLock(path);
    assert.equal(thirdMade, false, 'no take-over of a lock that is simply gone');
    assert.ok(a);
    assert.equal(JSON.parse(readFileSync(path, 'utf8')).pid, process.pid);
    assert.ok(!existsSync(`${path}.takeover`));
    a.free();
    assert.ok(!existsSync(path));
    // a lock that is really left behind is still taken over
    const ended = spawnSync(process.execPath, ['-e', '']).pid!;
    writeFileSync(path, JSON.stringify({ pid: ended }));
    aged(path, 10);
    let removes = 0;
    SEAM.at = (step) => { if (step === 'remove') removes += 1; };
    const b = holdLock(path);
    assert.ok(b);
    assert.equal(removes, 1);
    b.free();
  } finally { SEAM.at = undefined; rmSync(dir, { recursive: true, force: true }); }
});

test('N4: a holder whose lock was taken over leaves the new holder\'s file alone: no sign of life on it, and letting go does not remove it', async () => {
  const dir = scratch();
  const beat = TIMING.beatMs;
  TIMING.beatMs = 20;
  try {
    const path = join(dir, 'setup.lock');
    const a = holdLock(path);
    assert.ok(a);
    // another start took it over (this one showed no sign of life for 3 minutes: the PC slept)
    const theirs = JSON.stringify({ pid: process.ppid });
    writeFileSync(path, theirs);
    aged(path, 100);
    await new Promise((r) => setTimeout(r, 120));
    assert.ok(Date.now() - statSync(path).mtimeMs > 90_000, 'the first holder does not touch a file that is not its own');
    a.free();
    assert.equal(readFileSync(path, 'utf8'), theirs, 'and does not remove it');
    // a file with this program's number from another hold is not this hold's either
    rmSync(path);
    const b = holdLock(path);
    assert.ok(b);
    const other = JSON.stringify({ pid: process.pid });
    writeFileSync(path, other);
    b.free();
    assert.equal(readFileSync(path, 'utf8'), other);
  } finally { TIMING.beatMs = beat; rmSync(dir, { recursive: true, force: true }); }
});

// -- round Q ----------------------------------------------------------------------------------------------------

const busy = () => { throw Object.assign(new Error('EBUSY: resource busy or locked'), { code: 'EBUSY' }); };

test('Q6: a lock that cannot be read counts as held, whatever its age, and is not touched', () => {
  const dir = scratch();
  try {
    const path = join(dir, 'setup.lock');
    const ended = spawnSync(process.execPath, ['-e', '']).pid!;
    const left = JSON.stringify({ pid: ended });
    writeFileSync(path, left);
    SEAM.read = busy;
    for (const seconds of [10, 600]) {
      aged(path, seconds);
      assert.equal(holdLock(path), null, `${seconds} s old`);
      assert.ok(!existsSync(`${path}.takeover`));
    }
    SEAM.read = undefined;
    assert.equal(readFileSync(path, 'utf8'), left);
    // readable again: it is a lock that was left behind
    const got = holdLock(path);
    assert.ok(got);
    got.free();
  } finally { SEAM.read = undefined; rmSync(dir, { recursive: true, force: true }); }
});

test('Q6: a read that fails once does not end the holder\'s sign of life', async () => {
  const dir = scratch();
  const beat = TIMING.beatMs;
  TIMING.beatMs = 20;
  try {
    const path = join(dir, 'setup.lock');
    const a = holdLock(path);
    assert.ok(a);
    SEAM.read = busy; // another program has the file open for a moment
    await new Promise((r) => setTimeout(r, 70));
    SEAM.read = undefined;
    aged(path, 100);
    await new Promise((r) => setTimeout(r, 120));
    assert.ok(Date.now() - statSync(path).mtimeMs < 5000, 'touched again once it can be read');
    // a file that is gone, or another start's, still ends it (N4)
    a.free();
    assert.ok(!existsSync(path));
  } finally { SEAM.read = undefined; TIMING.beatMs = beat; rmSync(dir, { recursive: true, force: true }); }
});

test('Q7: each half of "a lock that is gone is never taken over" on its own: at the first look, and at the second look inside a take-over', () => {
  const dir = scratch();
  try {
    const path = join(dir, 'setup.lock');
    const third = JSON.stringify({ pid: process.ppid });
    // 1. gone at the first look: the take-over is not entered at all
    writeFileSync(path, JSON.stringify({ pid: process.ppid }));
    let once = 0;
    let entered = false;
    SEAM.at = (step) => {
      if (step === 'look' && once++ === 0) rmSync(path);
      if (step === 'takeover') entered = true;
    };
    const a = holdLock(path);
    assert.ok(a);
    assert.equal(entered, false, 'made anew, not taken over');
    a.free();
    // 2. left behind at the first look, gone at the second (its holder let go, late): made, and nothing is removed,
    //    so a lock a third start makes in that instant is not removed either
    const ended = spawnSync(process.execPath, ['-e', '']).pid!;
    writeFileSync(path, JSON.stringify({ pid: ended }));
    aged(path, 10);
    let thirdMade = false;
    SEAM.at = (step) => {
      if (step === 'takeover') rmSync(path);
      if (step === 'remove') { writeFileSync(path, third); thirdMade = true; }
    };
    const b = holdLock(path);
    assert.equal(thirdMade, false, 'no remove of a lock that is gone');
    assert.ok(b);
    assert.equal(JSON.parse(readFileSync(path, 'utf8')).pid, process.pid);
    b.free();
  } finally { SEAM.at = undefined; rmSync(dir, { recursive: true, force: true }); }
});
