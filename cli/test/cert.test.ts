// This PC's own proxy certificate (src/cert.ts), with a stand-in for Docker. The real container is proven by hand
// (reports/T9-image-cli-report.md): no test here starts one.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { CERT_FILES, CERT_SCRIPT, certArgs, certsBelong, certState, makeCertificate, MIXED, publicCertificate } from '../src/cert.ts';
import type { RunResult } from '../src/env.ts';
import { tempCtx } from './helpers.ts';

const KEY = '-----BEGIN RSA PRIVATE KEY-----\nNOT-A-REAL-KEY\n-----END RSA PRIVATE KEY-----\n';
const CERT = '-----BEGIN CERTIFICATE-----\nNOT-A-REAL-CERTIFICATE\n-----END CERTIFICATE-----\n';
const IMAGE = 'scrutifai-egress:open-dev';
const ok = (stdout = ''): RunResult => ({ code: 0, stdout, stderr: '' });

/** A Docker whose `run` writes the two files into the folder mounted at /out, as the fixed script does. */
function dockerThatMakes(o: { key?: string | null; cert?: string | null; result?: RunResult } = {}) {
  return (file: string, args: string[]): RunResult => {
    if (!/docker/.test(file) || args[0] !== 'run') return ok();
    const mount = args[args.indexOf('-v') + 1]!;
    const dir = mount.slice(0, mount.lastIndexOf(':/out'));
    if (o.cert !== null) writeFileSync(join(dir, 'mitmproxy-ca-cert.pem'), o.cert ?? CERT);
    if (o.key !== null) writeFileSync(join(dir, 'mitmproxy-ca.pem'), o.key ?? KEY + CERT);
    return o.result ?? ok('made\n');
  };
}

test('the two files are the ones mitmproxy reads: the key with the certificate, and the certificate alone', () => {
  assert.deepEqual([...CERT_FILES], ['mitmproxy-ca.pem', 'mitmproxy-ca-cert.pem']);
});

test('the fixed script: one line of plain text that makes a 2048-bit CA, writes the two files and prints no key', () => {
  assert.ok(!/[\r\n"\\%`$]/.test(CERT_SCRIPT), 'nothing a command line could read as more than text');
  assert.match(CERT_SCRIPT, /key_size=2048/);
  // H15: the key signs the certificates of web sites only, never a further CA
  assert.match(CERT_SCRIPT, /BasicConstraints\(ca=True, path_length=0\), critical=True/);
  // H3: each file is written under another name that must not be there yet, then renamed
  assert.equal(CERT_SCRIPT.split('os.O_WRONLY | os.O_CREAT | os.O_EXCL').length - 1, 2);
  assert.ok(!CERT_SCRIPT.includes('O_TRUNC'));
  assert.match(CERT_SCRIPT, /key_cert_sign=True/);
  assert.match(CERT_SCRIPT, /'\/out\/mitmproxy-ca\.pem'/);
  assert.match(CERT_SCRIPT, /'\/out\/mitmproxy-ca-cert\.pem'/);
  // the key file is made for its owner only, and a file that is there is never written over
  assert.match(CERT_SCRIPT, /0o600/);
  assert.match(CERT_SCRIPT, /os\.path\.exists/);
  // the one thing it prints is a fixed word
  assert.deepEqual(CERT_SCRIPT.match(/print\([^)]*\)/g), ["print('made')"]);
  assert.ok(!/NoEncryption\(\)\)\s*\)?\s*;\s*print/.test(CERT_SCRIPT));
});

test('certArgs: an argument list for docker, with no network, the output folder mounted and nothing else', () => {
  const dir = 'C:\\Users\\Sam Lee\\.scrutifai\\local\\certs';
  assert.deepEqual(certArgs(dir, IMAGE, { platform: 'win32' }), [
    'run', '--rm', '--pull=never', '--network', 'none', '--read-only', '--cap-drop', 'ALL', '--security-opt', 'no-new-privileges',
    '--entrypoint', 'python', '-v', `${dir}:/out`, IMAGE, '-I', '-c', CERT_SCRIPT,
  ]);
  // H14: the proxy part is on the PC (it is downloaded before this step when the release says so): this call never fetches
  // Linux: the files belong to the user, not to root
  const linux = certArgs('/home/sam/.scrutifai/local/certs', IMAGE, { platform: 'linux', user: '1000:1000' });
  assert.deepEqual(linux.slice(linux.indexOf('--user'), linux.indexOf('--user') + 2), ['--user', '1000:1000']);
  // a name for the container (the hand proof uses one)
  const named = certArgs(dir, IMAGE, { platform: 'win32', name: 't9c-cert' });
  assert.deepEqual(named.slice(1, 5), ['--rm', '--pull=never', '--name', 't9c-cert']);
});

