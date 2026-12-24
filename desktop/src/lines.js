// What the app does with the lines `scrutifai up --host-app` writes. No Electron here: test/lines.test.js runs it
// with plain Node.
//
// One kind of line is not for people: `{"event":"open","url":"<the sign-in link>","key":"<the shared value>"}`. The
// link signs in whoever has it, so a line that starts with `{"event":` is never shown and never written to the log,
// whatever else is in it.
//
// The shared value: `up` also prints text it did not write itself (Docker's last lines, a server's error). So the
// app puts a random value in the environment of the command it starts (src/setup.js), the command gives it back in
// its event line, and an event line without it is dropped. The value is never shown and never written to the log.
'use strict';

const EVENT_START = '{"event":';
const MAX_LINE = 2000;

/** Cuts a stream of text into lines. `push` takes a chunk as it arrives, `end` gives the last line when the stream
 *  closes without a line break. A line longer than `MAX_LINE` characters is cut there. */
function lineSplitter(onLine) {
  let rest = '';
  const emit = (line) => { onLine(line.replace(/\r$/, '').slice(0, MAX_LINE)); };
  return {
    push(chunk) {
      rest += String(chunk);
      let at = rest.indexOf('\n');
      while (at !== -1) {
        emit(rest.slice(0, at));
        rest = rest.slice(at + 1);
        at = rest.indexOf('\n');
      }
      // a line that never ends must not fill the memory: keep what a line may hold and a little more
      if (rest.length > MAX_LINE * 4) rest = rest.slice(0, MAX_LINE * 4);
    },
    end() {
      if (rest) emit(rest);
      rest = '';
    },
  };
}

/** True for a line that is an event for the app, not words for a person. */
function isEventLine(line) {
  return typeof line === 'string' && line.trimStart().startsWith(EVENT_START);
}

/** One line of the child's standard output. `key`: the shared value the app gave this child.
 *  - `{ kind: 'event', event }` for an event line the app understands (only `open` today) that carries `key`,
 *  - `{ kind: 'hidden' }` for an event line it does not understand, or one without `key` (still never shown, never
 *    logged). An app that has no value takes no event line at all,
 *  - `{ kind: 'text', text }` for everything else. */
function readLine(line, key) {
  if (!isEventLine(line)) return { kind: 'text', text: line };
  let value;
  try { value = JSON.parse(line); } catch { return { kind: 'hidden' }; }
  if (typeof key !== 'string' || !key || !value || value.key !== key) return { kind: 'hidden' };
  if (value.event === 'open' && typeof value.url === 'string') {
    return { kind: 'event', event: { event: 'open', url: value.url, attached: value.attached === true } };
  }
  return { kind: 'hidden' };
}

/** A second guard for the log and the screen: should a sign-in link ever be in an ordinary line, its code is taken
 *  out. The same for anything else that is named like a secret in an address. */
function redact(text) {
  return String(text)
    .replace(/(\/auth\/local\?code=)[^\s"'&]+/gi, '$1[hidden]')
    .replace(/([?&](?:code|token|access_token)=)[^\s"'&]+/gi, '$1[hidden]');
}

/** A line of `up` as the start screen shows it: as it was written, without control characters and without a secret.
 *  `up --host-app` writes for the app (its sentences name the app's buttons, never a terminal command), so nothing
 *  is reworded here. Returns null for an empty line, which the screen leaves out. */
function forScreen(text) {
  const line = redact(text).replace(/[\u0000-\u0008\u000b-\u001f\u007f-\u009f]/g, '').trimEnd();
  return line.trim() ? line : null;
}

// The two sentences of `up` (cli/src/local.ts dockerReady) that mean Docker is the reason. test/lines.test.js reads
// that file and fails when one of them is no longer in it.
const DOCKER_MISSING = 'Docker is not installed on this PC.';
const DOCKER_STOPPED = 'Docker is installed, but it is not running.';
// The whole line `up` writes after it started a Docker Desktop that was not running and Docker answers
// (cli/src/docker_desktop.ts): Docker is no longer the reason for anything that follows.
const DOCKER_RUNNING = 'Docker is running.';

/** 'missing', 'stopped' or null: what a line of `up` says about Docker. */
function dockerProblem(text) {
  if (typeof text !== 'string') return null;
  if (text.includes(DOCKER_MISSING)) return 'missing';
  if (text.includes(DOCKER_STOPPED)) return 'stopped';
  return null;
}

/** True for the line of `up` that says Docker answers again. */
function dockerIsBack(text) {
  return typeof text === 'string' && text.trim() === DOCKER_RUNNING;
}

module.exports = { lineSplitter, isEventLine, readLine, redact, forScreen, dockerProblem, dockerIsBack, DOCKER_MISSING, DOCKER_STOPPED, DOCKER_RUNNING, MAX_LINE };
