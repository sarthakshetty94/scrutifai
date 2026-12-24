// The rules main.js puts on its pages, sessions and messages (src/wiring.js), with stand-ins for Electron's objects.
'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { EventEmitter } = require('node:events');
const { ACTIONS, makeMayGo, guardAppPages, guardStartPage, guardAppSession, guardStartSession, onStartScreen, whatOpenDoes } = require('../src/wiring.js');

const ORIGIN = 'http://127.0.0.1:8642';

function fakeContents() {
  const wc = new EventEmitter();
  wc.loaded = [];
  wc.setWindowOpenHandler = (handler) => { wc.open = handler; };
  wc.loadURL = (url) => { wc.loaded.push(url); return Promise.resolve(); };
  return wc;
}
const anEvent = (more = {}) => ({ prevented: false, preventDefault() { this.prevented = true; }, ...more });

function fakeSession() {
  const ses = {};
  ses.setPermissionRequestHandler = (handler) => { ses.request = handler; };
  ses.setPermissionCheckHandler = (handler) => { ses.check = handler; };
  ses.setDevicePermissionHandler = (handler) => { ses.device = handler; };
  return ses;
}

/** The app's pages with their rules on, a clock to move, and what went to the browser and the log. */
function appPages(origin = ORIGIN) {
  const w = { now: 10_000, opened: [], log: [], origin };
  w.wc = fakeContents();
  const mayGo = makeMayGo({
    origin: () => w.origin, now: () => w.now, log: (l) => w.log.push(l),
    openExternal: (url) => { w.opened.push(url); return Promise.reject(new Error('no browser')); }, // a failure is not the app's
  });
  guardAppPages(w.wc, { mayGo });
  /** Fire an event as Electron does and say whether it was prevented. */
  w.fire = (name, details, ...rest) => { const e = anEvent(details); w.wc.emit(name, e, ...rest); return e.prevented; };
  return w;
}

test('a click on a link: a page of the install loads in the window, another site is prevented and goes to the browser', () => {
  const w = appPages();
  assert.equal(w.fire('will-navigate', { url: `${ORIGIN}/teams/7` }, `${ORIGIN}/teams/7`), false);
  assert.deepEqual(w.opened, []);
  assert.equal(w.fire('will-navigate', { url: 'https://example.com/docs?a=1' }, 'https://example.com/docs?a=1'), true);
  assert.deepEqual(w.opened, ['https://example.com/docs?a=1']);
  assert.deepEqual(w.log, ['app: a link to https://example.com was opened in the browser'], 'the log has the site, not the whole address');
  // an address that looks like the install but is not
  w.now += 1000;
  assert.equal(w.fire('will-navigate', {}, 'http://127.0.0.1.example.com:8642/'), true);
  assert.deepEqual(w.opened.at(-1), 'http://127.0.0.1.example.com:8642/');
  // the address in the event's details is used when Electron no longer passes it as a second value
  w.now += 1000;
  assert.equal(w.fire('will-navigate', { url: 'https://example.org/' }), true);
  assert.equal(w.opened.at(-1), 'https://example.org/');
});

test('what is not a web address is prevented and goes nowhere', () => {
  const w = appPages();
  for (const url of ['file:///C:/Windows/win.ini', 'javascript:alert(1)', 'ms-settings:privacy', 'mailto:a@example.com', 'data:text/html,<p>x</p>',
    'http://user:pass@example.com/', 'about:blank', '', undefined]) {
    assert.equal(w.fire('will-navigate', { url }, url), true, String(url));
    w.now += 5000;
  }
  assert.deepEqual(w.opened, []);
  assert.ok(w.log.every((l) => l === 'app: a link that is not a web address was refused'));
});

test('at most one link a second reaches the browser: a page that asks in a loop opens one tab, and the rest are still prevented', () => {
  const w = appPages();
  for (let n = 0; n < 50; n++) {
    assert.equal(w.fire('will-navigate', {}, `https://example.com/${n}`), true);
    assert.deepEqual(w.wc.open({ url: `https://example.com/new/${n}` }), { action: 'deny' });
    w.now += 10; // 100 asks in one second
  }
  assert.deepEqual(w.opened, ['https://example.com/0']);
  assert.equal(w.log.filter((l) => /dropped/.test(l)).length, 99);
  w.now += 1000;
  assert.equal(w.fire('will-navigate', {}, 'https://example.com/later'), true);
  assert.deepEqual(w.opened, ['https://example.com/0', 'https://example.com/later']);
  // pages of the install are never held back by it
  for (let n = 0; n < 20; n++) assert.equal(w.fire('will-navigate', {}, `${ORIGIN}/page/${n}`), false);
});