test('makeCertificate: makes the folder, runs the fixed script in the proxy image, keeps the key file private, says nothing', async () => {
  const ctx = tempCtx({ onPath: ['docker'], env: { USERNAME: 'sam' }, run: dockerThatMakes() });
  try {
    const dir = join(ctx.home, '.scrutifai', 'local', 'certs');
    const r = await makeCertificate(ctx, ctx.which('docker')!, dir, IMAGE);
    assert.deepEqual(r, { ok: true });
    assert.equal(certState(dir), 'ready');
    const run = ctx.ran.find((x) => x.args[0] === 'run')!;
    assert.deepEqual(run.args, certArgs(dir, IMAGE, { platform: 'win32' }));
    // the key file is made private right after, by icacls at its full path
    const acl = ctx.ran[ctx.ran.indexOf(run) + 1]!;
    assert.equal(acl.file, 'C:\\Windows\\System32\\icacls.exe');
    assert.deepEqual(acl.args, [join(dir, 'mitmproxy-ca.pem'), '/inheritance:r', '/grant:r', 'sam:F']);
    // nothing of the key is printed or handed to a command
    assert.deepEqual(ctx.lines, []);
    assert.ok(!JSON.stringify(ctx.ran).includes('NOT-A-REAL-KEY'));
    assert.equal(publicCertificate(dir), CERT);
  } finally { ctx.cleanup(); }
});

test('makeCertificate: when Docker fails, it says what Docker said and leaves no half-made file', async () => {
  let dir = '';
  const ctx = tempCtx({ onPath: ['docker'], run: (file, args) => {
    if (!/docker/.test(file) || args[0] !== 'run') return ok();
    // the script stopped half way: the files it was writing still have their other names
    for (const f of CERT_FILES) writeFileSync(join(dir, `${f}.tmp`), 'half');
    return { code: 1, stdout: '', stderr: 'boom\nno space left on device\n' };
  } });
  try {
    dir = join(ctx.home, '.scrutifai', 'local', 'certs');
    const r = await makeCertificate(ctx, ctx.which('docker')!, dir, IMAGE);
    assert.equal(r.ok, false);
    assert.match((r as { why: string }).why, /no space left on device/);
    assert.equal(certState(dir), 'none');
    assert.deepEqual(readdirSync(dir), []);
  } finally { ctx.cleanup(); }
});

test('H3: another start made the certificate a moment before: this one keeps it and counts it as made', async () => {
  // The script ends with "a certificate is already there" when the files appeared while it started.
  const ctx = tempCtx({ onPath: ['docker'], run: dockerThatMakes({ result: { code: 1, stdout: '', stderr: 'a certificate is already there' } }) });
  try {
    const dir = join(ctx.home, '.scrutifai', 'local', 'certs');
    assert.deepEqual(await makeCertificate(ctx, ctx.which('docker')!, dir, IMAGE), { ok: true });
    assert.equal(certState(dir), 'ready');
    assert.equal(readFileSync(join(dir, 'mitmproxy-ca.pem'), 'utf8'), KEY + CERT);
    assert.equal(publicCertificate(dir), CERT);
  } finally { ctx.cleanup(); }
});

test('H3: a failed run takes away only what it was writing, never a finished file of another start', async () => {
  // one finished file of another start is there when this run fails: it is left for that start to finish
  let dir = '';
  const ctx = tempCtx({ onPath: ['docker'], run: (file, args) => {
    if (!/docker/.test(file) || args[0] !== 'run') return ok();
    writeFileSync(join(dir, 'mitmproxy-ca-cert.pem'), CERT);
    writeFileSync(join(dir, 'mitmproxy-ca.pem.tmp'), 'half');
    return { code: 1, stdout: '', stderr: 'a certificate is already there' };
  } });
  try {
    dir = join(ctx.home, '.scrutifai', 'local', 'certs');
    const r = await makeCertificate(ctx, ctx.which('docker')!, dir, IMAGE);
    assert.equal(r.ok, false);
    assert.deepEqual(readdirSync(dir), ['mitmproxy-ca-cert.pem']);
  } finally { ctx.cleanup(); }
});

test('H3: a file left half written by a start that was cut off does not stop the next one', async () => {
  let seen: string[] = ['?'];
  let dir = '';
  const make = dockerThatMakes();
  const ctx = tempCtx({ onPath: ['docker'], run: (file, args) => { if (args[0] === 'run') seen = readdirSync(dir); return make(file, args); } });
  try {
    dir = join(ctx.home, '.scrutifai', 'local', 'certs');
    mkdirSync(dir, { recursive: true });
    for (const f of CERT_FILES) writeFileSync(join(dir, `${f}.tmp`), 'half');
    assert.deepEqual(await makeCertificate(ctx, ctx.which('docker')!, dir, IMAGE), { ok: true });
    assert.deepEqual(seen, [], 'the script makes its files anew: the other names must be free');
  } finally { ctx.cleanup(); }
});

const OTHER = '-----BEGIN CERTIFICATE-----\nANOTHER-CERTIFICATE\n-----END CERTIFICATE-----\n';

