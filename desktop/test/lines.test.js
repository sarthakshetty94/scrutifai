// The line reader (src/lines.js): what is an event for the app, what is shown, what is never shown or logged.
'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { lineSplitter, isEventLine, readLine, redact, forScreen, dockerProblem, dockerIsBack, DOCKER_MISSING, DOCKER_STOPPED, DOCKER_RUNNING, MAX_LINE } = require('../src/lines.js');

const LINK = 'http://127.0.0.1:8642/auth/local?code=1766500000.0123456789abcdef0123456789abcdef.aa11';
const KEY = 'test-shared-value-0123456789abcdef';

function collect() {
  const lines = [];
  return { lines, splitter: lineSplitter((l) => lines.push(l)) };
}

test('the splitter gives whole lines, whatever the pieces they arrive in', () => {
  const { lines, splitter } = collect();
  splitter.push('Starting Scr');
  assert.deepEqual(lines, []);
  splitter.push('utifAI on this PC...\r\n\r\nScrutifAI is run');
  assert.deepEqual(lines, ['Starting ScrutifAI on this PC...', '']);
  splitter.push('ning on this PC.\nlast, no line break');
  assert.deepEqual(lines, ['Starting ScrutifAI on this PC...', '', 'ScrutifAI is running on this PC.']);
  splitter.end();
  assert.equal(lines[3], 'last, no line break');
  splitter.end();
  assert.equal(lines.length, 4, 'the end gives the last line once');
});

test('the splitter cuts a line that is too long, and a line that never ends does not grow without end', () => {
  const { lines, splitter } = collect();
  for (let n = 0; n < 50; n++) splitter.push('x'.repeat(1000));
  splitter.push('\nnext\n');
  assert.equal(lines[0].length, MAX_LINE);
  assert.equal(lines[1], 'next');
});

test('the line with the sign-in link is an event, not text', () => {
  const read = readLine(`{"event":"open","url":"${LINK}","key":"${KEY}"}`, KEY);
  assert.deepEqual(read, { kind: 'event', event: { event: 'open', url: LINK, attached: false } }, 'the shared value is not passed on');
  const attached = readLine(`{"event":"open","url":"${LINK}","attached":true,"key":"${KEY}"}`, KEY);
  assert.equal(attached.event.attached, true);
});

test('an event line is the tool\'s own only with the app\'s shared value: without it, or with another, it is dropped and never shown', () => {
  for (const line of [
    `{"event":"open","url":"${LINK}"}`,
    `{"event":"open","url":"${LINK}","key":"another-value-0123456789abcdef00"}`,
    `{"event":"open","url":"${LINK}","key":"${KEY}x"}`,
    `{"event":"open","url":"${LINK}","key":["${KEY}"]}`,
    `{"event":"open","url":"${LINK}","key":true}`,
    `{"event":"open","url":"${LINK}","key":null}`,
  ]) assert.deepEqual(readLine(line, KEY), { kind: 'hidden' }, line.slice(-40));
  // an app that has no value takes no line at all, also not one that names an empty or missing value
  for (const none of [undefined, '', null, true]) {
    assert.deepEqual(readLine(`{"event":"open","url":"${LINK}"}`, none), { kind: 'hidden' });
    assert.deepEqual(readLine(`{"event":"open","url":"${LINK}","key":""}`, none), { kind: 'hidden' });
    assert.deepEqual(readLine(`{"event":"open","url":"${LINK}","key":"${KEY}"}`, none), { kind: 'hidden' });
  }
});

test('every line that starts with {"event": is kept from the screen and the log, also one the app does not understand', () => {
  for (const line of [
    `{"event":"open","url":"${LINK}"`, // cut short: not JSON
    `{"event":"later","url":"${LINK}"}`, // an event of a newer tool
    '{"event":"open","url":42}',
    `  {"event":"open","url":"${LINK}"}`, // spaces in front
    `{"event":"open","url":"${LINK}"} and more`,
  ]) {
    assert.equal(isEventLine(line), true, line.slice(0, 20));
    const read = readLine(line, KEY);
    assert.notEqual(read.kind, 'text', line.slice(0, 20));
    assert.ok(read.kind === 'hidden' || read.event.url === LINK);
  }
});

test('ordinary lines are text', () => {
  assert.deepEqual(readLine('ScrutifAI is running on this PC.'), { kind: 'text', text: 'ScrutifAI is running on this PC.' });
  assert.deepEqual(readLine('{"Service":"server"}'), { kind: 'text', text: '{"Service":"server"}' });
  assert.equal(isEventLine(''), false);
  assert.equal(isEventLine(undefined), false);
});

test('redact takes the code out of a sign-in link in an ordinary line', () => {
  const said = redact(`Opening it in your browser: ${LINK}`);
  assert.ok(!said.includes('1766500000') && !said.includes('aa11'), said);
  assert.equal(said, 'Opening it in your browser: http://127.0.0.1:8642/auth/local?code=[hidden]');
  assert.equal(redact('http://x.test/a?b=1&token=SECRET&c=2'), 'http://x.test/a?b=1&token=[hidden]&c=2');
  assert.equal(redact('This PC can run 4 computers at once.'), 'This PC can run 4 computers at once.');
});

