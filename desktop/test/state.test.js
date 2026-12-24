// From "starting" to "running" to "stopping" (src/state.js), and what the start screen says.
'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { initialState, step, screenOf, MAX_LINES, SHOWN_LINES } = require('../src/state.js');

const LINK = 'http://127.0.0.1:8642/auth/local?code=1.2.3';
const types = (r) => r.effects.map((e) => e.type);
/** Feed the events one after another. */
function after(...events) {
  let state = initialState();
  let last = { state, effects: [] };
  for (const event of events) { last = step(state, event); state = last.state; }
  return last;
}
const line = (text) => ({ type: 'line', text });

test('a normal start: lines, then the link loads the app', () => {
  let r = after(line('Starting ScrutifAI on this PC...'), line(''), line('ScrutifAI is running on this PC.'));
  assert.equal(r.state.phase, 'starting');
  assert.deepEqual(r.state.lines, ['Starting ScrutifAI on this PC...', 'ScrutifAI is running on this PC.']);
  assert.deepEqual(r.effects, []);
  r = step(r.state, { type: 'open', url: LINK });
  assert.equal(r.state.phase, 'running');
  assert.equal(r.state.origin, 'http://127.0.0.1:8642');
  assert.equal(r.state.attached, false);
  assert.deepEqual(r.effects, [{ type: 'load', url: LINK }]);
});

test('a link that is not an address of this PC is never loaded', () => {
  for (const url of ['https://example.com/auth/local?code=1', 'file:///C:/x.html', 'javascript:alert(1)', undefined,
    // an address of this PC that is not the sign-in link (R8-6): another port's page would become "the install"
    'http://127.0.0.1:9000/', 'http://127.0.0.1:8642/', 'http://127.0.0.1:8642/auth/local', 'http://127.0.0.1:8642/teams?code=1']) {
    const r = after({ type: 'open', url });
    assert.equal(r.state.phase, 'starting');
    assert.deepEqual(r.effects, []);
  }
});

test('Quit while it runs: the start screen, the child is asked to stop, and the app closes only when it has ended', () => {
  let r = after({ type: 'open', url: LINK }, { type: 'quit' });
  assert.equal(r.state.phase, 'stopping');
  assert.deepEqual(types(r), ['start-screen', 'stop-child']);
  assert.equal(screenOf(r.state).title, 'Stopping ScrutifAI. Running computers save their files first.');
  // the lines of the stop are shown while it waits
  r = step(r.state, line('Saving the files of 2 computers...'));
  assert.deepEqual(r.effects, []);
  assert.equal(screenOf(r.state).lines.at(-1), 'Saving the files of 2 computers...');
  // a second Quit changes nothing and asks nothing twice
  r = step(r.state, { type: 'quit' });
  assert.equal(r.state.phase, 'stopping');
  assert.deepEqual(types(r), ['start-screen']);
  r = step(r.state, { type: 'exit', code: 0 });
  assert.equal(r.state.phase, 'stopped');
  assert.deepEqual(types(r), ['exit-app']);
});

test('Quit during the start: the same, the start is never cut short', () => {
  let r = after(line('Starting ScrutifAI on this PC...'), { type: 'quit' });
  assert.equal(r.state.phase, 'stopping');
  assert.deepEqual(types(r), ['start-screen', 'stop-child']);
  // a link that still comes is not loaded
  r = step(r.state, { type: 'open', url: LINK });
  assert.deepEqual(r.effects, []);
  assert.equal(r.state.phase, 'stopping');
  r = step(r.state, { type: 'exit', code: 0 });
  assert.deepEqual(types(r), ['exit-app']);
});

test('ScrutifAI already runs from a terminal: the app shows it, and Quit only closes the app', () => {
  let r = after(line('ScrutifAI is already running on this PC.'), { type: 'open', url: LINK, attached: true });
  assert.equal(r.state.phase, 'running');
  assert.equal(r.state.attached, true);
  assert.deepEqual(types(r), ['load']);
  // the command ends at once: that is not a failure
  r = step(r.state, { type: 'exit', code: 0 });
  assert.equal(r.state.phase, 'running');
  assert.deepEqual(r.effects, []);
  r = step(r.state, { type: 'quit' });
  assert.equal(r.state.phase, 'stopped');
  assert.deepEqual(types(r), ['exit-app'], 'nothing is asked to stop');
});

