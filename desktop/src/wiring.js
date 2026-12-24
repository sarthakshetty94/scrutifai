// The rules the app puts on its two pages, their sessions and the messages of the start screen. No Electron is
// loaded here: src/main.js hands in Electron's objects, and test/wiring.test.js hands in stand-ins.
//
//  - ScrutifAI's own pages: only pages of the install load, in the window and in a frame inside its page. A link to
//    another site goes to the user's browser, at most one a second. No new window, no view inside a page.
//  - the start screen: it goes nowhere and opens nothing.
//  - permissions: a page of the install may use the clipboard and full screen. Everything else is answered no.
//  - messages: only the start screen's own, and only the words its buttons send.
'use strict';

const { browserAddress, decide, oncePer, permissionAllowed } = require('./navigation.js');

// the same words as in src/preload.js
const ACTIONS = ['retry', 'quit', 'get-docker', 'install-docker', 'close-anyway'];
const BROWSER_GAP_MS = 1000;

/** The answer to "may the page go to `url` itself?". A link to another site is handed to the user's browser
 *  (`d.openExternal`), at most once in a second: a page that asks in a loop opens one tab, and the rest are dropped.
 *  `d.origin()`: the install's origin, or null before the link came. `d.log(line)`. `d.now`: tests. */
function makeMayGo(d) {
  const mayOpen = oncePer(BROWSER_GAP_MS, d.now);
  return function mayGo(url) {
    const what = decide(url, d.origin());
    if (what === 'allow') return true;
    if (what !== 'browser') {
      d.log('app: a link that is not a web address was refused');
      return false;
    }
    if (!mayOpen()) {
      d.log('app: a link to the browser was dropped (more than one in a second)');
      return false;
    }
    const address = browserAddress(url);
    d.log(`app: a link to ${new URL(address).origin} was opened in the browser`);
    try { Promise.resolve(d.openExternal(address)).catch(() => {}); } catch { /* no browser: the page still stays */ }
    return false;
  };
}

/** The rules of the view that shows ScrutifAI's pages. `wc`: its webContents. `d.mayGo`: from `makeMayGo`. */
function guardAppPages(wc, d) {
  const addressOf = (event, url) => (event && typeof event.url === 'string' ? event.url : url);
  // a new window is never made: a page of the install loads here, another site goes to the browser
  wc.setWindowOpenHandler((details) => {
    const url = details && details.url;
    if (d.mayGo(url)) wc.loadURL(url).catch(() => {});
    return { action: 'deny' };
  });
  // the window itself
  wc.on('will-navigate', (event, url) => { if (!d.mayGo(addressOf(event, url))) event.preventDefault(); });
  // a frame inside the page: the same rule. Electron fires this for the window too, which the rule above has.
  wc.on('will-frame-navigate', (event) => {
    if (event.isMainFrame === false && !d.mayGo(event.url)) event.preventDefault();
  });
  // a redirect, of the window or of a frame
  wc.on('will-redirect', (event, url) => { if (!d.mayGo(addressOf(event, url))) event.preventDefault(); });
  wc.on('will-attach-webview', (event) => event.preventDefault());
}

/** The start screen stays the start screen. `wc`: the window's webContents. */
function guardStartPage(wc) {
  wc.on('will-navigate', (event) => event.preventDefault());
  wc.setWindowOpenHandler(() => ({ action: 'deny' }));
  wc.on('will-attach-webview', (event) => event.preventDefault());
}

/** The session of ScrutifAI's pages: the clipboard and full screen, for pages of the install. Nothing else.
 *  `d.origin()`: the install's origin, or null. */
function guardAppSession(ses, d) {
  ses.setPermissionRequestHandler((wc, permission, answer, details) => {
    answer(permissionAllowed(permission, (details && details.requestingUrl) || (wc && wc.getURL()) || '', d.origin()));
  });
  ses.setPermissionCheckHandler((_wc, permission, requestingOrigin, details) => (
    permissionAllowed(permission, (details && details.requestingUrl) || requestingOrigin || '', d.origin())
  ));
  ses.setDevicePermissionHandler(() => false);
}

/** The session of the start screen: it asks for nothing. */
function guardStartSession(ses) {
  ses.setPermissionRequestHandler((_wc, _permission, answer) => answer(false));
  ses.setPermissionCheckHandler(() => false);
  ses.setDevicePermissionHandler(() => false);
}

/** The messages of the start screen. `ipc`: Electron's ipcMain. `d.sender()`: the start screen's webContents, or
 *  null when the window is gone. A message from any other page is ignored. `d.ready()`: the screen can be told what
 *  to show. `d.press(action)`: one of its buttons, by one of the words in ACTIONS. */
function onStartScreen(ipc, d) {
  const own = (event) => { const sender = d.sender(); return Boolean(sender) && Boolean(event) && event.sender === sender; };
  ipc.on('screen-ready', (event) => { if (own(event)) d.ready(); });
  ipc.on('press', (event, action) => { if (own(event) && ACTIONS.includes(action)) d.press(action); });
}

/** What "Open ScrutifAI" does besides showing the window, while the app runs: null (nothing), `{ type: 'open', url }`
 *  (load a fresh sign-in link) or `{ type: 'gone' }` (ScrutifAI does not answer: src/state.js says what then).
 *  `d.wanted`: the page did not load before. `d.answer()`: 'in' (the page is signed in), 'out' (it is signed out) or
 *  'silent' (ScrutifAI did not answer the app). `d.link()`: a fresh link from `open --host-app`, or null. */
async function whatOpenDoes(d) {
  const answer = d.wanted ? 'wanted' : await d.answer();
  if (answer === 'in') return null;
  const url = await d.link();
  if (!url) return { type: 'gone' };
  // It did not answer the app, but the tool finds it running: it was only slow. The page that is open stays.
  if (answer === 'silent') return null;
  return { type: 'open', url };
}

module.exports = { ACTIONS, BROWSER_GAP_MS, makeMayGo, guardAppPages, guardStartPage, guardAppSession, guardStartSession, onStartScreen, whatOpenDoes };
