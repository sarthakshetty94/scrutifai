// What the app carries beside Electron (scripts/carry.cjs, scripts/after-pack.cjs): its own Node, the command-line
// tool, and with the tool the list of programs a computer can have (cli/images), which the tool reads when it builds
// this PC's own desktop image at the first start. Stand-in folders only: nothing here is a real program.
'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { carryCli, checkCarried, checkEnv, readImages, imagesLine, nodeSignature, sha256Of, writeNpmrc, IMAGES_NEEDED, NPMRC } = require('../scripts/carry.cjs');
const afterPack = require('../scripts/after-pack.cjs').default;

/** Every file under `dir`, with forward slashes, sorted. */
function tree(dir) {
  const out = [];
  const walk = (d) => {
    for (const e of fs.readdirSync(d, { withFileTypes: true })) {
      if (e.isDirectory()) walk(path.join(d, e.name)); else out.push(path.relative(dir, path.join(d, e.name)).replace(/\\/g, '/'));
    }
  };
  walk(dir);
  return out.sort();
}
function write(root, rel, data) {
  const file = path.join(root, ...rel.split('/'));
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, data);
}
function temp(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'scrutifai-desktop-resources-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }));
  return dir;
}

// Bytes a text tool would change: every byte value, a line feed alone and a carriage return with one.
const BYTES = Buffer.concat([Buffer.from(Array.from({ length: 256 }, (_, n) => n)), Buffer.from('a\nb\r\nc\n')]);

/** An images folder as cli/scripts/copy-assets.mjs leaves it in cli/images: the two Dockerfile pieces and the packs,
 *  with line feeds only in everything that runs inside Linux. */
function writeImages(root, o = {}) {
  write(root, 'local/certificate.dockerfile', '# the certificate (stand-in)\nUSER root\nRUN update-ca-certificates\n');
  write(root, 'local/finish.dockerfile', '# set last (stand-in)\nUSER agent\n');
  write(root, 'packs/lib.sh', '#!/bin/bash\n# stand-in\npack_done() { :; }\n');
  write(root, 'packs/finish.sh', '#!/bin/bash\n# stand-in\n');
  write(root, 'packs/README.md', '# packs\r\n'); // not a script: carried as it is
  for (const id of o.packs ?? ['alpha', 'zeta']) {
    write(root, `packs/${id}/pack.json`, `${JSON.stringify({ id, name: id }, null, 2)}\n`);
    write(root, `packs/${id}/install.sh`, `#!/bin/bash\n. /packs/lib.sh\necho ${id}\npack_done\n`);
    write(root, `packs/${id}/knowledge/notes.md`, `# ${id}\n`);
    write(root, `packs/${id}/knowledge/picture.bin`, BYTES);
  }
}

/** A built command-line tool, as cli/ is after its build. `images: false`: a repository without images/. */
function writeCli(root, o = {}) {
  write(root, 'package.json', JSON.stringify({ name: 'scrutifai', version: '0.1.0', files: ['dist', 'prompts', 'integrations', 'compose', 'assets', 'images'] }));
  write(root, 'dist/index.js', '// stand-in\n');
  write(root, 'prompts/lead.md', '# lead\n');
  write(root, 'integrations/skill/SKILL.md', '# skill\n');
  write(root, 'compose/docker-compose.yml', 'name: stand-in\n');
  write(root, 'assets/scrutifai.ico', BYTES);
  write(root, 'node_modules/typescript/index.js', '// never carried\n');
  write(root, 'src/index.ts', '// never carried\n');
  if (o.images !== false) writeImages(path.join(root, 'images'), o);
}

/** The carried Node, as scripts/prepare-resources.mjs leaves it in desktop/resources/node. */
function writeNode(root) {
  write(root, 'node.exe', BYTES);
  write(root, 'npm.cmd', '@ECHO OFF\r\n');
  write(root, 'npx.cmd', '@ECHO OFF\r\n');
  write(root, 'node_modules/npm/bin/npm-cli.js', '// stand-in\n');
  write(root, 'node_modules/npm/npmrc', NPMRC);
  write(root, 'versions.txt', 'node v0\nnpm 0\n');
}

function sameBytes(a, b, files) {
  for (const f of files) assert.ok(fs.readFileSync(path.join(a, f)).equals(fs.readFileSync(path.join(b, f))), `${f} is the same, byte for byte`);
}