test('a new window is never made: a page of the install loads in the same view, another site goes to the browser', () => {
  const w = appPages();
  assert.deepEqual(w.wc.open({ url: `${ORIGIN}/files/1` }), { action: 'deny' });
  assert.deepEqual(w.wc.loaded, [`${ORIGIN}/files/1`]);
  assert.deepEqual(w.wc.open({ url: 'https://example.com/' }), { action: 'deny' });
  assert.deepEqual(w.wc.loaded, [`${ORIGIN}/files/1`]);
  assert.deepEqual(w.opened, ['https://example.com/']);
  w.now += 2000;
  assert.deepEqual(w.wc.open({ url: 'file:///C:/x.html' }), { action: 'deny' });
  assert.deepEqual(w.wc.open({}), { action: 'deny' });
  assert.equal(w.opened.length, 1);
  assert.equal(w.wc.loaded.length, 1);
});

test('a redirect follows the same rule, in the window and in a frame', () => {
  const w = appPages();
  // (event, url, isInPlace, isMainFrame)
  assert.equal(w.fire('will-redirect', {}, `${ORIGIN}/after`, false, true), false);
  assert.equal(w.fire('will-redirect', {}, 'https://example.com/a', false, true), true);
  w.now += 1000;
  assert.equal(w.fire('will-redirect', {}, 'https://example.com/b', false, false), true, 'a frame that is sent to another site');
  assert.equal(w.fire('will-redirect', {}, `${ORIGIN}/frame`, false, false), false);
  w.now += 1000;
  assert.equal(w.fire('will-redirect', {}, 'https://example.com/c'), true, 'no word on the frame: treated as the window');
  assert.deepEqual(w.opened, ['https://example.com/a', 'https://example.com/b', 'https://example.com/c']);
});

test('a frame inside the app\'s page follows the same rule as the window: only pages of the install load in it', () => {
  const w = appPages();
  const frame = (url) => w.fire('will-frame-navigate', { url, isMainFrame: false });
  assert.equal(frame(`${ORIGIN}/preview/1`), false);
  assert.equal(frame('https://example.com/embed'), true);
  assert.deepEqual(w.opened, ['https://example.com/embed'], 'handed to the browser, as a link in the window is');
  for (const url of ['https://example.com/2', 'data:text/html,<p>x</p>', 'blob:https://example.com/1f0c', `blob:${ORIGIN}/1f0c`, 'file:///C:/x.html']) {
    assert.equal(frame(url), true, url);
  }
  assert.equal(w.opened.length, 1, 'within the same second, and what is not a web address goes nowhere');
  // the window itself is the business of will-navigate, which Electron fires for it too: not asked twice
  w.now += 1000;
  assert.equal(w.fire('will-frame-navigate', { url: 'https://example.com/main', isMainFrame: true }), false);
  assert.equal(w.opened.length, 1);
});

test('before the link came there is no install: nothing loads in the view, whatever it is asked', () => {
  const w = appPages(null);
  assert.equal(w.fire('will-navigate', {}, `${ORIGIN}/teams`), true);
  assert.deepEqual(w.wc.open({ url: `${ORIGIN}/teams` }), { action: 'deny' });
  assert.deepEqual(w.wc.loaded, []);
});

test('no page may hold a view of its own', () => {
  const w = appPages();
  assert.equal(w.fire('will-attach-webview', {}), true);
  const start = fakeContents();
  guardStartPage(start);
  const e = anEvent();
  start.emit('will-attach-webview', e);
  assert.equal(e.prevented, true);
});

test('the start screen stays the start screen: it goes nowhere and opens nothing', () => {
  const wc = fakeContents();
  guardStartPage(wc);
  for (const url of [`${ORIGIN}/`, 'https://example.com/', 'file:///C:/x.html']) {
    const e = anEvent({ url });
    wc.emit('will-navigate', e, url);
    assert.equal(e.prevented, true, url);
    assert.deepEqual(wc.open({ url }), { action: 'deny' });
  }
  assert.deepEqual(wc.loaded, []);
});

