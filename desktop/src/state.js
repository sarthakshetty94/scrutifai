// The app's state from "starting" to "running" to "stopping", and what the start screen says in each. No Electron
// here: test/state.test.js runs it with plain Node. src/main.js feeds it what happens and does the `effects` it
// answers with.
//
//   starting  `scrutifai up --host-app` runs and has not handed over the sign-in link yet
//   running   the link came: the window shows the app
//   stopping  Quit was chosen: `up` saves the computers' files and stops the services
//   failed    `up` ended without the app being up (Docker is missing, a part did not start, it stopped by itself)
//   stopped   nothing is left to wait for: the app closes
//
// `attached`: ScrutifAI was already running, started from a terminal. The app only shows it, and Quit only closes
// the app. When it stops answering, the app says so and offers Try again, which starts it as the app's own.
// `slowStop`: a stop has taken about two minutes. The screen then offers Close anyway.
'use strict';

const { installOrigin, sameOrigin } = require('./navigation.js');
const { dockerProblem, forScreen } = require('./lines.js');

const MAX_LINES = 200;
const SHOWN_LINES = 8;

/** The state at the start of the app. `child`: whether `up` is running as the app's child. */
function initialState() {
  return { phase: 'starting', attached: false, origin: null, docker: null, lines: [], child: true, wasRunning: false, slowStop: false, logPath: '' };
}

function withLine(state, text) {
  const shown = forScreen(text);
  if (shown === null) return state;
  return { ...state, lines: [...state.lines, shown].slice(-MAX_LINES) };
}

/** What happens next. `event.type` is one of:
 *   line         a line of words from `up` ({ text })
 *   open         the sign-in link came ({ url, attached })
 *   exit         `up` ended ({ code })
 *   quit         Quit was chosen, in the tray or on the start screen
 *   retry        Try again was pressed
 *   page-failed  the app's page did not load
 *   gone         Open ScrutifAI asked the tool for a fresh sign-in link and none came: ScrutifAI does not answer
 *   stop-slow    the stop has taken about two minutes
 *   close-anyway Close anyway was pressed on the start screen
 *  Returns the new state and the effects for main.js, in order:
 *   { type: 'load', url }  show this page in the app's view
 *   { type: 'start-screen' }  show the start screen in place of the app
 *   { type: 'stop-child' }  ask `up` to stop (close its input)
 *   { type: 'spawn' }  start `up` again
 *   { type: 'exit-app' }  close the app */
