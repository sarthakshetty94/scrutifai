// A lock file that one start holds while it sets ScrutifAI up on this PC (the settings with their secrets, the
// certificate and the programs of the computers): a second start within the same seconds waits its turn and does not
// make secrets or a certificate of its own.
//
// The file holds the holder's process number, and the holder touches it every half minute while it holds it. It
// never blocks for ever. A file counts as left behind, and is taken over, when its program has ended, when it was
// written before this PC last started, or when it showed no sign of life for LOCK_STALE_MINUTES (the holder was
// ended without letting go, and Windows gave its number to another program).
//
// One start takes a left-behind lock over: it first makes a second file, `<lock>.takeover`, which only one start
// can make, looks at the lock again and only then replaces it. A start that cannot make that file, or meets any
// error, counts the lock as held. Nothing here throws.
//
// A lock that is simply gone (its holder let go a moment ago) is never taken over: it is made anew, and only one
// start can make it. A holder touches and removes the file only while the file is still its own: after a take-over
// (its PC slept through LOCK_STALE_MINUTES in the middle of a set-up) it leaves the new holder's file alone.
import { randomBytes } from 'node:crypto';
import { mkdirSync, openSync, closeSync, readFileSync, rmSync, statSync, utimesSync, writeSync } from 'node:fs';
import { uptime } from 'node:os';
import { dirname } from 'node:path';

/** After this long without a sign of life a lock is left behind, whatever program has its number now. */
export const LOCK_STALE_MINUTES = 3;
/** How often the holder touches its file. A take-over that is older than `takeoverMs` was cut off. */
export const TIMING = { beatMs: 30_000, takeoverMs: 30_000 };

const HELD = new Set<string>(); // by this program

function alive(pid: number): boolean {
  try { process.kill(pid, 0); return true; } catch (e) { return (e as NodeJS.ErrnoException).code === 'EPERM'; }
}

/** The file as it stands: `held` by a program that still runs, `left` behind by one that is gone, or `gone` (no
 *  file: the holder let go). What cannot be looked at or read counts as held, at any age: only a file that was read
 *  can be called left behind. */
function look(path: string): 'held' | 'left' | 'gone' {
  try {
    let age: number;
    try { age = Date.now() - statSync(path).mtimeMs; } catch (e) { return (e as NodeJS.ErrnoException).code === 'ENOENT' ? 'gone' : 'held'; }
    let text: string;
    try { text = read(path); } catch (e) { return (e as NodeJS.ErrnoException).code === 'ENOENT' ? 'gone' : 'held'; }
    let pid: number;
    try { pid = Number((JSON.parse(text) as { pid?: unknown }).pid); } catch {
      // No number in it: a start that made the file this very moment and has not written yet, or a file left behind.
      return age < 2000 ? 'held' : 'left';
    }
    const live = (() => {
      if (!Number.isInteger(pid) || pid <= 0) return false;
      if (pid === process.pid) return HELD.has(path); // this program's number, but not its lock: an earlier program had it
      if (age > uptime() * 1000) return false; // written before this PC last started
      if (age > LOCK_STALE_MINUTES * 60_000) return false; // no sign of life: its holder is gone
      return alive(pid);
    })();
    return live ? 'held' : 'left';
  } catch { return 'held'; }
}

/** Make the file, only when it is not there ('wx'): two starts at the same moment cannot both make it. */
function make(path: string, text: string): boolean {
  let fd: number;
  try { fd = openSync(path, 'wx'); } catch { return false; }
  try { writeSync(fd, text); } catch { /* the file is ours all the same */ } finally { closeSync(fd); }
  return true;
}

/** `mine`: the text this hold wrote. The file is this hold's only while it still has that text. */
function holder(path: string, mine: string): { free: () => void } {
  HELD.add(path);
  // `unknown`: the file could not be read this time (another program had it open). That says nothing about whose it is.
  const whose = (): 'mine' | 'other' | 'gone' | 'unknown' => {
    try { return read(path) === mine ? 'mine' : 'other'; } catch (e) { return (e as NodeJS.ErrnoException).code === 'ENOENT' ? 'gone' : 'unknown'; }
  };
  const beat = setInterval(() => {
    const file = whose();
    // taken over, or gone: another start's file gets no sign of life from here, and the beat ends for good
    if (file === 'other' || file === 'gone') { clearInterval(beat); return; }
    if (file === 'unknown') return; // not touched this time, tried again at the next beat
    const now = new Date();
    try { utimesSync(path, now, now); } catch { /* gone */ }
  }, TIMING.beatMs);
  beat.unref();
  let freed = false;
  return { free: () => {
    if (freed) return;
    freed = true;
    clearInterval(beat);
    HELD.delete(path);
    if (whose() !== 'mine') return; // another start holds the lock now, or it cannot be told: the file stays
    try { rmSync(path, { force: true }); } catch { /* left behind: the next start takes it over */ }
  } };
}

/** For tests: called at the two moments another start can come in between. */
export const SEAM: { at?: (step: 'look' | 'takeover' | 'remove') => void; read?: (path: string) => string } = {};
const read = (path: string): string => (SEAM.read ? SEAM.read(path) : readFileSync(path, 'utf8'));

/** Take the lock. null: another start holds it. `free` lets go (calling it twice does no harm). */
export function holdLock(path: string): { free: () => void } | null {
  // The number is for the next start to check. The second value makes the text this hold's own.
  const mine = JSON.stringify({ pid: process.pid, hold: randomBytes(8).toString('hex') });
  try {
    mkdirSync(dirname(path), { recursive: true });
    let left = false;
    for (let n = 0; n < 3 && !left; n++) {
      if (make(path, mine)) return holder(path, mine);
      SEAM.at?.('look');
      const now = look(path);
      if (now === 'held') return null;
      left = now === 'left';
      // gone: the holder let go between the two lines above. Made anew at the next round, never taken over.
    }
    if (!left) return null; // made and let go three times in a row by others: it is busy
    // Left behind. One start takes it over.
    SEAM.at?.('takeover');
    const taking = `${path}.takeover`;
    if (!make(taking, '')) {
      // Another start is taking it over now, unless that file itself was left by a start cut off in that instant.
      if (Date.now() - statSync(taking).mtimeMs < TIMING.takeoverMs) return null;
      rmSync(taking, { force: true });
      if (!make(taking, '')) return null;
    }
    try {
      // Looked at again: a start that took it over a moment ago holds a fresh lock under the same name.
      const now = look(path);
      if (now === 'held') return null;
      if (now === 'left') { SEAM.at?.('remove'); rmSync(path, { force: true }); }
      return make(path, mine) ? holder(path, mine) : null;
    } finally { rmSync(taking, { force: true }); }
  } catch { return null; }
}
