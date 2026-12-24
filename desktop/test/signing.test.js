// Signing the installer (scripts/signing.cjs): the settings that switch it on, and the check after the build.
// No file is signed here and no certificate is made. The check is run against real files of this PC: the Node that
// runs the tests (signed by its maker) and a file nobody signed.
'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { signingFrom, signatureOf, checkSigned, TIMESTAMP } = require('../scripts/signing.cjs');

const BUILD = fs.readFileSync(path.join(__dirname, '..', 'scripts', 'build-installer.cjs'), 'utf8');
const THUMB = 'A1B2C3D4E5F60718293A4B5C6D7E8F9001020304';
const answer = (stdout, more = {}) => (file, args, options) => { answer.last = { file, args, options }; return { status: 0, stdout, stderr: '', ...more }; };
const env = { SystemRoot: 'C:\\Windows' };

test('no certificate named: the build stays unsigned, whatever else is set', () => {
  assert.equal(signingFrom({}), null);
  assert.equal(signingFrom({ SCRUTIFAI_SIGN_SUBJECT: '  ', SCRUTIFAI_SIGN_SHA1: '' }), null);
  assert.equal(signingFrom({ SCRUTIFAI_SIGN_TIMESTAMP: 'http://example.com/ts' }), null);
});

test('a named certificate becomes electron-builder\'s settings: from the store, one sha256 signature, with a time stamp', () => {
  const s = signingFrom({ SCRUTIFAI_SIGN_SUBJECT: ' Example Ltd ' });
  assert.deepEqual(s, { subject: 'Example Ltd', sha1: '', config: { win: { signtoolOptions: { signingHashAlgorithms: ['sha256'], rfc3161TimeStampServer: TIMESTAMP, certificateSubjectName: 'Example Ltd' } } } });
  const t = signingFrom({ SCRUTIFAI_SIGN_SHA1: 'a1 b2 c3 d4 e5 f6 07 18 29 3a 4b 5c 6d 7e 8f 90 01 02 03 04', SCRUTIFAI_SIGN_TIMESTAMP: 'https://ts.example.com/rfc3161' });
  assert.deepEqual(t.config.win.signtoolOptions, { signingHashAlgorithms: ['sha256'], rfc3161TimeStampServer: 'https://ts.example.com/rfc3161', certificateSha1: THUMB });
  // no certificate file, no password: the settings can name only a certificate of the store
  for (const key of ['certificateFile', 'certificatePassword', 'sign']) assert.ok(!(key in s.config.win.signtoolOptions), key);
});

test('a setting that cannot be right stops the build before anything is built', () => {
  assert.throws(() => signingFrom({ SCRUTIFAI_SIGN_SHA1: 'abc' }), /40 characters/);
  assert.throws(() => signingFrom({ SCRUTIFAI_SIGN_SHA1: `${THUMB}00` }), /40 characters/);
  assert.throws(() => signingFrom({ SCRUTIFAI_SIGN_SUBJECT: 'Example" /f other.pfx' }), /without double quotes/);
  assert.throws(() => signingFrom({ SCRUTIFAI_SIGN_SUBJECT: 'Example\nLtd' }), /one line/);
  for (const bad of ['time.certum.pl', 'file:///c:/x', 'http://a b', 'javascript:1']) {
    assert.throws(() => signingFrom({ SCRUTIFAI_SIGN_SUBJECT: 'Example Ltd', SCRUTIFAI_SIGN_TIMESTAMP: bad }), /time stamp server/, bad);
  }
});

test('the build script signs only with these settings and checks the app and the installer after', () => {
  assert.match(BUILD, /signing = signingFrom\(process\.env\)/);
  assert.match(BUILD, /\.\.\.\(signing \? \{ config: signing\.config \} : \{\}\)/);
  assert.match(BUILD, /for \(const f of \[app, \.\.\.installers\]\) console\.log\(`signed \$\{f\}: \$\{checkSigned\(f, signing\)\.subject\}`\)/);
  assert.match(BUILD, /if \(installers\.length === 0\) throw/);
  // package.json names no certificate: a build without the settings is unsigned on every PC
  const pkg = JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'package.json'), 'utf8'));
  assert.ok(!('signtoolOptions' in pkg.build.win) && !('azureSignOptions' in pkg.build.win));
  assert.ok(!/CSC_LINK|CSC_KEY_PASSWORD|certificatePassword|\.pfx/i.test(BUILD + JSON.stringify(pkg)));
});

