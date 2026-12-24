// Where the app's window may go. No Electron here: test/navigation.test.js runs it with plain Node.
//
// The window is only for ScrutifAI on this PC. It may load pages of the install's own origin: the scheme, host and
// port of the sign-in link, which must be an address of this PC. Any other http or https link is for the user's own
// browser. Everything else (file:, javascript:, data:, a program's own scheme) is refused.
'use strict';

const THIS_PC = ['127.0.0.1', 'localhost', '[::1]'];
const WEB = ['http:', 'https:'];
// After `new URL(...).href`: only the signs a plain web address needs. The same rule as cli/src/env.ts.
const PLAIN_ADDRESS = /^https?:\/\/[A-Za-z0-9._~:/?#[\]=+,%&@!$'()*;-]+$/;
const NOT_PRINTABLE = /[\u0000-\u001f\u007f-\u009f\s]/;
const MAX_ADDRESS = 2000;

function parse(url) {
  if (typeof url !== 'string' || !url || url.length > MAX_ADDRESS || NOT_PRINTABLE.test(url)) return null;
  try { return new URL(url); } catch { return null; }
}

const SIGN_IN_PATH = '/auth/local'; // cli/src/local.ts signInLink

/** The origin of the install (`http://127.0.0.1:8642`) when `link` is a sign-in link of ScrutifAI on this PC,
 *  otherwise null: an http or https address of this PC with no user name or password in it, whose path is the
 *  sign-in page and which carries a code. Any other address of this PC is some other program's page. */
function installOrigin(link) {
  const u = parse(link);
  if (!u || !WEB.includes(u.protocol) || !THIS_PC.includes(u.hostname) || u.username || u.password) return null;
  if (u.pathname !== SIGN_IN_PATH || !u.searchParams.get('code')) return null;
  return u.origin;
}

/** True when `url` is a page of the install: the same scheme, host and port as `origin`. */
function sameOrigin(url, origin) {
  const u = parse(url);
  return Boolean(u && origin && WEB.includes(u.protocol) && !u.username && !u.password && u.origin === origin);
}

/** The address as it may be handed to the user's browser, or null: a plain http or https address with no user name
 *  or password in it. */
function browserAddress(url) {
  const u = parse(url);
  if (!u || !WEB.includes(u.protocol) || !u.hostname || u.username || u.password) return null;
  return PLAIN_ADDRESS.test(u.href) ? u.href : null;
}

/** What to do with an address the window, or a frame in its page, is asked to go to (a click, a redirect, a new
 *  window): 'allow' (a page of the install), 'browser' (hand it to the user's browser) or 'refuse'. */
function decide(url, origin) {
  if (sameOrigin(url, origin)) return 'allow';
  return browserAddress(url) ? 'browser' : 'refuse';
}

/** A gate that opens once in `ms` milliseconds: the function it returns answers true, then false until that long
 *  has passed. For links handed to the user's browser: a page cannot open tab after tab. */
function oncePer(ms, now = Date.now) {
  let last = null;
  return () => {
    const at = now();
    // a clock that was set back must not keep the gate shut
    if (last !== null && at >= last && at - last < ms) return false;
    last = at;
    return true;
  };
}

// What a page of the install may ask for. Everything else (camera, microphone, location, notifications, screen
// capture, USB and so on) is refused.
const ALLOWED_PERMISSIONS = ['clipboard-read', 'clipboard-sanitized-write', 'fullscreen'];

/** True when the page at `requestingUrl` may have `permission`: one of the three above, asked by a page of the install. */
function permissionAllowed(permission, requestingUrl, origin) {
  return ALLOWED_PERMISSIONS.includes(permission) && sameOrigin(requestingUrl, origin);
}

/** What a key press in the app's page does, or null: F5 and Ctrl+R load the page again, Alt+Left and Alt+Right go
 *  back and forward. The window has no menu and no buttons for these. */
function keyAction(input) {
  if (!input || input.type !== 'keyDown') return null;
  const key = String(input.key || '');
  const plain = !input.control && !input.alt && !input.meta && !input.shift;
  if (key === 'F5' && plain) return 'reload';
  if (key.toLowerCase() === 'r' && input.control && !input.alt && !input.meta && !input.shift) return 'reload';
  if (input.alt && !input.control && !input.meta && !input.shift) {
    if (key === 'ArrowLeft') return 'back';
    if (key === 'ArrowRight') return 'forward';
  }
  return null;
}

module.exports = { installOrigin, sameOrigin, browserAddress, decide, oncePer, permissionAllowed, keyAction, ALLOWED_PERMISSIONS };