test('H3: a key file and a certificate file that do not belong together are never taken', async () => {
  const ctx = tempCtx({ onPath: ['docker'], run: dockerThatMakes({ key: KEY + CERT, cert: OTHER }) });
  try {
    const dir = join(ctx.home, '.scrutifai', 'local', 'certs');
    const r = await makeCertificate(ctx, ctx.which('docker')!, dir, IMAGE);
    assert.deepEqual(r, { ok: false, why: 'The two files it made do not belong together.' });
    assert.equal(certState(dir), 'none');
    // files that are there: the same check, for the image step and for the start
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, 'mitmproxy-ca.pem'), KEY + CERT);
    writeFileSync(join(dir, 'mitmproxy-ca-cert.pem'), OTHER);
    assert.equal(certsBelong(dir), false);
    assert.throws(() => publicCertificate(dir), (e: Error) => e.message === MIXED);
    writeFileSync(join(dir, 'mitmproxy-ca-cert.pem'), CERT.replace(/\n/g, '\r\n'));
    assert.equal(certsBelong(dir), true, 'line ends do not count');
    writeFileSync(join(dir, 'mitmproxy-ca.pem'), KEY); // a key with no certificate in it
    assert.equal(certsBelong(dir), false);
    assert.equal(MIXED, 'The two certificate files do not belong together: the certificate in the key file is not the one in the other file.');
  } finally { ctx.cleanup(); }
});

test('makeCertificate: a result that is not a key and a certificate is not kept', async () => {
  for (const world of [{ key: 'nonsense' }, { cert: 'nonsense' }, { cert: KEY + CERT }, { key: null }]) {
    const ctx = tempCtx({ onPath: ['docker'], run: dockerThatMakes(world) });
    try {
      const dir = join(ctx.home, '.scrutifai', 'local', 'certs');
      const r = await makeCertificate(ctx, ctx.which('docker')!, dir, IMAGE);
      assert.equal(r.ok, false, JSON.stringify(world));
      assert.equal(certState(dir), 'none');
      assert.ok(!JSON.stringify(r).includes('NOT-A-REAL-KEY'));
    } finally { ctx.cleanup(); }
  }
});

test('makeCertificate never writes over files that are there', async () => {
  const ctx = tempCtx({ onPath: ['docker'], run: dockerThatMakes() });
  try {
    const dir = join(ctx.home, '.scrutifai', 'local', 'certs');
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, 'mitmproxy-ca.pem'), 'OLD ' + KEY + CERT);
    writeFileSync(join(dir, 'mitmproxy-ca-cert.pem'), CERT);
    assert.equal((await makeCertificate(ctx, ctx.which('docker')!, dir, IMAGE)).ok, false);
    assert.equal(ctx.ran.length, 0);
    assert.ok(readFileSync(join(dir, 'mitmproxy-ca.pem'), 'utf8').startsWith('OLD '));
    // one of the two alone is not touched either
    const half = join(ctx.home, 'half');
    mkdirSync(half);
    writeFileSync(join(half, 'mitmproxy-ca-cert.pem'), CERT);
    assert.equal(certState(half), 'broken');
    assert.equal((await makeCertificate(ctx, ctx.which('docker')!, half, IMAGE)).ok, false);
    assert.ok(existsSync(join(half, 'mitmproxy-ca-cert.pem')));
  } finally { ctx.cleanup(); }
});

test('certState: ready with both files, none with neither, broken with one', () => {
  const ctx = tempCtx();
  try {
    const dir = join(ctx.home, 'certs');
    assert.equal(certState(dir), 'none');
    mkdirSync(dir, { recursive: true });
    assert.equal(certState(dir), 'none');
    writeFileSync(join(dir, 'mitmproxy-ca.pem'), KEY + CERT);
    assert.equal(certState(dir), 'broken');
    writeFileSync(join(dir, 'mitmproxy-ca-cert.pem'), CERT);
    assert.equal(certState(dir), 'ready');
  } finally { ctx.cleanup(); }
});

test('publicCertificate: the certificate alone, and never a file that holds a private key', () => {
  const ctx = tempCtx();
  try {
    const dir = join(ctx.home, 'certs');
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, 'mitmproxy-ca.pem'), KEY + CERT);
    writeFileSync(join(dir, 'mitmproxy-ca-cert.pem'), CERT);
    assert.equal(publicCertificate(dir), CERT);
    writeFileSync(join(dir, 'mitmproxy-ca-cert.pem'), KEY + CERT);
    assert.throws(() => publicCertificate(dir), /holds a private key/);
    assert.ok(!(() => { try { publicCertificate(dir); return ''; } catch (e) { return (e as Error).message; } })().includes('NOT-A-REAL-KEY'));
    writeFileSync(join(dir, 'mitmproxy-ca-cert.pem'), 'hello');
    assert.throws(() => publicCertificate(dir), /is not a certificate/);
    writeFileSync(join(dir, 'mitmproxy-ca-cert.pem'), CERT.repeat(2000));
    assert.throws(() => publicCertificate(dir), /is not a certificate/);
  } finally { ctx.cleanup(); }
});