test('a page of the install may use the clipboard and full screen. Every other wish is answered no, and so is every other page', () => {
  let origin = ORIGIN;
  const ses = fakeSession();
  guardAppSession(ses, { origin: () => origin });
  const ask = (permission, details, wc) => { let said; ses.request(wc, permission, (yes) => { said = yes; }, details); return said; };
  const page = { getURL: () => `${ORIGIN}/teams/7` };
  for (const allowed of ['clipboard-read', 'clipboard-sanitized-write', 'fullscreen']) {
    assert.equal(ask(allowed, { requestingUrl: `${ORIGIN}/teams/7` }, page), true, allowed);
    assert.equal(ask(allowed, undefined, page), true, 'the page\'s own address when Electron names none');
    assert.equal(ses.check(page, allowed, ORIGIN, { requestingUrl: `${ORIGIN}/x` }), true);
    assert.equal(ses.check(null, allowed, ORIGIN, undefined), true);
    // a frame of another site inside the page, or a page that is not the install
    assert.equal(ask(allowed, { requestingUrl: 'https://example.com/frame' }, page), false);
    assert.equal(ask(allowed, undefined, { getURL: () => 'https://example.com/' }), false);
    assert.equal(ask(allowed, undefined, null), false);
    assert.equal(ses.check(page, allowed, 'https://example.com', { requestingUrl: 'https://example.com/frame' }), false);
    assert.equal(ses.check(null, allowed, '', undefined), false);
  }
  for (const refused of ['media', 'geolocation', 'notifications', 'display-capture', 'openExternal', 'hid', 'usb', 'serial', 'midi', 'pointerLock', 'unknown', '', undefined]) {
    assert.equal(ask(refused, { requestingUrl: `${ORIGIN}/teams/7` }, page), false, String(refused));
    assert.equal(ses.check(page, refused, ORIGIN, { requestingUrl: `${ORIGIN}/teams/7` }), false, String(refused));
  }
  assert.equal(ses.device({ deviceType: 'usb', origin: ORIGIN }), false);
  // before the link came: no install, so nothing
  origin = null;
  assert.equal(ask('clipboard-read', { requestingUrl: `${ORIGIN}/teams/7` }, page), false);
  assert.equal(ses.check(page, 'fullscreen', ORIGIN, undefined), false);
});

test('the start screen asks for nothing: every wish of its session is answered no', () => {
  const ses = fakeSession();
  guardStartSession(ses);
  for (const permission of ['clipboard-read', 'fullscreen', 'media', 'openExternal']) {
    let said;
    ses.request({}, permission, (yes) => { said = yes; }, {});
    assert.equal(said, false, permission);
    assert.equal(ses.check({}, permission, 'file://', {}), false, permission);
  }
  assert.equal(ses.device({}), false);
});

test('a message is the start screen\'s only when the start screen sent it: one from any other page is ignored', () => {
  const ipc = new EventEmitter();
  const startPage = { id: 'start' };
  const appPage = { id: 'app' };
  let sender = startPage;
  const got = { ready: 0, pressed: [] };
  onStartScreen(ipc, { sender: () => sender, ready: () => { got.ready += 1; }, press: (action) => got.pressed.push(action) });
  // from a page of ScrutifAI (it has no preload, so it cannot send one: still checked), or from nowhere
  for (const from of [appPage, {}, null, undefined]) {
    ipc.emit('screen-ready', { sender: from });
    for (const action of ACTIONS) ipc.emit('press', { sender: from }, action);
  }
  assert.deepEqual(got, { ready: 0, pressed: [] });
  ipc.emit('screen-ready', { sender: startPage });
  for (const action of ACTIONS) ipc.emit('press', { sender: startPage }, action);
  assert.equal(got.ready, 1);
  assert.deepEqual(got.pressed, ['retry', 'quit', 'get-docker', 'install-docker', 'close-anyway']);
  // only the five words the buttons send
  for (const odd of ['exit-app', 'spawn', 'RETRY', '', undefined, null, 42, { type: 'quit' }, ['quit'], 'https://example.com/']) ipc.emit('press', { sender: startPage }, odd);
  assert.equal(got.pressed.length, 5);
  // the window is gone: nothing is the start screen
  sender = null;
  ipc.emit('press', { sender: startPage }, 'quit');
  ipc.emit('press', { sender: null }, 'quit');
  assert.equal(got.pressed.length, 5);
  // the bridge of the start screen knows the same five words
  const preload = fs.readFileSync(path.join(__dirname, '..', 'src', 'preload.js'), 'utf8');
  assert.ok(preload.includes(`const ACTIONS = [${ACTIONS.map((a) => `'${a}'`).join(', ')}];`));
});

