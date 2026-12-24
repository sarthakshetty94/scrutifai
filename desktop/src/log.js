// The app's log: ~/.scrutifai/local/app.log. It holds the lines of `scrutifai up` and the app's own notes, so a
// start that failed can be looked at afterwards. No Electron here: test/log.test.js runs it with plain Node.
//
// It never holds a sign-in link: event lines are not passed to it (main.js), `write` refuses one that is, and
// `redact` takes the code out of any link in an ordinary line. It is kept to a few hundred kB: when it grows past
// MAX_BYTES, only the newest KEEP_BYTES stay.
'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { isEventLine, redact } = require('./lines.js');

const MAX_BYTES = 300 * 1024;
const KEEP_BYTES = 150 * 1024;

/** A log at `file`. `write(text)` adds one line with the time in front. A log that cannot be written never stops
 *  the app. */
function openLog(file, o = {}) {
  const max = o.maxBytes ?? MAX_BYTES;
  const keep = o.keepBytes ?? KEEP_BYTES;
  const now = o.now ?? (() => new Date());
  let size = -1; // not known yet

  const trim = () => {
    const all = fs.readFileSync(file);
    let tail = all.subarray(all.length - keep);
    const lineEnd = tail.indexOf(0x0a); // start at a whole line
    if (lineEnd !== -1) tail = tail.subarray(lineEnd + 1);
    fs.writeFileSync(file, tail, { mode: 0o600 });
    size = tail.length;
  };

  return {
    file,
    write(text) {
      if (isEventLine(text)) return;
      const line = `${now().toISOString()} ${redact(text).replace(/[\r\n]+/g, ' ')}\n`;
      try {
        if (size < 0) {
          fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
          try { size = fs.statSync(file).size; } catch { size = 0; }
        }
        fs.appendFileSync(file, line, { encoding: 'utf8', mode: 0o600 });
        size += Buffer.byteLength(line);
        if (size > max) trim();
      } catch { /* a log that cannot be written: the app goes on */ }
    },
  };
}

module.exports = { openLog, MAX_BYTES, KEEP_BYTES };
