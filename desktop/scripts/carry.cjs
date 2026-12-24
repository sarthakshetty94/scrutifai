// What the app carries of the command-line tool, and the checks of a tree that holds it. Used by
// scripts/prepare-resources.mjs (it fills desktop/resources) and scripts/after-pack.cjs (it fills the packed app's
// resources). test/resources.test.js runs it with stand-in folders.
//
// With the tool goes the list of programs a computer can have: cli/images, which cli/scripts/copy-assets.mjs makes
// from the repository's images/ folder (the two pieces of Dockerfile text in images/local, and images/packs). The
// tool reads it when it builds this PC's own desktop image at the first start. In a packed app the tool finds it in
// its own folder, resources/cli/images (cli/src/packs.ts imagesDir).
//
// Every copy here is file for file, as bytes. Nothing is converted: the scripts of the packs run inside Linux and
// must keep their line feeds.
'use strict';

const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const { spawnSync } = require('node:child_process');

/** The files that make an images folder one the tool can use (cli/src/packs.ts holdsImages). */
const IMAGES_NEEDED = ['local/certificate.dockerfile', 'local/finish.dockerfile', 'packs/lib.sh', 'packs/finish.sh'];
/** A pack's id (cli/src/packs.ts PACK_ID). */
const PACK_ID = /^[a-z0-9][a-z0-9-]{0,39}$/;
const NODE_NEEDED = ['node/node.exe', 'node/npm.cmd', 'node/node_modules/npm/bin/npm-cli.js', 'node/node_modules/npm/npmrc'];
/** npm's built-in settings file (node_modules/npm/npmrc), as the app carries it: what Node's own installer for
 *  Windows writes there, and nothing of the PC the app was built on (a registry, a token). */
const NPMRC = 'prefix=${APPDATA}\\npm\n';
/** Who signs the node.exe that nodejs.org gives out. */
const NODE_SIGNER = 'OpenJS Foundation';
const CLI_NEEDED = ['cli/dist/index.js', 'cli/package.json', 'cli/compose/docker-compose.yml', 'cli/assets/scrutifai.ico'];

const isFile = (p) => { try { return fs.lstatSync(p).isFile(); } catch { return false; } };
const under = (root, rel) => path.join(root, ...rel.split('/'));

/** Put a copy of the folder `from` at `to`, in place of what was there. */
function copyTree(from, to) {
  fs.rmSync(to, { recursive: true, force: true });
  fs.cpSync(from, to, { recursive: true });
}

/** What an images folder holds: `{ packs, files }` (the ids of its packs, and how many files it has), or null when
 *  the folder is not there. Throws when it is half there, or when a file that runs inside Linux (a script, a piece
 *  of Dockerfile) has Windows line ends: such an app would fail at every first start. */
function readImages(dir) {
  if (!fs.existsSync(dir)) return null;
  const missing = IMAGES_NEEDED.filter((f) => !isFile(under(dir, f)));
  if (missing.length) throw new Error(`the list of programs in ${dir} is not complete: no ${missing.join(', ')}`);
  let files = 0;
  let bytes = 0;
  const walk = (d, rel) => {
    for (const e of fs.readdirSync(d, { withFileTypes: true })) {
      const at = rel ? `${rel}/${e.name}` : e.name;
      if (e.isDirectory()) { walk(path.join(d, e.name), at); continue; }
      files += 1;
      bytes += fs.statSync(path.join(d, e.name)).size;
      if (/\.(sh|dockerfile)$/.test(e.name) && fs.readFileSync(path.join(d, e.name)).includes(13)) {
        throw new Error(`${at} in ${dir} has Windows line ends. It runs inside Linux and must keep its line feeds: `
          + 'check the repository out with line feeds for images/ (.gitattributes: images/** text eol=lf).');
      }
    }
  };
  walk(dir, '');
  const packs = fs.readdirSync(path.join(dir, 'packs'), { withFileTypes: true })
    .filter((e) => e.isDirectory() && PACK_ID.test(e.name) && isFile(path.join(dir, 'packs', e.name, 'pack.json')) && isFile(path.join(dir, 'packs', e.name, 'install.sh')))
    .map((e) => e.name).sort();
  return { packs, files, bytes };
}

/** One line for the person who builds: what the app carries as its list of programs. */
function imagesLine(images) {
  return `  the list of programs: ${images.packs.length} program packs, ${images.files} files, ${images.bytes} bytes in cli/images`;
}

/** The SHA-256 of a file, in hex. */
function sha256Of(file) {
  return crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex');
}

/** Write npm's built-in settings file in the carried Node (`nodeDir`: resources/node) from the fixed text. */
function writeNpmrc(nodeDir) {
  fs.writeFileSync(path.join(nodeDir, 'node_modules', 'npm', 'npmrc'), NPMRC);
}

// One fixed command: the file's path reaches it through the environment, never as part of the text. An error
// stops it with a code that is not 0, so the build shows what Windows said in place of an empty answer.
const SIGNATURE_COMMAND = '$ErrorActionPreference = \'Stop\'; $s = Get-AuthenticodeSignature -LiteralPath $env:SCRUTIFAI_CHECK_FILE; '
  + '[Console]::Out.WriteLine([string]$s.Status); [Console]::Out.WriteLine([string]$s.SignerCertificate.Subject)';