test('the check asks Windows with one fixed command, and the file\'s path is never part of it', () => {
  const s = signatureOf('C:\\x\\a\'; calc; \'.exe', { run: answer(`Valid\r\nAuthenticode\r\n${THUMB.toLowerCase()}\r\nCN=Example Ltd, O=Example Ltd, C=GB\r\nCN=Some TSA\r\n`), env });
  assert.deepEqual(s, { status: 'Valid', type: 'Authenticode', sha1: THUMB, subject: 'CN=Example Ltd, O=Example Ltd, C=GB', stamped: true });
  const { file, args, options } = answer.last;
  assert.equal(file, 'C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe');
  assert.ok(!args.join(' ').includes('calc'));
  assert.equal(options.env.SCRUTIFAI_CHECK_FILE, 'C:\\x\\a\'; calc; \'.exe');
  assert.equal(options.shell, false);
  assert.match(args[3], /^\$ErrorActionPreference = 'Stop'; /);
  // a build started from PowerShell 7: its module folders do not reach Windows' own PowerShell
  signatureOf('C:\\x\\a.exe', { run: answer('Valid\n'), env: { ...env, PSModulePath: 'C:\\Program Files\\PowerShell\\7\\Modules' } });
  assert.ok(!Object.keys(answer.last.options.env).some((k) => k.toLowerCase() === 'psmodulepath'));
  assert.throws(() => signatureOf('C:\\x\\a.exe', { run: answer('', { status: 1, stderr: 'no' }), env }), /could not be checked/);
  assert.throws(() => signatureOf('C:\\x\\a.exe', { run: answer('\r\n'), env }), /gave no answer/);
  assert.throws(() => signatureOf('C:\\x\\a.exe', { run: answer('Valid\n'), env: {} }), /Windows folder/);
});

test('a file counts as signed only when Windows calls it valid, signed itself, by the named certificate, with a time stamp', () => {
  const signing = signingFrom({ SCRUTIFAI_SIGN_SUBJECT: 'Example Ltd', SCRUTIFAI_SIGN_SHA1: THUMB });
  const says = (lines) => ({ run: answer(lines.join('\r\n')), env });
  const good = ['Valid', 'Authenticode', THUMB, 'CN=Example Ltd, O=Example Ltd, C=GB', 'CN=Some TSA'];
  assert.equal(checkSigned('C:\\x\\a.exe', signing, says(good)).status, 'Valid');
  for (const [lines, why] of [
    [['NotSigned', 'None', '', '', ''], /not validly signed \(Windows says: NotSigned\)/],
    [['UnknownError', 'Authenticode', THUMB, good[3], good[4]], /not validly signed \(Windows says: UnknownError\)/], // a certificate Windows does not trust
    [['HashMismatch', 'Authenticode', THUMB, good[3], good[4]], /not validly signed/],
    [['Valid', 'Catalog', THUMB, good[3], good[4]], /no signature of its own/],
    [['Valid', 'Authenticode', THUMB.replace('A1', 'FF'), good[3], good[4]], /another certificate/],
    [['Valid', 'Authenticode', THUMB, 'CN=Somebody Else, C=GB', good[4]], /not by "Example Ltd"/],
    [['Valid', 'Authenticode', THUMB, good[3], ''], /without a time stamp/],
  ]) assert.throws(() => checkSigned('C:\\x\\a.exe', signing, says(lines)), why, lines.join('|'));
});

test('on this PC: the running Node is signed by its maker, a file nobody signed is not', { skip: process.platform !== 'win32' }, () => {
  const node = signatureOf(process.execPath);
  assert.equal(node.status, 'Valid');
  assert.equal(node.type, 'Authenticode');
  assert.match(node.sha1, /^[0-9A-F]{40}$/);
  assert.ok(node.stamped);
  assert.match(checkSigned(process.execPath, { subject: 'OpenJS Foundation', sha1: '' }).subject, /OpenJS Foundation/);
  assert.throws(() => checkSigned(process.execPath, { subject: 'Example Ltd', sha1: '' }), /not by "Example Ltd"/);
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'scrutifai-sign-'));
  try {
    const plain = path.join(dir, 'plain.exe');
    fs.writeFileSync(plain, 'MZ nobody signed this');
    assert.throws(() => checkSigned(plain, { subject: 'OpenJS Foundation', sha1: '' }), /not validly signed/);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});