// what `up --host-app` writes on a PC without Docker (cli/src/docker_desktop.ts SAY.what and SAY.appButtons)
const NO_DOCKER = [
  'ScrutifAI runs its computers in Docker, and Docker is not installed on this PC.',
  "Docker Desktop is the program that runs ScrutifAI's computers on this PC. It comes from Docker, not from ScrutifAI, and it has its own terms.",
  'Docker lets you use it without paying for personal use, for education, for open source projects that are not commercial, and in a business with fewer than 250 employees and less than 10 million US dollars of revenue a year. A larger company or a government body needs a paid Docker plan.',
  "ScrutifAI can get it for you with Windows' own install tool. Docker's installer then opens and asks its own questions. You read and accept Docker's terms yourself, in Docker Desktop.",
  'Press Install Docker Desktop. Or install it yourself, then press Check again.',
];
const noDocker = () => after(...NO_DOCKER.map(line), { type: 'exit', code: 1 });

test('Docker is not installed: the start screen shows the explanation, with Install Docker Desktop, Check again and Quit', () => {
  const r = noDocker();
  assert.equal(r.state.phase, 'failed');
  assert.equal(r.state.docker, 'missing');
  assert.deepEqual(types(r), ['start-screen']);
  const screen = screenOf(r.state);
  assert.equal(screen.title, 'ScrutifAI needs Docker');
  assert.equal(screen.note, 'Docker is not installed on this PC. Press Install Docker Desktop, or install it yourself. Then press Check again.');
  assert.equal(screen.install, true);
  assert.equal(screen.retryLabel, 'Check again');
  // the button that only opened Docker's page is not shown beside it
  assert.deepEqual(screen.buttons, { docker: false, retry: true, quit: true, close: false });
  assert.equal(screen.busy, false);
  // the whole explanation is on the screen: what it is and whose terms, who may use it without paying, who accepts
  assert.deepEqual(screen.lines, NO_DOCKER);
  assert.ok(!screen.lines.join('\n').includes('npx'));
});

