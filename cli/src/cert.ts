// This PC's own proxy certificate. Every computer reaches the internet through the install's proxy (mitmproxy), and
// trusts the certificate the proxy signs with. Each install makes its own, once, at the first `scrutifai up`: no two
// PCs share a private key.
//
// No new program on the PC: the certificate is made inside a container of the proxy image, which has Python with
// the `cryptography` package. The container has no network, a read-only file system, and one folder of the PC
// mounted: ~/.scrutifai/local/certs. It runs one fixed script (CERT_SCRIPT), never text from anywhere else.
//
//   mitmproxy-ca.pem       the private key and the certificate (what mitmproxy reads). Only the user may read it.
//   mitmproxy-ca-cert.pem  the certificate alone. This one goes into the PC's own desktop image.
//
// The private key is never printed, never put on a command line and never copied into an image.
import { existsSync, mkdirSync, readFileSync, rmSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { dk, lastLines, makePrivate } from './docker.ts';
import type { Ctx } from './env.ts';

/** The key with the certificate, then the certificate alone. */
export const CERT_FILES = ['mitmproxy-ca.pem', 'mitmproxy-ca-cert.pem'] as const;
const [KEY_FILE, PUBLIC_FILE] = CERT_FILES;
const PEM_MAX = 64 * 1024;

// One line with no double quote, backslash, percent or dollar sign: it is one argument of `python -c`, and nothing
// in it can be read as more than text by anything on the way. It writes each file under another name first, so a
// stop half way leaves no half-written file, and it never writes over a file that is there: not a finished one
// (the check at its start) and not one another start is writing (the other name must not be there yet).
// path_length=0: the key signs the certificates of web sites only, never a further CA.
export const CERT_SCRIPT = [
  'import datetime, os, sys',
  'from cryptography import x509',
  'from cryptography.hazmat.primitives import hashes, serialization',
  'from cryptography.hazmat.primitives.asymmetric import rsa',
  'from cryptography.x509.oid import NameOID',
  "key_path = '/out/mitmproxy-ca.pem'",
  "cert_path = '/out/mitmproxy-ca-cert.pem'",
  "sys.exit('a certificate is already there') if os.path.exists(key_path) or os.path.exists(cert_path) else None",
  'key = rsa.generate_private_key(public_exponent=65537, key_size=2048)',
  "name = x509.Name([x509.NameAttribute(NameOID.COMMON_NAME, 'ScrutifAI on this PC'), x509.NameAttribute(NameOID.ORGANIZATION_NAME, 'ScrutifAI')])",
  'now = datetime.datetime.now(datetime.timezone.utc)',
  'builder = x509.CertificateBuilder().subject_name(name).issuer_name(name).public_key(key.public_key()).serial_number(x509.random_serial_number())',
  'builder = builder.not_valid_before(now - datetime.timedelta(days=2)).not_valid_after(now + datetime.timedelta(days=3650))',
  'builder = builder.add_extension(x509.BasicConstraints(ca=True, path_length=0), critical=True)',
  'builder = builder.add_extension(x509.KeyUsage(digital_signature=False, content_commitment=False, key_encipherment=False, data_encipherment=False, key_agreement=False, key_cert_sign=True, crl_sign=True, encipher_only=False, decipher_only=False), critical=True)',
  'builder = builder.add_extension(x509.SubjectKeyIdentifier.from_public_key(key.public_key()), critical=False)',
  'cert = builder.sign(key, hashes.SHA256())',
  'cert_pem = cert.public_bytes(serialization.Encoding.PEM)',
  'key_pem = key.private_bytes(serialization.Encoding.PEM, serialization.PrivateFormat.TraditionalOpenSSL, serialization.NoEncryption())',
  "fd = os.open(cert_path + '.tmp', os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o644)",
  'os.write(fd, cert_pem)',
  'os.close(fd)',
  "fd = os.open(key_path + '.tmp', os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o600)",
  'os.write(fd, key_pem + cert_pem)',
  'os.close(fd)',
  "os.replace(cert_path + '.tmp', cert_path)",
  "os.replace(key_path + '.tmp', key_path)",
  "print('made')",
].join('; ');

/** The arguments of the one `docker run` that makes the certificate. `user` (Linux): the files belong to the user.
 *  `name`: a name for the container. `--pull=never`: the proxy part is on the PC by now (`up` checks, and downloads
 *  it first when the release says so), so this call never fetches anything by itself. */
export function certArgs(dir: string, image: string, o: { platform: NodeJS.Platform; user?: string; name?: string }): string[] {
  return [
    'run', '--rm', '--pull=never', ...(o.name ? ['--name', o.name] : []),
    '--network', 'none', '--read-only', '--cap-drop', 'ALL', '--security-opt', 'no-new-privileges',
    ...(o.platform !== 'win32' && o.user ? ['--user', o.user] : []),
    '--entrypoint', 'python', '-v', `${dir}:/out`, image, '-I', '-c', CERT_SCRIPT,
  ];
}

function pem(path: string): string | null {
  try { return statSync(path).size <= PEM_MAX ? readFileSync(path, 'utf8') : null; } catch { return null; }
}
const holdsKey = (t: string) => t.includes('PRIVATE KEY');
const holdsCert = (t: string) => t.includes('-----BEGIN CERTIFICATE-----') && t.includes('-----END CERTIFICATE-----');

/** The certificate of a PEM text, without its line ends. null: there is none. */
function certBody(t: string | null): string | null {
  const m = t === null ? null : /-----BEGIN CERTIFICATE-----([\s\S]*?)-----END CERTIFICATE-----/.exec(t);
  return m ? m[1]!.replace(/\s+/g, '') : null;
}

export const NOT_A_PAIR = `${KEY_FILE} must hold the private key and the certificate, and ${PUBLIC_FILE} the certificate alone.`;

/** The first file holds a private key and a certificate, the second a certificate and no key. */
export function certPair(dir: string): boolean {
  const key = pem(join(dir, KEY_FILE));
  const cert = pem(join(dir, PUBLIC_FILE));
  return Boolean(key && cert && holdsKey(key) && holdsCert(key) && holdsCert(cert) && !holdsKey(cert));
}

export const MIXED = 'The two certificate files do not belong together: the certificate in the key file is not the one in the other file.';

/** The certificate in the key file is the one in the other file. With two that differ, the computers would trust
 *  one certificate while the proxy signs with the other, and every secure page would fail without a word. */
export function certsBelong(dir: string): boolean {
  const inKey = certBody(pem(join(dir, KEY_FILE)));
  return inKey !== null && inKey === certBody(pem(join(dir, PUBLIC_FILE)));
}

/** `ready`: both files are there. `none`: neither is. `broken`: one of the two is missing. */
export function certState(dir: string): 'ready' | 'none' | 'broken' {
  const n = CERT_FILES.filter((f) => existsSync(join(dir, f))).length;
  return n === CERT_FILES.length ? 'ready' : n === 0 ? 'none' : 'broken';
}

/** The certificate alone, as text: what goes into the PC's own desktop image. Throws when the file is not a
 *  certificate, or holds a private key (then it is the wrong file, and it must never reach an image). */
export function publicCertificate(dir: string): string {
  const path = join(dir, PUBLIC_FILE);
  const t = pem(path);
  if (t !== null && holdsKey(t)) throw new Error(`${path} holds a private key. It must hold the certificate alone.`);
  if (t === null || !holdsCert(t)) throw new Error(`${path} is not a certificate.`);
  if (!certsBelong(dir)) throw new Error(MIXED);
  return t;
}

/** Make this PC's certificate in `dir` with a container of the proxy image. Only when neither file is there: a
 *  certificate is never written over (the desktop image is built with it). `why` is for the person at the PC. */
export async function makeCertificate(ctx: Ctx, docker: string, dir: string, image: string, o: { name?: string } = {}):
  Promise<{ ok: true } | { ok: false; why: string }> {
  if (certState(dir) !== 'none') return { ok: false, why: 'There are certificate files already.' };
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  const user = ctx.platform !== 'win32' && typeof process.getuid === 'function' && typeof process.getgid === 'function'
    ? `${process.getuid()}:${process.getgid()}` : undefined;
  const tmps = CERT_FILES.map((f) => join(dir, `${f}.tmp`));
  // What a start that was cut off left half written. The script makes its files anew under these names.
  for (const p of tmps) rmSync(p, { force: true });
  const r = await dk(ctx, docker, certArgs(dir, image, { platform: ctx.platform, user, name: o.name }));
  const pair = certPair(dir);
  if (r.code !== 0) {
    // Only what this run was writing is taken away. A finished file is another start's: when that start made both
    // a moment before (the script then ends with "a certificate is already there"), they are this PC's certificate.
    for (const p of tmps) rmSync(p, { force: true });
    if (!(pair && certsBelong(dir))) return { ok: false, why: lastLines(r.stderr || r.stdout, 4) || 'Docker gave no reason.' };
  } else if (!pair || !certsBelong(dir)) {
    // Nothing half made stays: the next start tries again from nothing.
    for (const f of CERT_FILES) for (const p of [join(dir, f), join(dir, `${f}.tmp`)]) rmSync(p, { force: true });
    return { ok: false, why: pair ? 'The two files it made do not belong together.' : 'The files it made are not a key and a certificate.' };
  }
  await makePrivate(ctx, join(dir, KEY_FILE));
  return { ok: true };
}