/** The environment for a signature check of `file` by Windows' own PowerShell: `env` without PSModulePath, plus the
 *  file's path. A build started from PowerShell 7 has PowerShell 7's module folders in PSModulePath, and Windows'
 *  own PowerShell then cannot load its `Get-AuthenticodeSignature`. Without the setting it uses its own folders. */
function checkEnv(env, file) {
  const out = {};
  for (const [name, value] of Object.entries(env)) if (name.toLowerCase() !== 'psmodulepath') out[name] = value;
  out.SCRUTIFAI_CHECK_FILE = file;
  return out;
}

/** The parts of a certificate's subject (`CN=a, O="b, c", C=US`), as [name, value] pairs. */
function subjectParts(subject) {
  const parts = [];
  const re = /\s*([A-Za-z0-9.]+)=(?:"((?:[^"]|"")*)"|([^,]*))\s*(?:,|$)/y;
  let m;
  while (re.lastIndex < subject.length && (m = re.exec(subject))) parts.push([m[1].toUpperCase(), (m[2] !== undefined ? m[2].replace(/""/g, '"') : m[3]).trim()]);
  return re.lastIndex >= subject.length ? parts : [];
}

/** Ask Windows whether `file` (the node.exe the app will carry) has a valid Authenticode signature of the OpenJS
 *  Foundation, which signs the Node that nodejs.org gives out. Returns `{ status, signer }`, or throws with the
 *  reason: a build must not ship a Node that somebody changed or built themselves. Nothing is looked up on the
 *  network by this script. `o.run`, `o.env`: tests. */
function nodeSignature(file, o = {}) {
  const env = o.env ?? process.env;
  const windows = env.SystemRoot || env.SYSTEMROOT || env.windir || env.WINDIR;
  if (!windows || !path.win32.isAbsolute(windows)) throw new Error('the Windows folder is not known (SystemRoot): the signature of node.exe could not be checked');
  const shell = path.win32.join(windows, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
  const r = (o.run ?? spawnSync)(shell, ['-NoProfile', '-NonInteractive', '-Command', SIGNATURE_COMMAND],
    { env: checkEnv(env, file), encoding: 'utf8', shell: false, windowsHide: true, timeout: 120_000 });
  if (r.error || r.status !== 0) {
    throw new Error(`the signature of ${file} could not be checked with ${shell}: ${r.error ? r.error.message : String(r.stderr || `exit code ${r.status}`).trim()}`);
  }
  const [status = '', signer = ''] = String(r.stdout || '').split(/\r?\n/).map((l) => l.trim());
  if (!status) throw new Error(`the check of the signature of ${file} gave no answer`);
  if (status !== 'Valid') throw new Error(`${file} has no valid signature (Windows says: ${status}). The app carries only the Node that nodejs.org gives out.`);
  const parts = subjectParts(signer);
  const is = (name) => parts.filter(([n]) => n === name).length === 1 && parts.some(([n, v]) => n === name && v === NODE_SIGNER);
  if (!is('O') || !is('CN')) {
    throw new Error(`${file} is signed by "${signer}", not by the ${NODE_SIGNER}. The app carries only the Node that nodejs.org gives out.`);
  }
  return { status, signer };
}

/** Copy the built command-line tool from `cliDir` to `outDir`: the parts `files` in its package.json names, and
 *  package.json. Without `images` (a repository without the packs) the result's `images` is null: `checkCarried`
 *  stops such a build. */
function carryCli(cliDir, outDir) {
  const parts = JSON.parse(fs.readFileSync(path.join(cliDir, 'package.json'), 'utf8')).files;
  fs.rmSync(outDir, { recursive: true, force: true });
  for (const part of parts) {
    const from = path.join(cliDir, part);
    if (!fs.existsSync(from)) {
      if (part === 'images') continue;
      throw new Error(`the command-line tool has no ${part}/ after its build`);
    }
    fs.cpSync(from, path.join(outDir, part), { recursive: true });
  }
  fs.cpSync(path.join(cliDir, 'package.json'), path.join(outDir, 'package.json'));
  return { images: readImages(path.join(outDir, 'images')) };
}

/** Check a resources folder (desktop/resources, or the packed app's): the files the app cannot start without, npm's
 *  settings file as the fixed text, and the list of programs. Throws when one is missing or not as it must be.
 *  `node: false` leaves the carried Node out of the check. */
function checkCarried(resources, o = {}) {
  const what = o.what ?? 'the packed app';
  for (const needed of [...(o.node === false ? [] : NODE_NEEDED), ...CLI_NEEDED]) {
    if (!isFile(under(resources, needed))) throw new Error(`${what} has no resources/${needed}`);
  }
  if (o.node !== false && fs.readFileSync(under(resources, 'node/node_modules/npm/npmrc'), 'utf8') !== NPMRC) {
    throw new Error(`in ${what}, resources/node/node_modules/npm/npmrc is not the fixed text: it may hold settings of the PC it was copied from`);
  }
  const images = readImages(path.join(resources, 'cli', 'images'));
  if (!images) {
    throw new Error(`${what} has no list of programs (resources/cli/images). An app built like this cannot set up computers at a first start. `
      + 'The repository needs images/local and images/packs, which the build of the command-line tool copies.');
  }
  return { images };
}

module.exports = { carryCli, checkCarried, checkEnv, copyTree, imagesLine, nodeSignature, readImages, sha256Of, writeNpmrc, IMAGES_NEEDED, NPMRC, NODE_SIGNER };