test('Install Docker Desktop: the install runs, its lines show, and when it is done the screen says what is left with Check again', () => {
  let r = noDocker();
  r = step(r.state, { type: 'install-docker' });
  assert.deepEqual(r.effects, [{ type: 'install-docker' }]);
  assert.equal(r.state.phase, 'failed', 'nothing of ScrutifAI runs: closing the window is still Quit');
  let screen = screenOf(r.state);
  assert.equal(screen.title, 'Installing Docker Desktop');
  assert.match(screen.note, /Docker's installer opens: follow its steps\. Windows may ask you to allow it\./);
  assert.equal(screen.busy, true);
  assert.equal(screen.install, false);
  assert.deepEqual(screen.buttons, { docker: false, retry: false, quit: true, close: false });
  // a second press, or Check again, while it runs: nothing
  assert.deepEqual(step(r.state, { type: 'install-docker' }), { state: r.state, effects: [] });
  assert.deepEqual(step(r.state, { type: 'retry' }), { state: r.state, effects: [] });
  r = step(r.state, line('Downloaded 50%'));
  assert.equal(screenOf(r.state).lines.at(-1), 'Downloaded 50%');
  for (const text of ["Docker's installer has finished. What is left for you:", '  2. Start Docker Desktop from the Start menu.',
    "  3. Read Docker's terms there and accept them yourself. ScrutifAI does not accept them for you.", 'Then press Check again.']) r = step(r.state, line(text));
  r = step(r.state, { type: 'install-exit', code: 0 });
  assert.deepEqual(types(r), ['start-screen']);
  screen = screenOf(r.state);
  assert.equal(screen.title, 'Now start Docker Desktop');
  assert.equal(screen.note, 'The lines below say what is left for you. Then press Check again.');
  assert.equal(screen.busy, false);
  assert.equal(screen.install, false);
  assert.equal(screen.retryLabel, 'Check again');
  assert.deepEqual(screen.buttons, { docker: false, retry: true, quit: true, close: false });
  assert.equal(screen.lines.at(-1), 'Then press Check again.');
  // Check again starts ScrutifAI from the beginning
  r = step(r.state, { type: 'retry' });
  assert.deepEqual(types(r), ['spawn']);
  assert.deepEqual([r.state.phase, r.state.docker, r.state.installing, r.state.installed, r.state.lines], ['starting', null, false, false, []]);
});

test('an install that did not go through: the lines say why, and Install Docker Desktop is offered again', () => {
  let r = step(noDocker().state, { type: 'install-docker' });
  r = step(r.state, line('Docker Desktop was not installed. Windows said:'));
  r = step(r.state, { type: 'install-exit', code: 1 });
  const screen = screenOf(r.state);
  assert.equal(screen.title, 'ScrutifAI needs Docker');
  assert.equal(screen.install, true);
  assert.equal(screen.busy, false);
  assert.equal(screen.lines.at(-1), 'Docker Desktop was not installed. Windows said:');
  assert.deepEqual(types(step(r.state, { type: 'install-docker' })), ['install-docker']);
});

test('Install Docker Desktop does nothing where it is not offered, and Quit during an install closes the app', () => {
  // while starting, while running, after another failure, with Docker only stopped
  for (const state of [
    initialState(),
    after({ type: 'open', url: LINK }).state,
    after(line('Port 8642 is already in use on this PC.'), { type: 'exit', code: 1 }).state,
    after(line('Docker is installed, but it is not running.'), { type: 'exit', code: 1 }).state,
  ]) assert.deepEqual(step(state, { type: 'install-docker' }), { state, effects: [] });
  // the end of an install nobody started
  const idle = noDocker().state;
  assert.deepEqual(step(idle, { type: 'install-exit', code: 0 }), { state: idle, effects: [] });
  const r = step(step(idle, { type: 'install-docker' }).state, { type: 'quit' });
  assert.equal(r.state.phase, 'stopped');
  assert.deepEqual(types(r), ['exit-app']);
});

test('Docker is not running: the start screen says to start it', () => {
  const r = after(line('Docker is installed, but it is not running.'), line('Start Docker Desktop and wait until it says it is running.'), { type: 'exit', code: 1 });
  const screen = screenOf(r.state);
  assert.equal(screen.title, 'Docker is not running');
  assert.deepEqual(screen.buttons, { docker: true, retry: true, quit: true, close: false });
  assert.equal(screen.install, false);
  assert.equal(screen.retryLabel, 'Try again');
});

test('Docker was not running and the tool started it: the start goes on, and a later failure is not blamed on Docker', () => {
  let r = after(line('Docker is installed, but it is not running.'), line('Starting Docker Desktop and waiting until it is ready.'));
  assert.equal(r.state.docker, 'stopped');
  assert.equal(screenOf(r.state).title, 'Starting ScrutifAI');
  r = step(r.state, line('Docker is running.'));
  assert.equal(r.state.docker, null);
  r = step(step(r.state, line('Port 8642 is already in use on this PC.')).state, { type: 'exit', code: 1 });
  assert.equal(screenOf(r.state).title, 'ScrutifAI could not start');
  assert.equal(screenOf(r.state).buttons.docker, false);
  // it did not get ready: Docker is the reason, and the line says what to do
  r = after(line('Docker is installed, but it is not running.'), line('Starting Docker Desktop and waiting until it is ready.'),
    line('Docker did not get ready. Open Docker Desktop, answer what it asks (the first time it shows its terms) and wait until it says it is running. Then press Try again.'), { type: 'exit', code: 1 });
  assert.equal(screenOf(r.state).title, 'Docker is not running');
  // another sentence about Docker running is not that line
  assert.equal(after(line('Docker is installed, but it is not running.'), line('Docker is running, but its Compose part is missing.')).state.docker, 'stopped');
});

test('another failed start: the lines say why, with Try again and Quit and no Docker button', () => {
  const r = after(line('Port 8642 is already in use on this PC.'), { type: 'exit', code: 1 });
  const screen = screenOf({ ...r.state, logPath: 'C:\\Users\\x\\.scrutifai\\local\\app.log' });
  assert.equal(screen.title, 'ScrutifAI could not start');
  assert.match(screen.note, /app\.log$/);
  assert.deepEqual(screen.buttons, { docker: false, retry: true, quit: true, close: false });
  assert.deepEqual(screen.lines, ['Port 8642 is already in use on this PC.']);
});

test('Try again starts from the beginning, only after a failed start', () => {
  const failed = after(line('Docker is installed, but it is not running.'), { type: 'exit', code: 1 });
  let r = step({ ...failed.state, logPath: 'L' }, { type: 'retry' });
  assert.deepEqual(r.state, { ...initialState(), logPath: 'L' });
  assert.deepEqual(types(r), ['spawn']);
  // while it starts, runs or stops, Try again does nothing
  for (const events of [[], [{ type: 'open', url: LINK }], [{ type: 'quit' }]]) {
    r = after(...events);
    const again = step(r.state, { type: 'retry' });
    assert.equal(again.state, r.state);
    assert.deepEqual(again.effects, []);
  }
});

test('Quit after a failed start closes the app at once', () => {
  const r = after({ type: 'exit', code: 1 }, { type: 'quit' });
  assert.equal(r.state.phase, 'stopped');
  assert.deepEqual(types(r), ['exit-app']);
});

test('ScrutifAI stops by itself while it runs: the start screen says so, with Try again', () => {
  const r = after({ type: 'open', url: LINK }, line('ScrutifAI is stopped.'), { type: 'exit', code: 0 });
  assert.equal(r.state.phase, 'failed');
  assert.deepEqual(types(r), ['start-screen']);
  assert.equal(screenOf(r.state).title, 'ScrutifAI stopped');
  assert.deepEqual(screenOf(r.state).buttons, { docker: false, retry: true, quit: true, close: false });
});

test('a fresh link while it runs loads only for the same install', () => {
  const running = after({ type: 'open', url: LINK }).state;
  let r = step(running, { type: 'open', url: 'http://127.0.0.1:8642/auth/local?code=4.5.6' });
  assert.deepEqual(r.effects, [{ type: 'load', url: 'http://127.0.0.1:8642/auth/local?code=4.5.6' }]);
  r = step(running, { type: 'open', url: 'http://127.0.0.1:9999/auth/local?code=4.5.6' });
  assert.deepEqual(r.effects, []);
  r = step(running, { type: 'open', url: 'https://example.com/' });
  assert.deepEqual(r.effects, []);
  // and only the sign-in link itself, not another page of the install
  r = step(running, { type: 'open', url: 'http://127.0.0.1:8642/settings' });
  assert.deepEqual(r.effects, []);
});

test('the page does not load: the start screen shows, with what to do', () => {
  const r = after({ type: 'open', url: LINK }, { type: 'page-failed' });
  assert.equal(r.state.phase, 'running');
  assert.deepEqual(types(r), ['start-screen']);
  assert.match(screenOf(r.state).lines.at(-1), /Open ScrutifAI/);
  assert.deepEqual(step(initialState(), { type: 'page-failed' }).effects, []);
});

// -- a ScrutifAI that stopped answering (R8-2). `gone`: Open ScrutifAI asked for a fresh link and none came ------------

const ATTACHED = [line('ScrutifAI is already running on this PC.'), { type: 'open', url: LINK, attached: true }, { type: 'exit', code: 0 }];

test('case 1, ScrutifAI was started in a terminal and stopped there: the app does not stay on "running", it shows Try again', () => {
  // the page fails to load (F5), then Open ScrutifAI gets no link
  let r = after(...ATTACHED, { type: 'page-failed' });
  assert.equal(r.state.phase, 'running');
  r = step(r.state, { type: 'gone' });
  assert.equal(r.state.phase, 'failed');
  assert.deepEqual(types(r), ['start-screen']);
  const screen = screenOf(r.state);
  assert.equal(screen.title, 'ScrutifAI stopped');
  assert.match(screen.note, /^It was not started by this app, and it does not answer any more\. Press Try again to start it here\./);
  assert.deepEqual(screen.buttons, { docker: false, retry: true, quit: true, close: false });
  assert.equal(screen.busy, false);
  // Try again starts it as the app's own, from the beginning
  r = step(r.state, { type: 'retry' });
  assert.equal(r.state.phase, 'starting');
  assert.equal(r.state.attached, false);
  assert.equal(r.state.child, true);
  assert.deepEqual(types(r), ['spawn']);
});

test('case 2, the app was ended by force and started again while the old start was still stopping: the same way out', () => {
  // the page loaded and died a moment later: no load failed, the user chose Open ScrutifAI
  let r = after(...ATTACHED, { type: 'gone' });
  assert.equal(r.state.phase, 'failed');
  assert.deepEqual(types(r), ['start-screen']);
  assert.equal(screenOf(r.state).buttons.retry, true);
  // Try again while the old one still stops: the tool says to wait (cli/src/local.ts), and Try again shows again
  r = step(r.state, { type: 'retry' });
  r = step(r.state, line('ScrutifAI is already starting or stopping on this PC. Wait a minute, then press Try again.'));
  r = step(r.state, { type: 'exit', code: 1 });
  assert.equal(r.state.phase, 'failed');
  assert.equal(screenOf(r.state).title, 'ScrutifAI could not start');
  assert.equal(screenOf(r.state).lines.at(-1), 'ScrutifAI is already starting or stopping on this PC. Wait a minute, then press Try again.');
  assert.equal(screenOf(r.state).buttons.retry, true);
  // the answer can come before the command that only handed over the link has ended: still not stuck
  r = after(line('ScrutifAI is already running on this PC.'), { type: 'open', url: LINK, attached: true }, { type: 'gone' });
  assert.equal(r.state.phase, 'failed');
  r = step(r.state, { type: 'exit', code: 0 });
  assert.equal(r.state.phase, 'failed');
  assert.deepEqual(r.effects, []);
});

test('case 3, a lock file is left over and its number went to another program: the tool\'s advice for the app is kept and shown', () => {
  const advice = 'If ScrutifAI says that this PC does not answer, choose Quit ScrutifAI on its icon by the clock, delete the file C:\\Users\\me\\.scrutifai\\local\\up.pid and start ScrutifAI again.';
  let r = after(line('ScrutifAI is already running on this PC.'), line(advice), { type: 'open', url: LINK, attached: true }, { type: 'exit', code: 0 });
  assert.equal(r.state.phase, 'running');
  assert.equal(r.state.attached, true);
  // whenever the start screen shows, the advice is on it: after a page that did not load, and after "gone"
  r = step(r.state, { type: 'page-failed' });
  assert.ok(screenOf(r.state).lines.includes(advice));
  r = step(r.state, { type: 'gone' });
  assert.ok(screenOf(r.state).lines.includes(advice));
  // the tool writes that sentence for the app: no terminal word in it (cli/test/local.test.ts checks the tool's side)
  const local = require('node:fs').readFileSync(require('node:path').join(__dirname, '..', '..', 'cli', 'src', 'local.ts'), 'utf8');
  assert.ok(local.includes('If ScrutifAI says that this PC does not answer, choose Quit ScrutifAI on its icon by the clock, delete the file ${upLock(ctx)} and start ScrutifAI again.'));
});

test('the app\'s own ScrutifAI does not answer for a moment: it stays "running" and says so once, and a fresh link loads the app again', () => {
  let r = after({ type: 'open', url: LINK }, { type: 'gone' });
  assert.equal(r.state.phase, 'running', 'its own start command still runs: that one says when it has ended');
  assert.deepEqual(types(r), ['start-screen']);
  assert.equal(screenOf(r.state).title, 'ScrutifAI is running');
  assert.equal(screenOf(r.state).lines.at(-1), 'ScrutifAI does not answer yet.');
  r = step(r.state, { type: 'gone' });
  assert.equal(r.state.lines.filter((l) => l === 'ScrutifAI does not answer yet.').length, 1, 'not said twice in a row');
  r = step(r.state, { type: 'open', url: LINK });
  assert.deepEqual(types(r), ['load']);
  // when its start command then ends, the screen says it stopped, with Try again
  r = step(r.state, { type: 'exit', code: 1 });
  assert.equal(r.state.phase, 'failed');
});

test('"gone" means something only while the app shows ScrutifAI', () => {
  for (const before of [[], [{ type: 'quit' }], [{ type: 'exit', code: 1 }], [{ type: 'open', url: LINK }, { type: 'quit' }]]) {
    const was = after(...before);
    const r = step(was.state, { type: 'gone' });
    assert.deepEqual(r.state, was.state);
    assert.deepEqual(r.effects, []);
  }
});

// -- a stop that hangs (R8-7) -------------------------------------------------------------------------------------------

test('a stop that takes too long: after the wait the screen offers Close anyway, which closes the app without the end of the stop', () => {
  let r = after({ type: 'open', url: LINK }, { type: 'quit' });
  assert.equal(r.state.phase, 'stopping');
  assert.deepEqual(screenOf(r.state).buttons, { docker: false, retry: false, quit: false, close: false });
  // pressed before it is offered (the page is the app's own, but still): nothing
  assert.deepEqual(step(r.state, { type: 'close-anyway' }).effects, []);
  assert.equal(step(r.state, { type: 'close-anyway' }).state.phase, 'stopping');
  r = step(r.state, { type: 'stop-slow' });
  assert.equal(r.state.phase, 'stopping');
  assert.deepEqual(types(r), ['start-screen'], 'the window comes back to show the button');
  const screen = screenOf(r.state);
  assert.deepEqual(screen.buttons, { docker: false, retry: false, quit: false, close: true });
  assert.equal(screen.title, 'Stopping ScrutifAI. Running computers save their files first.');
  assert.equal(screen.note, 'This is taking longer than it should. You can keep waiting, or press Close anyway. Then the app closes, and ScrutifAI may still be running. You can stop it in Docker Desktop, under Containers.');
  // the stop can still end by itself
  assert.deepEqual(types(step(r.state, { type: 'exit', code: 0 })), ['exit-app']);
  r = step(r.state, { type: 'close-anyway' });
  assert.equal(r.state.phase, 'stopped');
  assert.deepEqual(types(r), ['exit-app']);
});

test('Close anyway is for a slow stop only: in every other state the two events change nothing', () => {
  for (const before of [[], [{ type: 'open', url: LINK }], [{ type: 'exit', code: 1 }], [{ type: 'open', url: LINK }, { type: 'quit' }, { type: 'exit', code: 0 }]]) {
    const was = after(...before);
    for (const type of ['stop-slow', 'close-anyway']) {
      const r = step(was.state, { type });
      assert.deepEqual(r.state, was.state, `${type} after ${JSON.stringify(before)}`);
      assert.deepEqual(r.effects, []);
    }
  }
  // Try again after a failed start begins without it
  const again = after({ type: 'exit', code: 1 }, { type: 'retry' }, { type: 'quit' });
  assert.equal(screenOf(again.state).buttons.close, false);
});

test('the screen while starting, and how many lines it keeps and shows', () => {
  const screen = screenOf(initialState());
  assert.equal(screen.title, 'Starting ScrutifAI');
  assert.equal(screen.busy, true);
  assert.deepEqual(screen.buttons, { docker: false, retry: false, quit: false, close: false });
  const many = after(...Array.from({ length: MAX_LINES + 50 }, (_, n) => line(`line ${n}`)));
  assert.equal(many.state.lines.length, MAX_LINES);
  assert.equal(screenOf(many.state).lines.length, SHOWN_LINES);
  assert.equal(screenOf(many.state).lines.at(-1), `line ${MAX_LINES + 49}`);
});

// -- the first start: the tool makes this PC's certificate and its desktop image, which takes minutes -----------------

const FIRST_START = [
  'Making a certificate for this PC. Your computers need it to reach the internet.',
  'Your computers get the basic programs for now. To add more, open Programs in ScrutifAI.',
  'Setting up your computers. This is done once and takes a few minutes.',
  'Finishing up.',
  'Your computers have the basic programs.',
  'Starting ScrutifAI on this PC...',
];
// with programs chosen before (the app's page Programs): one line a program, and a line every 5 minutes on a slow one
const WITH_PROGRAMS = [
  'Setting up 2 programs for your computers, about 2.0 GB on your disk. This is done once. It downloads a lot and can take a long time.',
  'Getting Beta, 1 of 2',
  'Getting Beta, 1 of 2 Still working: 5 minutes on this step.',
  'Getting Zeta, 2 of 2',
  'Zeta could not be installed. Your computers will work without it.',
  'What went wrong: could not download zeta',
  'To try again later, open Programs in ScrutifAI.',
  'Finishing up.',
  'Your computers now have: Beta.',
];

test('the first start: each line of the set-up shows as it comes, as the tool wrote it, and the screen stays "starting"', () => {
  for (const said of [FIRST_START, WITH_PROGRAMS]) {
    let state = initialState();
    said.forEach((text, n) => {
      const r = step(state, line(text));
      state = r.state;
      const screen = screenOf(state);
      assert.deepEqual(r.effects, []);
      assert.equal(state.phase, 'starting');
      assert.equal(screen.title, 'Starting ScrutifAI');
      assert.equal(screen.busy, true);
      assert.deepEqual(screen.buttons, { docker: false, retry: false, quit: false, close: false });
      assert.equal(screen.lines.at(-1), text, 'the newest line is the last one shown');
      assert.deepEqual(screen.lines, said.slice(0, n + 1).slice(-SHOWN_LINES));
    });
  }
  // the note does not promise a minute for a start that takes several
  assert.equal(screenOf(initialState()).note, 'This can take a minute. The first time, it sets up your computers and takes a few minutes.');
});

test('no time limit: only the end of the tool or Quit ends "starting", however many lines and whatever else comes', () => {
  let state = after(...FIRST_START.slice(0, 3).map(line)).state;
  for (const event of [{ type: 'retry' }, { type: 'page-failed' }, { type: 'timeout' }, { type: 'tick', ms: 6 * 3600 * 1000 },
    ...Array.from({ length: 500 }, () => line('Getting Beta, 1 of 2 Still working: 55 minutes on this step.'))]) {
    const r = step(state, event);
    assert.equal(r.state.phase, 'starting');
    assert.deepEqual(r.effects, []);
    state = r.state;
  }
  assert.equal(step(state, { type: 'exit', code: 1 }).state.phase, 'failed');
  assert.equal(step(state, { type: 'quit' }).state.phase, 'stopping');
  // and main.js has no timer of its own for the start: its only timers are for the developer's proof pictures, the
  // signed-in check of a page that is already open, and the wait before a stop offers Close anyway
  const main = require('node:fs').readFileSync(require('node:path').join(__dirname, '..', 'src', 'main.js'), 'utf8');
  const timers = main.split(/\r?\n/).filter((l) => /setTimeout|setInterval|\.timeout\(/.test(l));
  assert.equal(timers.length, 4, timers.join('\n'));
  for (const l of timers) assert.match(l, /const later = |cfg\.quitAfterShot|\/me`|type: 'stop-slow' \}\), STOP_SLOW_MS\)/);
  assert.match(main, /const STOP_SLOW_MS = 2 \* 60 \* 1000;/, 'about two minutes');
});

test('a set-up that fails: the start screen shows the tool\'s own sentences, with Try again and Quit', () => {
  // the starting set of programs is not on this PC: its two lines, as they are
  const noBase = [
    'Your computers get the basic programs for now. To add more, open Programs in ScrutifAI.',
    'The starting set of programs for your computers (scrutifai-desktop-base:dev) is not on this PC yet.',
    'Downloading it is not available in this early version. Build it first: see "Build the images" in docs/install.md.',
  ];
  let r = after(...noBase.map(line), { type: 'exit', code: 1 });
  let screen = screenOf(r.state);
  assert.equal(r.state.phase, 'failed');
  assert.deepEqual(types(r), ['start-screen']);
  assert.equal(screen.title, 'ScrutifAI could not start');
  assert.equal(screen.busy, false);
  assert.deepEqual(screen.buttons, { docker: false, retry: true, quit: true, close: false });
  assert.deepEqual(screen.lines, noBase);
  // the programs could not be set up, and the certificate could not be made: Docker's words and the app's button
  for (const said of [
    ['Setting up your computers. This is done once and takes a few minutes.', 'The programs for your computers could not be set up. Docker said:',
      'ERROR: failed to solve: no space left on device', 'Press Try again.'],
    ['Making a certificate for this PC. Your computers need it to reach the internet.', 'ScrutifAI could not make the certificate for this PC. Docker said:',
      'docker: no space left on device', 'Press Try again.'],
    ['This copy of ScrutifAI has no list of programs for the computers. Install ScrutifAI again.'],
  ]) {
    r = after(...said.map(line), { type: 'exit', code: 1 });
    screen = screenOf(r.state);
    assert.equal(screen.title, 'ScrutifAI could not start');
    assert.deepEqual(screen.lines, said);
    assert.deepEqual(screen.buttons, { docker: false, retry: true, quit: true, close: false });
  }
});

test('an event the state does not know changes nothing', () => {
  const state = initialState();
  const r = step(state, { type: 'something-else' });
  assert.equal(r.state, state);
  assert.deepEqual(r.effects, []);
});
