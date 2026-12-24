// The command-line tool as the app's child process. No Electron here: test/child.test.js runs it with plain Node.
//
// Started by its full path with an argument array, no shell and no window. The app stops `up` by closing its
// standard input (`scrutifai up --host-app` stops as it does on Ctrl+C then): Windows has no Ctrl+C for a child
// without a console. The same happens by itself when the app ends for any reason, so nothing is left half alive.
// For that, `up` is started with `outliveApp`: without it Windows ends a child at the same moment as an app that
// is ended by force, before the child can stop anything. The app still waits for it on a normal quit.
'use strict';

const { spawn } = require('node:child_process');
const { lineSplitter, readLine } = require('./lines.js');

/** Start `file` with `args`. `on.text(line)` gets each line of words, `on.event(event)` each event for the app
 *  (the sign-in link: never pass it to a log), `on.errText(line)` each line of the error output, and
 *  `on.exit(code)` is called once at the end (-1 when the program could not be started or was ended by force).
 *  `o.input` gives it a standard input to close, `o.outliveApp` lets it go on when the app is ended by force.
 *  `o.key`: the shared value that is in `o.env` for this program. Only an event line that carries it is an event
 *  (src/lines.js). It is handed to nobody.
 *  Returns `stop()`, which asks the program to stop and returns at once. */
function startTool(file, args, o, on) {
  let ended = false;
  const end = (code) => {
    if (ended) return;
    ended = true;
    out.end();
    err.end();
    on.exit(code);
  };
  const out = lineSplitter((line) => {
    const read = readLine(line, o.key);
    if (read.kind === 'event') on.event(read.event);
    else if (read.kind === 'text') on.text(read.text);
  });
  const err = lineSplitter((line) => {
    // an event line has no business on the error output, and is still never passed on
    if (readLine(line, o.key).kind === 'text') on.errText(line);
  });
  let child;
  try {
    child = spawn(file, args, { env: o.env, cwd: o.cwd, shell: false, windowsHide: true, detached: o.outliveApp === true,
      stdio: [o.input ? 'pipe' : 'ignore', 'pipe', 'pipe'] });
  } catch (e) {
    on.errText(`could not start: ${e.message}`);
    end(-1);
    return { stop() {}, end() {}, pid: undefined };
  }
  child.stdout.setEncoding('utf8');
  child.stderr.setEncoding('utf8');
  child.stdout.on('data', (d) => out.push(d));
  child.stderr.on('data', (d) => err.push(d));
  child.on('error', (e) => { on.errText(`could not start: ${e.message}`); end(-1); });
  child.on('close', (code) => end(code ?? -1));
  // the pipe can break when the program ends first: that is not an error of the app
  if (child.stdin) child.stdin.on('error', () => {});
  return {
    pid: child.pid,
    stop() {
      if (ended || !child.stdin || child.stdin.destroyed || child.stdin.writableEnded) return;
      try { child.stdin.end('stop\n'); } catch { /* it has ended already */ }
    },
    /** End it by force. Only for a short command that takes too long (`open`), never for `up`. */
    end() { if (!ended) child.kill(); },
  };
}

/** Run `scrutifai open --host-app` to the end and give the fresh sign-in link it writes, or null when it writes
 *  none (ScrutifAI is not running). Its words go to `on.text`. */
function freshLink(file, args, o, on = {}) {
  return new Promise((resolve) => {
    let url = null;
    const tool = startTool(file, args, { env: o.env, cwd: o.cwd, input: false, key: o.key }, {
      text: (line) => on.text?.(line),
      errText: (line) => on.text?.(line),
      event: (event) => { if (event.event === 'open') url = event.url; },
      exit: (code) => { clearTimeout(timer); resolve(code === 0 ? url : null); },
    });
    const timer = setTimeout(() => tool.end(), o.timeoutMs ?? 30_000);
  });
}

module.exports = { startTool, freshLink };