test('the tool is carried with the parts its package names, and with the list of programs byte for byte', (t) => {
  const dir = temp(t);
  const cli = path.join(dir, 'cli');
  const out = path.join(dir, 'resources', 'cli');
  writeCli(cli);
  const carried = carryCli(cli, out);
  assert.deepEqual(carried.images.packs, ['alpha', 'zeta']);
  // the parts the package names and package.json, nothing else of cli/
  const want = tree(cli).filter((f) => !/^(node_modules|src)\//.test(f));
  assert.deepEqual(tree(out), want);
  assert.ok(want.includes('images/local/certificate.dockerfile') && want.includes('images/packs/zeta/install.sh'));
  sameBytes(cli, out, want);
  // line feeds are kept: a script that runs inside Linux has no carriage return after the copy
  for (const f of want.filter((x) => /\.(sh|dockerfile)$/.test(x))) assert.ok(!fs.readFileSync(path.join(out, f)).includes(13), f);
  assert.ok(fs.readFileSync(path.join(out, 'images', 'packs', 'zeta', 'knowledge', 'picture.bin')).equals(BYTES));
  assert.deepEqual(checkCarried(path.join(dir, 'resources'), { node: false }).images.packs, ['alpha', 'zeta']);
});

test('the packed app has the tool, the list of programs and the Node with npm, and not Electron\'s sample app', async (t) => {
  const dir = temp(t);
  const project = path.join(dir, 'desktop');
  const packed = path.join(dir, 'win-unpacked');
  writeCli(path.join(dir, 'cli'));
  carryCli(path.join(dir, 'cli'), path.join(project, 'resources', 'cli'));
  writeNode(path.join(project, 'resources', 'node'));
  write(packed, 'resources/app.asar', 'stand-in');
  write(packed, 'resources/default_app.asar', 'stand-in');
  write(packed, 'resources/cli/old.txt', 'from a build before'); // replaced, not merged
  const said = [];
  const result = await afterPack({ packager: { projectDir: project }, appOutDir: packed }, (line) => said.push(line));
  const from = path.join(project, 'resources');
  const to = path.join(packed, 'resources');
  assert.deepEqual(tree(to), [...tree(from), 'app.asar'].sort());
  sameBytes(from, to, tree(from));
  // where the tool looks for the list in a packed app: its own folder (cli/src/packs.ts imagesDir, the third place)
  for (const f of IMAGES_NEEDED) assert.ok(fs.existsSync(path.join(to, 'cli', 'images', ...f.split('/'))), f);
  assert.ok(fs.existsSync(path.join(to, 'cli', 'images', 'packs', 'alpha', 'install.sh')));
  assert.ok(fs.existsSync(path.join(to, 'node', 'node_modules', 'npm', 'bin', 'npm-cli.js')), 'npm lives in a folder named node_modules');
  assert.deepEqual(result.images.packs, ['alpha', 'zeta']);
  assert.ok(said.some((l) => /2 program packs/.test(l)), said.join('\n'));
});

test('a part that is missing stops the build, in the resources folder and in the packed app', async (t) => {
  const dir = temp(t);
  const project = path.join(dir, 'desktop');
  const packed = path.join(dir, 'win-unpacked');
  writeCli(path.join(dir, 'cli'));
  fs.rmSync(path.join(dir, 'cli', 'compose'), { recursive: true });
  assert.throws(() => carryCli(path.join(dir, 'cli'), path.join(project, 'resources', 'cli')), /no compose\/ after its build/);
  write(path.join(dir, 'cli'), 'compose/docker-compose.yml', 'name: stand-in\n');
  carryCli(path.join(dir, 'cli'), path.join(project, 'resources', 'cli'));
  // no Node yet
  await assert.rejects(afterPack({ packager: { projectDir: project }, appOutDir: packed }, () => {}), /no node\/ in .*run "npm run resources" first/);
  writeNode(path.join(project, 'resources', 'node'));
  fs.rmSync(path.join(project, 'resources', 'node', 'node_modules'), { recursive: true });
  await assert.rejects(afterPack({ packager: { projectDir: project }, appOutDir: packed }, () => {}), /the packed app has no resources\/node\/node_modules\/npm\/bin\/npm-cli\.js/);
});

test('a repository without the list of programs stops the build, with what such an app could not do', async (t) => {
  const dir = temp(t);
  const project = path.join(dir, 'desktop');
  const packed = path.join(dir, 'win-unpacked');
  writeCli(path.join(dir, 'cli'), { images: false });
  assert.equal(carryCli(path.join(dir, 'cli'), path.join(project, 'resources', 'cli')).images, null);
  assert.ok(!fs.existsSync(path.join(project, 'resources', 'cli', 'images')));
  writeNode(path.join(project, 'resources', 'node'));
  const why = /has no list of programs \(resources\/cli\/images\).*cannot set up computers at a first start.*images\/local and images\/packs/s;
  assert.throws(() => checkCarried(path.join(project, 'resources'), { what: 'desktop/resources' }), why);
  await assert.rejects(afterPack({ packager: { projectDir: project }, appOutDir: packed }, () => {}), why);
});

test('the line for the person who builds: how many packs, how many files and how big', (t) => {
  const dir = temp(t);
  writeImages(dir);
  const images = readImages(dir);
  assert.equal(images.files, tree(dir).length);
  assert.equal(images.files, 13);
  assert.equal(images.bytes, tree(dir).reduce((sum, f) => sum + fs.statSync(path.join(dir, f)).size, 0));
  assert.equal(imagesLine(images), `  the list of programs: 2 program packs, 13 files, ${images.bytes} bytes in cli/images`);
});

// -- the carried Node and npm (R8-9) --------------------------------------------------------------------------------------

test('npm\'s built-in settings file is written from a fixed text: whatever the build PC had in it is not carried', async (t) => {
  const dir = temp(t);
  const project = path.join(dir, 'desktop');
  const node = path.join(project, 'resources', 'node');
  writeCli(path.join(dir, 'cli'));
  carryCli(path.join(dir, 'cli'), path.join(project, 'resources', 'cli'));
  writeNode(node);
  const file = path.join(node, 'node_modules', 'npm', 'npmrc');
  fs.writeFileSync(file, 'prefix=${APPDATA}\\npm\r\n//registry.npmjs.org/:_authToken=npm_SECRETSECRET\r\nregistry=https://registry.example.com/\r\n');
  // a build that forgot the step is stopped, in the resources folder and in the packed app
  assert.throws(() => checkCarried(path.join(project, 'resources')), /npmrc is not the fixed text/);
  await assert.rejects(afterPack({ packager: { projectDir: project }, appOutDir: path.join(dir, 'win-unpacked') }, () => {}), /npmrc is not the fixed text/);
  writeNpmrc(node);
  assert.equal(fs.readFileSync(file, 'utf8'), NPMRC);
  assert.equal(NPMRC, 'prefix=${APPDATA}\\npm\n', 'what Node\'s own installer writes there: where npm keeps packages installed for the user');
  assert.ok(!/token|registry|_auth|password/i.test(NPMRC));
  checkCarried(path.join(project, 'resources'));
  // an npm that came without the file gets it too
  fs.rmSync(file);
  writeNpmrc(node);
  assert.equal(fs.readFileSync(file, 'utf8'), NPMRC);
});

test('node.exe is carried only when Windows says its signature is valid and the signer is the OpenJS Foundation', () => {
  const calls = [];
  const answer = (stdout, more = {}) => (file, args, options) => { calls.push({ file, args, options }); return { status: 0, stdout, stderr: '', ...more }; };
  const OPENJS = 'CN=OpenJS Foundation, O=OpenJS Foundation, L=San Francisco, S=California, C=US';
  const env = { SystemRoot: 'C:\\Windows', PATH: 'C:\\somewhere' };
  const FILE = 'C:\\build\\resources\\node\\node.exe';
  const ok = nodeSignature(FILE, { run: answer(`Valid\r\n${OPENJS}\r\n`), env });
  assert.deepEqual(ok, { status: 'Valid', signer: OPENJS });
  // Windows' own PowerShell by its full path, fixed arguments, no shell, and the file's path only in the environment
  assert.equal(calls.length, 1);
  assert.equal(calls[0].file, 'C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe');
  assert.deepEqual(calls[0].args.slice(0, 3), ['-NoProfile', '-NonInteractive', '-Command']);
  assert.equal(calls[0].args.length, 4);
  assert.ok(!calls[0].args.join(' ').includes('build'), 'the path is in no argument');
  assert.match(calls[0].args[3], /Get-AuthenticodeSignature -LiteralPath \$env:SCRUTIFAI_CHECK_FILE/);
  assert.equal(calls[0].options.env.SCRUTIFAI_CHECK_FILE, FILE);
  assert.equal(calls[0].options.shell, false);
  // an error stops the command with a code that is not 0, in place of an empty answer
  assert.match(calls[0].args[3], /^\$ErrorActionPreference = 'Stop'; /);
  // a build started from PowerShell 7: its module folders do not reach Windows' own PowerShell, however the name is written
  for (const name of ['PSModulePath', 'PSMODULEPATH', 'psmodulepath']) {
    const given = { ...env, [name]: 'C:\\Program Files\\PowerShell\\7\\Modules' };
    nodeSignature(FILE, { run: answer(`Valid\r\n${OPENJS}\r\n`), env: given });
    const passed = calls.pop().options.env;
    assert.deepEqual(Object.keys(passed).filter((k) => k.toLowerCase() === 'psmodulepath'), [], name);
    assert.equal(passed.PATH, 'C:\\somewhere');
    assert.equal(passed.SCRUTIFAI_CHECK_FILE, FILE);
    assert.ok(name in given, 'the environment that was given is not changed');
  }
  assert.deepEqual(checkEnv({ A: '1', PsModulePath: 'x' }, 'f'), { A: '1', SCRUTIFAI_CHECK_FILE: 'f' });
  // the same fixed command whatever the file is called
  nodeSignature('C:\\x\\a\'; calc; \'.exe', { run: answer(`Valid\n${OPENJS}\n`), env });
  assert.equal(calls[1].args[3], calls[0].args[3]);
  // everything else stops the build
  for (const [stdout, why] of [
    [`NotSigned\r\n\r\n`, /not signed|NotSigned/],
    [`HashMismatch\r\n${OPENJS}\r\n`, /HashMismatch/],
    [`NotTrusted\r\n${OPENJS}\r\n`, /NotTrusted/],
    ['Valid\r\nCN=Somebody Else, O=Somebody Else, C=US\r\n', /signed by .*Somebody Else.*not by the OpenJS Foundation/],
    ['Valid\r\nCN=OpenJS Foundation Fan Club, O=Not OpenJS Foundation, C=US\r\n', /not by the OpenJS Foundation/],
    ['Valid\r\nCN=x, O=y, OU="O=OpenJS Foundation", C=US\r\n', /not by the OpenJS Foundation/],
    ['Valid\r\n\r\n', /not by the OpenJS Foundation/],
    ['', /gave no answer/],
  ]) assert.throws(() => nodeSignature(FILE, { run: answer(stdout), env }), why, JSON.stringify(stdout));
  assert.throws(() => nodeSignature(FILE, { run: answer(`Valid\n${OPENJS}\n`, { status: 1 }), env }), /could not be checked/);
  assert.throws(() => nodeSignature(FILE, { run: answer('', { status: null, error: new Error('spawn ENOENT') }), env }), /could not be checked.*ENOENT/s);
  assert.throws(() => nodeSignature(FILE, { run: answer(`Valid\n${OPENJS}\n`), env: {} }), /Windows folder/);
});

test('the SHA-256 of a file, as the build writes it for node.exe', (t) => {
  const dir = temp(t);
  write(dir, 'a.bin', 'abc');
  assert.equal(sha256Of(path.join(dir, 'a.bin')), 'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad');
});

test('a list of programs that is half there, or has a script with Windows line ends, stops the build', (t) => {
  const dir = temp(t);
  const half = path.join(dir, 'half');
  writeImages(half);
  fs.rmSync(path.join(half, 'packs', 'lib.sh'));
  assert.throws(() => readImages(half), /packs\/lib\.sh/);
  const crlf = path.join(dir, 'crlf');
  writeImages(crlf);
  write(crlf, 'packs/zeta/install.sh', '#!/bin/bash\r\necho zeta\r\n');
  assert.throws(() => readImages(crlf), /packs\/zeta\/install\.sh.*line feeds/s);
  const frag = path.join(dir, 'frag');
  writeImages(frag);
  write(frag, 'local/finish.dockerfile', 'USER agent\r\n');
  assert.throws(() => readImages(frag), /local\/finish\.dockerfile.*line feeds/s);
  // a folder in packs/ that is no pack (no install.sh) is carried, but not counted as one
  const extra = path.join(dir, 'extra');
  writeImages(extra);
  write(extra, 'packs/notes/readme.txt', 'x');
  assert.deepEqual(readImages(extra).packs, ['alpha', 'zeta']);
  assert.equal(readImages(path.join(dir, 'nothing')), null);
});