function step(state, event) {
  const same = { state, effects: [] };
  switch (event.type) {
    case 'line': {
      const docker = state.docker || dockerProblem(event.text);
      return { state: { ...withLine(state, event.text), docker }, effects: [] };
    }
    case 'open': {
      const origin = installOrigin(event.url);
      if (!origin) return same; // not the sign-in link of an install on this PC: never loaded
      if (state.phase === 'starting') {
        return {
          state: { ...state, phase: 'running', origin, attached: event.attached === true, wasRunning: true },
          effects: [{ type: 'load', url: event.url }],
        };
      }
      // a fresh link while it runs (the session ended): only for the same install
      if (state.phase === 'running' && sameOrigin(event.url, state.origin)) return { state, effects: [{ type: 'load', url: event.url }] };
      return same;
    }
    case 'exit': {
      const ended = { ...state, child: false };
      if (state.phase === 'stopping') return { state: { ...ended, phase: 'stopped' }, effects: [{ type: 'exit-app' }] };
      // it was already running from a terminal: `up` said so, handed over the link and ended. Nothing is wrong.
      if (state.phase === 'running' && state.attached) return { state: ended, effects: [] };
      if (state.phase === 'starting' || state.phase === 'running') {
        return { state: { ...ended, phase: 'failed' }, effects: [{ type: 'start-screen' }] };
      }
      return { state: ended, effects: [] };
    }
    case 'quit': {
      if (state.phase === 'stopping') return { state, effects: [{ type: 'start-screen' }] };
      if (state.phase === 'stopped') return same;
      // `up` is the app's own child and still runs: it stops what it started, the app waits for it
      if (state.child && (state.phase === 'starting' || state.phase === 'running')) {
        return { state: { ...state, phase: 'stopping' }, effects: [{ type: 'start-screen' }, { type: 'stop-child' }] };
      }
      return { state: { ...state, phase: 'stopped' }, effects: [{ type: 'exit-app' }] };
    }
    case 'retry': {
      if (state.phase !== 'failed') return same;
      return { state: { ...initialState(), logPath: state.logPath }, effects: [{ type: 'spawn' }] };
    }
    case 'page-failed': {
      if (state.phase !== 'running') return same;
      return {
        state: withLine(state, 'The ScrutifAI page did not load. Choose Open ScrutifAI on its icon by the clock to try again.'),
        effects: [{ type: 'start-screen' }],
      };
    }
    case 'gone': {
      if (state.phase !== 'running') return same;
      // The app only shows a ScrutifAI that something else started, and that one is gone: nothing here will bring it
      // back, so the start screen comes with Try again (which starts it as the app's own).
      if (state.attached || !state.child) return { state: { ...state, phase: 'failed' }, effects: [{ type: 'start-screen' }] };
      // The app's own `up` still runs: it says so itself when it ends. Until then this may pass.
      const said = 'ScrutifAI does not answer yet.';
      return { state: state.lines.at(-1) === said ? state : withLine(state, said), effects: [{ type: 'start-screen' }] };
    }
    case 'stop-slow': {
      if (state.phase !== 'stopping' || state.slowStop) return same;
      return { state: { ...state, slowStop: true }, effects: [{ type: 'start-screen' }] };
    }
    case 'close-anyway': {
      // only once it is offered: until then a stop is never cut short
      if (state.phase !== 'stopping' || !state.slowStop) return same;
      return { state: { ...state, phase: 'stopped' }, effects: [{ type: 'exit-app' }] };
    }
    default:
      return same;
  }
}

/** What the start screen shows for a state: a heading, a note under it, the last lines of `up`, and which buttons. */
function screenOf(state) {
  const lines = state.lines.slice(-SHOWN_LINES);
  const none = { docker: false, retry: false, quit: false, close: false };
  switch (state.phase) {
    case 'starting':
      return { title: 'Starting ScrutifAI', note: 'This can take a minute. The first time, it sets up your computers and takes a few minutes.', lines, busy: true, buttons: none };
    case 'running':
      return { title: 'ScrutifAI is running', note: '', lines, busy: false, buttons: none };
    case 'stopping':
      if (state.slowStop) {
        return {
          title: 'Stopping ScrutifAI. Running computers save their files first.',
          note: 'This is taking longer than it should. You can keep waiting, or press Close anyway. Then the app closes, and ScrutifAI may still be running. You can stop it in Docker Desktop, under Containers.',
          lines, busy: true, buttons: { ...none, close: true },
        };
      }
      return { title: 'Stopping ScrutifAI. Running computers save their files first.', note: 'This window closes when it is done.', lines, busy: true, buttons: none };
    case 'stopped':
      return { title: 'ScrutifAI is stopped.', note: '', lines, busy: false, buttons: none };
    default: {
      const buttons = { docker: Boolean(state.docker), retry: true, quit: true, close: false };
      if (state.docker === 'missing') {
        return { title: 'ScrutifAI needs Docker', note: 'Docker is not installed on this PC. Get Docker Desktop, install it and start it. Then press Try again.', lines, busy: false, buttons };
      }
      if (state.docker === 'stopped') {
        return { title: 'Docker is not running', note: 'Start Docker Desktop and wait until it says it is running. Then press Try again.', lines, busy: false, buttons };
      }
      const where = state.logPath ? ` The details are in: ${state.logPath}` : '';
      if (state.wasRunning && state.attached) {
        return { title: 'ScrutifAI stopped', note: `It was not started by this app, and it does not answer any more. Press Try again to start it here.${where}`, lines, busy: false, buttons };
      }
      return state.wasRunning
        ? { title: 'ScrutifAI stopped', note: `It stopped by itself.${where}`, lines, busy: false, buttons }
        : { title: 'ScrutifAI could not start', note: `The lines below say why.${where}`, lines, busy: false, buttons };
    }
  }
}

module.exports = { initialState, step, screenOf, MAX_LINES, SHOWN_LINES };