test('the start screen shows a line as the tool wrote it: only an empty line, control characters and a secret are taken out', () => {
  // `up --host-app` writes for the app: its sentences name the app's own buttons, so nothing is rewritten here
  for (const said of [
    'Then press Try again.',
    'Your saved files and settings are kept.',
    'Saving the files of 2 computers...',
    'Making a certificate for this PC. Your computers need it to reach the internet.',
    'Your computers get the basic programs for now. To add more, open Programs in ScrutifAI.',
    'Setting up your computers. This is done once and takes a few minutes.',
    'Setting up 2 programs for your computers, about 2.0 GB on your disk. This is done once. It downloads a lot and can take a long time.',
    'Getting Blender, 1 of 2',
    'Getting Blender, 1 of 2 Still working: 5 minutes on this step.',
    'Finishing up.',
    'Your computers have the basic programs.',
    'The starting set of programs for your computers (scrutifai-desktop-base:dev) is not on this PC yet.',
    'Downloading it is not available in this early version. Build it first: see "Build the images" in docs/install.md.',
  ]) assert.equal(forScreen(said), said);
  assert.equal(forScreen(''), null);
  assert.equal(forScreen('   '), null);
  assert.equal(forScreen('a\u0007b\u001b[31mc'), 'ab[31mc');
  assert.ok(!forScreen(`see ${LINK}`).includes('aa11'));
});

test('the two sentences of up that mean Docker is the reason', () => {
  assert.equal(dockerProblem('ScrutifAI runs its computers in Docker, and Docker is not installed on this PC.'), 'missing');
  assert.equal(dockerProblem('Docker is installed, but it is not running.'), 'stopped');
  assert.equal(dockerProblem('Docker could not start ScrutifAI. Docker said:'), null);
  assert.equal(dockerProblem(undefined), null);
});

test('the command-line tool still writes the sentences and the JSON line this app reads', () => {
  const local = fs.readFileSync(path.join(__dirname, '..', '..', 'cli', 'src', 'local.ts'), 'utf8');
  assert.ok(local.includes(DOCKER_MISSING), 'the sentence for Docker not installed');
  assert.ok(local.includes(DOCKER_STOPPED), 'the sentence for Docker not running');
  assert.ok(local.includes("const APP_AGAIN = 'press Try again';"), 'in the app its sentences name the button Try again');
  // Docker Desktop on Windows: started by the tool, and installed from the app's button (cli/src/docker_desktop.ts)
  const desktop = fs.readFileSync(path.join(__dirname, '..', '..', 'cli', 'src', 'docker_desktop.ts'), 'utf8');
  assert.ok(desktop.includes(`running: '${DOCKER_RUNNING}',`), 'the sentence for Docker that was started and answers');
  assert.equal(dockerIsBack(DOCKER_RUNNING), true);
  for (const other of ['Docker is running, but its Compose part is missing.', 'Docker is installed, but it is not running.', '', undefined]) assert.equal(dockerIsBack(other), false);
  // the words of the app's buttons, as the tool names them, are the words on the buttons
  const html = fs.readFileSync(path.join(__dirname, '..', 'src', 'start', 'start.html'), 'utf8');
  assert.ok(desktop.includes("appButtons: 'Press Install Docker Desktop. Or install it yourself, then press Check again.',"));
  assert.ok(desktop.includes("appAgain: 'Then press Check again.',"));
  assert.ok(html.includes('<button id="install" type="button" class="primary" hidden>Install Docker Desktop</button>'));
  const state = fs.readFileSync(path.join(__dirname, '..', 'src', 'state.js'), 'utf8');
  assert.ok(state.includes("retryLabel: 'Check again'"));
  // the command the button runs is one the tool has
  const commands = fs.readFileSync(path.join(__dirname, '..', '..', 'cli', 'src', 'index.ts'), 'utf8');
  assert.ok(commands.includes("case 'install-docker':"));
  // the lines of a first start, as the tests of the start screen use them
  const image = fs.readFileSync(path.join(__dirname, '..', '..', 'cli', 'src', 'image.ts'), 'utf8');
  for (const said of [
    'Your computers get the basic programs for now. To add more, open Programs in ScrutifAI.',
    'Setting up your computers. This is done once and takes a few minutes.',
    'Finishing up.',
    'Your computers have the basic programs.',
    'is not on this PC yet.',
    'Downloading it is not available in this early version. Build it first: see "Build the images" in docs/install.md.',
    'The programs for your computers could not be set up. Docker said:',
  ]) assert.ok(image.includes(said), said);
  assert.ok(local.includes('Making a certificate for this PC. Your computers need it to reach the internet.'));
  assert.ok(local.includes("{ event: 'open', url: link, ...key }"), 'the line with the link starts with {"event": and ends with the shared value');
  // the name of the shared value is the same on both sides, and no program the tool starts gets it
  const { KEY_NAME } = require('../src/setup.js');
  assert.equal(KEY_NAME, 'SCRUTIFAI_HOST_APP_KEY');
  assert.ok(local.includes(`ctx.env.${KEY_NAME}`));
  assert.ok(fs.readFileSync(path.join(__dirname, '..', '..', 'cli', 'src', 'env.ts'), 'utf8').includes(`${KEY_NAME}: _key`));
  const index = fs.readFileSync(path.join(__dirname, '..', '..', 'cli', 'src', 'index.ts'), 'utf8');
  assert.ok(index.includes("'host-app'"));
  assert.ok(index.includes("line.trim() === 'stop'"));
});