test('Open ScrutifAI: nothing when the page answers, a fresh link when it is signed out or did not load, and "gone" when no link comes', async () => {
  const LINK = `${ORIGIN}/auth/local?code=1.2.3`;
  const run = async (o) => {
    const asked = { answer: 0, link: 0 };
    const what = await whatOpenDoes({
      wanted: o.wanted === true,
      answer: async () => { asked.answer += 1; return o.answer; },
      link: async () => { asked.link += 1; return o.link ?? null; },
    });
    return { what, asked };
  };
  // the page is signed in and answers: the window is shown, nothing else, and no command is started
  assert.deepEqual(await run({ answer: 'in', link: LINK }), { what: null, asked: { answer: 1, link: 0 } });
  // signed out (the session ended, or Sign out was pressed): the fresh link loads
  assert.deepEqual(await run({ answer: 'out', link: LINK }), { what: { type: 'open', url: LINK }, asked: { answer: 1, link: 1 } });
  // the page did not load before: the link is asked for at once
  assert.deepEqual(await run({ wanted: true, answer: 'in', link: LINK }), { what: { type: 'open', url: LINK }, asked: { answer: 0, link: 1 } });
  // ScrutifAI does not answer (R8-2: this counted as signed in, and nothing happened)
  assert.deepEqual(await run({ answer: 'silent' }), { what: { type: 'gone' }, asked: { answer: 1, link: 1 } });
  assert.deepEqual(await run({ answer: 'out' }), { what: { type: 'gone' }, asked: { answer: 1, link: 1 } });
  assert.deepEqual(await run({ wanted: true }), { what: { type: 'gone' }, asked: { answer: 0, link: 1 } });
  // it was only slow to answer the page, and the tool finds it running: the page that is open stays as it is
  assert.deepEqual(await run({ answer: 'silent', link: LINK }), { what: null, asked: { answer: 1, link: 1 } });
});

test('after an Open that found ScrutifAI gone, the next Open asks for a link again even when the old page would still answer (RA-1)', async () => {
  const LINK = `${ORIGIN}/auth/local?code=1.2.3`;
  const main = fs.readFileSync(path.join(__dirname, '..', 'src', 'main.js'), 'utf8');
  // main.js: "gone" drops the page, so it marks the link as wanted, the same mark a page that did not load sets
  assert.match(main, /if \(what && what\.type === 'gone'\) \{\r?\n[^\n]*\r?\n\s*linkWanted = true;/);
  let wanted = false;
  let server = null; // down
  const open = async () => {
    const what = await whatOpenDoes({ wanted, answer: async () => (server ? 'in' : 'silent'), link: async () => server });
    if (what && what.type === 'gone') wanted = true;
    if (what && what.type === 'open') wanted = false;
    return what;
  };
  assert.deepEqual(await open(), { type: 'gone' });
  server = LINK; // it is back
  assert.deepEqual(await open(), { type: 'open', url: LINK });
  assert.equal(await open(), null);
});

test('a start command that cannot be started ends the start: no value is read before it is there (RA-3)', () => {
  const main = fs.readFileSync(path.join(__dirname, '..', 'src', 'main.js'), 'utf8');
  assert.ok(!/const started = startTool\(/.test(main), 'the exit callback may run inside startTool');
  assert.match(main, /let started = null;\r?\n\s*let ended = false;\r?\n\s*started = startTool\(/);
  assert.match(main, /exit: \(code\) => \{ ended = true; if \(tool === started\) tool = null;/);
  assert.match(main, /if \(!ended\) tool = started;/);
  // the shape itself, with the real child.js and a program that cannot be spawned
  const { startTool } = require('../src/child.js');
  let tool = null;
  let started = null;
  let ended = false;
  const codes = [];
  started = startTool('\0', [], { env: {}, cwd: __dirname }, { text() {}, errText() {}, event() {}, exit: (code) => { ended = true; if (tool === started) tool = null; codes.push(code); } });
  if (!ended) tool = started;
  assert.deepEqual(codes, [-1]);
  assert.equal(tool, null);
});

test('main.js puts these rules on, and makes none of its own beside them', () => {
  const main = fs.readFileSync(path.join(__dirname, '..', 'src', 'main.js'), 'utf8');
  for (const used of ['guardAppPages(wc, { mayGo })', 'guardStartPage(wc)', 'guardAppSession(session.fromPartition(APP_PARTITION), { origin: () => state.origin })',
    'guardStartSession(session.fromPartition(START_PARTITION))', 'onStartScreen(ipcMain, {', 'whatOpenDoes({']) assert.ok(main.includes(used), used);
  for (const own of ['setWindowOpenHandler', "'will-navigate'", "'will-redirect'", "'will-frame-navigate'", 'setPermissionRequestHandler', 'setPermissionCheckHandler',
    'setDevicePermissionHandler', 'ipcMain.on(', 'ipcMain.handle(']) assert.ok(!main.includes(own), `${own} is set in src/wiring.js only`);
  assert.equal((main.match(/shell\.openExternal/g) || []).length, 2, 'a link of a page (through the rule) and the button Get Docker Desktop');
});
