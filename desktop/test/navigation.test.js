// Where the app's window may go (src/navigation.js).
'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { installOrigin, sameOrigin, browserAddress, decide, permissionAllowed, keyAction, oncePer } = require('../src/navigation.js');

const ORIGIN = 'http://127.0.0.1:8642';

test('the install\'s origin comes from a sign-in link on this PC only', () => {
  assert.equal(installOrigin('http://127.0.0.1:8642/auth/local?code=1.2.3'), ORIGIN);
  assert.equal(installOrigin('http://localhost:8655/auth/local?code=1.2.3'), 'http://localhost:8655');
  assert.equal(installOrigin('http://[::1]:8642/auth/local?code=1.2.3'), 'http://[::1]:8642');
  for (const bad of [
    'http://example.com/auth/local?code=1.2.3',
    'http://127.0.0.1.example.com:8642/auth/local?code=1',
    'http://192.168.1.20:8642/auth/local?code=1',
    'http://user:pass@127.0.0.1:8642/auth/local?code=1',
    'http://example.com@127.0.0.1:8642/',
    // an address of this PC that is not the sign-in link: another program's port, or another page
    'http://127.0.0.1:9000/',
    'http://127.0.0.1:8642/',
    'http://127.0.0.1:8642/auth/local',
    'http://127.0.0.1:8642/auth/local?code=',
    'http://127.0.0.1:8642/auth/local?next=/x',
    'http://127.0.0.1:8642/auth/local/more?code=1.2.3',
    'http://127.0.0.1:8642//auth/local?code=1.2.3',
    'http://127.0.0.1:8642/x/auth/local?code=1.2.3',
    'http://127.0.0.1:8642/AUTH/LOCAL?code=1.2.3',
    'http://127.0.0.1:8642/teams?code=1.2.3',
    'http://127.0.0.1:8642/#/auth/local?code=1.2.3',
    'file:///C:/Windows/win.ini',
    'javascript:alert(1)',
    'ftp://127.0.0.1/',
    'http://127.0.0.1:8642/ a',
    'http://127.0.0.1:8642/\u0000',
    `http://127.0.0.1:8642/${'a'.repeat(3000)}`,
    '', undefined, null, 42, {},
  ]) assert.equal(installOrigin(bad), null, String(bad).slice(0, 40));
});

test('only pages of the install load in the window', () => {
  assert.equal(decide('http://127.0.0.1:8642/', ORIGIN), 'allow');
  assert.equal(decide('http://127.0.0.1:8642/teams/abc?x=1#y', ORIGIN), 'allow');
  // another port, another host name for this PC, another scheme: not the install
  assert.equal(decide('http://127.0.0.1:8643/', ORIGIN), 'browser');
  assert.equal(decide('http://localhost:8642/', ORIGIN), 'browser');
  assert.equal(decide('https://127.0.0.1:8642/', ORIGIN), 'browser');
  assert.equal(decide('http://127.0.0.1:8642@evil.example/', ORIGIN), 'refuse');
  assert.equal(decide('http://user@127.0.0.1:8642/', ORIGIN), 'refuse');
  // before the link came there is no install to allow
  assert.equal(decide('http://127.0.0.1:8642/', null), 'browser');
});

test('another web address goes to the user\'s browser, everything else is refused', () => {
  assert.equal(decide('https://docs.docker.com/get-docker/', ORIGIN), 'browser');
  assert.equal(decide('https://app.scrutifai.com/connect?a=1&b=%20x', ORIGIN), 'browser');
  for (const bad of [
    'file:///C:/Users/x/secret.txt', 'javascript:alert(1)', 'data:text/html,<b>x</b>', 'about:blank', 'blob:http://127.0.0.1:8642/1',
    'ms-settings:privacy', 'vscode://file/c:/x', 'mailto:a@b.c', 'chrome://settings', 'https://user:pw@example.com/',
    'https://example.com/a b', '', undefined, null,
  ]) assert.equal(decide(bad, ORIGIN), 'refuse', String(bad));
});

