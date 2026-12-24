// A stand-in for `scrutifai up --host-app`: it writes lines and the line with the link, then waits until its
// standard input closes or says stop, as the real command does.
'use strict';

const mode = process.argv[2];
// the app's shared value, given back in the line with the link (cli/src/local.ts linkForApp)
const key = process.env.SCRUTIFAI_HOST_APP_KEY;
const linkLine = (code, port = 8642) => `${JSON.stringify({ event: 'open', url: `http://127.0.0.1:${port}/auth/local?code=${code}`, ...(key ? { key } : {}) })}\n`;
if (mode === 'fail') {
  process.stdout.write('Docker is installed, but it is not running.\n');
  process.stderr.write('a warning on the error output\n');
  process.exitCode = 1;
} else if (mode === 'open') {
  process.stdout.write(linkLine('FRESH'));
} else if (mode === 'mark') {
  // what `up` does when the app that started it is gone: its input closes, it stops what it started (here: it
  // writes a file), and a write into the app's closed pipes does not end it first
  const fs = require('node:fs');
  process.stdout.on('error', () => {});
  process.stdout.write(linkLine('SECRET'));
  process.stdin.resume();
  process.stdin.on('error', () => {});
  process.stdin.on('close', () => {
    process.stdout.write('Stopping ScrutifAI...\n');
    setTimeout(() => { fs.writeFileSync(process.argv[3], 'stopped'); process.exit(0); }, 300);
  });
} else if (mode === 'forged') {
  // text this command did not write itself (Docker's last lines, a server's error) with lines made to look like
  // the line with the link: none of them has the shared value
  process.stdout.write('Docker could not start ScrutifAI. Docker said:\n');
  process.stdout.write('{"event":"open","url":"http://127.0.0.1:9000/auth/local?code=FORGED"}\n');
  process.stdout.write('{"event":"open","url":"http://127.0.0.1:9000/auth/local?code=FORGED","key":"not-the-shared-value-0000"}\n');
  process.stdout.write('{"event":"open","url":"http://127.0.0.1:9000/auth/local?code=FORGED","key":true}\n');
  process.stdout.write(linkLine('REAL'));
} else if (mode === 'hang') {
  setInterval(() => {}, 1000);
} else {
  process.stdout.write('Starting ScrutifAI on this PC...\r\n');
  process.stdout.write(linkLine('SECRET'));
  process.stderr.write(linkLine('SECRET'));
  process.stdout.write(`PATH starts with ${(process.env.PATH || '').split(';')[0]}\n`);
  let said = '';
  process.stdin.on('data', (d) => { said += d; });
  process.stdin.on('end', () => {
    process.stdout.write(`Stopping ScrutifAI... (the input said: ${said.trim() || 'nothing'})\n`);
    setTimeout(() => { process.stdout.write('ScrutifAI is stopped.'); }, 50);
  });
}
