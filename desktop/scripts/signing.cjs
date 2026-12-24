// Signing the installer and the app (scripts/build-installer.cjs). Nothing here signs a file: electron-builder does,
// with Windows' signtool and a certificate that is in this PC's certificate store. A cloud certificate (Certum
// SimplySign) is in the store while its desktop program is signed in, a card or USB token through its driver.
// No certificate file and no password is read, and none belongs in the repository.
//
// Signing is off until one of two settings names the certificate:
//
//   SCRUTIFAI_SIGN_SUBJECT     the certificate's subject name, as it is written in the certificate (the company's
//                              legal name)
//   SCRUTIFAI_SIGN_SHA1        the certificate's thumbprint (40 characters), when two certificates have that name
//   SCRUTIFAI_SIGN_TIMESTAMP   the time stamp server, when it is not the one below
//
// With signing on, the build fails when the certificate is not in the store or signtool fails, and after the build
// this script asks Windows about each signed program. A program Windows does not call validly signed by that
// certificate fails the build: no file is called signed because a setting said so.
'use strict';

const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { checkEnv } = require('./carry.cjs');

const TIMESTAMP = 'http://time.certum.pl';

/** What the `SCRUTIFAI_SIGN_*` settings ask for: null when no certificate is named (the build stays unsigned), else
 *  `{ config, subject, sha1 }` with the electron-builder settings in `config`. Throws on a value that cannot be
 *  right, before anything is built. */
function signingFrom(env) {
  const subject = String(env.SCRUTIFAI_SIGN_SUBJECT ?? '').trim();
  const sha1 = String(env.SCRUTIFAI_SIGN_SHA1 ?? '').replace(/[\s:]/g, '').toUpperCase();
  const stamp = String(env.SCRUTIFAI_SIGN_TIMESTAMP ?? '').trim() || TIMESTAMP;
  if (!subject && !sha1) return null;
  if (/["\r\n\0]/.test(subject)) throw new Error('SCRUTIFAI_SIGN_SUBJECT must be the name in the certificate, on one line and without double quotes.');
  if (sha1 && !/^[0-9A-F]{40}$/.test(sha1)) throw new Error('SCRUTIFAI_SIGN_SHA1 must be the 40 characters of the certificate\'s thumbprint.');
  let url = null;
  try { url = new URL(stamp); } catch { /* said below */ }
  if (!url || (url.protocol !== 'http:' && url.protocol !== 'https:') || /\s/.test(stamp)) throw new Error('SCRUTIFAI_SIGN_TIMESTAMP must be the http or https address of a time stamp server.');
  // sha256 only: one signature a file. The old sha1 form doubles the count against a cloud certificate's limit.
  const signtoolOptions = { signingHashAlgorithms: ['sha256'], rfc3161TimeStampServer: stamp };
  if (subject) signtoolOptions.certificateSubjectName = subject;
  if (sha1) signtoolOptions.certificateSha1 = sha1;
  return { config: { win: { signtoolOptions } }, subject, sha1 };
}

// One fixed command: the file's path reaches it through the environment, never as part of the text.
const SIGNATURE_COMMAND = '$ErrorActionPreference = \'Stop\'; $s = Get-AuthenticodeSignature -LiteralPath $env:SCRUTIFAI_CHECK_FILE; '
  + 'foreach ($v in @($s.Status, $s.SignatureType, $s.SignerCertificate.Thumbprint, $s.SignerCertificate.Subject, $s.TimeStamperCertificate.Subject)) { [Console]::Out.WriteLine([string]$v) }';

/** What Windows says about the signature of `file`: `{ status, type, sha1, subject, stamped }`. Throws when Windows
 *  could not be asked. Nothing is looked up by this script itself. `o.run`, `o.env`: tests. */
function signatureOf(file, o = {}) {
  const env = o.env ?? process.env;
  const windows = env.SystemRoot || env.SYSTEMROOT || env.windir || env.WINDIR;
  if (!windows || !path.win32.isAbsolute(windows)) throw new Error('the Windows folder is not known (SystemRoot): the signature could not be checked');
  const shell = path.win32.join(windows, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
  const r = (o.run ?? spawnSync)(shell, ['-NoProfile', '-NonInteractive', '-Command', SIGNATURE_COMMAND],
    { env: checkEnv(env, file), encoding: 'utf8', shell: false, windowsHide: true, timeout: 120_000 });
  if (r.error || r.status !== 0) {
    throw new Error(`the signature of ${file} could not be checked with ${shell}: ${r.error ? r.error.message : String(r.stderr || `exit code ${r.status}`).trim()}`);
  }
  const [status = '', type = '', sha1 = '', subject = '', stamper = ''] = String(r.stdout || '').split(/\r?\n/).map((l) => l.trim());
  if (!status) throw new Error(`the check of the signature of ${file} gave no answer`);
  return { status, type, sha1: sha1.toUpperCase(), subject, stamped: stamper !== '' };
}

/** Throws unless `file` carries a valid signature of its own, with a time stamp, made with the certificate that
 *  `signing` (from `signingFrom`) names. Returns what Windows said. */
function checkSigned(file, signing, o = {}) {
  const s = signatureOf(file, o);
  if (s.status !== 'Valid') throw new Error(`${file} is not validly signed (Windows says: ${s.status}).`);
  if (s.type !== 'Authenticode') throw new Error(`${file} has no signature of its own (Windows says: ${s.type}).`);
  if (signing.sha1 && s.sha1 !== signing.sha1) throw new Error(`${file} is signed with another certificate (${s.sha1}) than the one named (${signing.sha1}).`);
  if (signing.subject && !s.subject.toLowerCase().includes(signing.subject.toLowerCase())) throw new Error(`${file} is signed by "${s.subject}", not by "${signing.subject}".`);
  if (!s.stamped) throw new Error(`${file} is signed without a time stamp: the signature would end with the certificate.`);
  return s;
}

module.exports = { signingFrom, signatureOf, checkSigned, TIMESTAMP };