test('the address handed to the browser is the parsed one, with nothing a command line could read as more than text', () => {
  assert.equal(browserAddress('https://Example.COM/a?b=c#d'), 'https://example.com/a?b=c#d');
  assert.equal(browserAddress('https://example.com/a"b'), 'https://example.com/a%22b');
  assert.equal(browserAddress('https://example.com/a|b'), null);
  assert.equal(browserAddress('https://example.com/a^b'), 'https://example.com/a%5Eb');
  assert.equal(browserAddress('https://example.com/?q=a^b'), null);
  assert.equal(browserAddress('https://example.com/?q=`x`'), null);
  assert.equal(browserAddress('shell:startup'), null);
});

test('at most one link a second goes to the browser, the rest are dropped', () => {
  let now = 50_000;
  const may = oncePer(1000, () => now);
  assert.equal(may(), true);
  assert.equal(may(), false);
  now += 999;
  assert.equal(may(), false);
  now += 1;
  assert.equal(may(), true);
  for (let n = 0; n < 500; n++) assert.equal(may(), false, 'a page that asks in a loop');
  now += 5000;
  assert.equal(may(), true);
  assert.equal(may(), false);
  // a clock that goes back (the PC's time was set) does not close it for good
  now -= 3_600_000;
  assert.equal(may(), true);
});

test('same origin means the same scheme, host and port', () => {
  assert.equal(sameOrigin('http://127.0.0.1:8642/x', ORIGIN), true);
  assert.equal(sameOrigin('http://127.0.0.1:8642', ORIGIN), true);
  assert.equal(sameOrigin('http://127.0.0.1:8642/', ''), false);
  assert.equal(sameOrigin('ws://127.0.0.1:8642/', ORIGIN), false);
  assert.equal(sameOrigin('nonsense', ORIGIN), false);
});

test('a page of the install may use the clipboard and full screen, and nothing else', () => {
  for (const p of ['clipboard-read', 'clipboard-sanitized-write', 'fullscreen']) {
    assert.equal(permissionAllowed(p, 'http://127.0.0.1:8642/teams/1', ORIGIN), true, p);
    assert.equal(permissionAllowed(p, 'http://127.0.0.1:8642/', ORIGIN), true, p);
    assert.equal(permissionAllowed(p, 'https://example.com/', ORIGIN), false, `${p} for another site in a frame`);
    assert.equal(permissionAllowed(p, '', ORIGIN), false);
    assert.equal(permissionAllowed(p, 'http://127.0.0.1:8642/', null), false);
  }
  for (const p of ['media', 'geolocation', 'notifications', 'display-capture', 'midi', 'hid', 'usb', 'serial', 'fileSystem', 'openExternal',
    'pointerLock', 'keyboardLock', 'idle-detection', 'local-fonts', 'unknown', '', undefined]) {
    assert.equal(permissionAllowed(p, 'http://127.0.0.1:8642/', ORIGIN), false, String(p));
  }
});

test('the keys the window has no button for', () => {
  const down = (o) => ({ type: 'keyDown', ...o });
  assert.equal(keyAction(down({ key: 'F5' })), 'reload');
  assert.equal(keyAction(down({ key: 'r', control: true })), 'reload');
  assert.equal(keyAction(down({ key: 'R', control: true })), 'reload');
  assert.equal(keyAction(down({ key: 'ArrowLeft', alt: true })), 'back');
  assert.equal(keyAction(down({ key: 'ArrowRight', alt: true })), 'forward');
  assert.equal(keyAction(down({ key: 'r' })), null);
  assert.equal(keyAction(down({ key: 'ArrowLeft' })), null);
  assert.equal(keyAction(down({ key: 'r', control: true, shift: true })), null);
  assert.equal(keyAction({ type: 'keyUp', key: 'F5' }), null);
  assert.equal(keyAction(undefined), null);
});
