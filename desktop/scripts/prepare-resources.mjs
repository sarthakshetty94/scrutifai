// Fill desktop/resources/ with what the app carries beside Electron (src/setup.js reads it, electron-builder
// packs it as the app's resources):
//
//   resources/node/   the Node this build runs under (node.exe), npm.cmd and npx.cmd, and node_modules/npm beside it.
//                     Copied from this PC: nothing is downloaded. The build stops unless Windows says that node.exe
//                     has a valid signature of the OpenJS Foundation (the Node that nodejs.org gives out), and npm's
//                     built-in settings file is written from a fixed text, so nothing of this PC's npm settings is
//                     carried. The Node version and the SHA-256 of node.exe are printed and kept in versions.txt.
//   resources/cli/    the built command-line tool: dist/, prompts/, integrations/, compose/, assets/, images/ and
//                     package.json (the parts `files` in cli/package.json names). images/ is the list of programs a
//                     computer can have: the tool's own build copies it from the repository's images/ folder, and
//                     the tool reads it when it builds this PC's own desktop image at the first start.
//                     Copied as bytes (scripts/carry.cjs): the scripts in it keep their line feeds.
//
// The command-line tool is built first, with the three steps of its own `build` script, run by this Node with no
// shell. Run by `npm run resources` and at the start of `npm run dist`. The folder is git-ignored.
// The build stops when the tool comes without the list of programs (cli/images): such an app could not set up
// computers at a first start.
import { spawnSync } from 'node:child_process';
import { cpSync, existsSync, mkdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import carry from './carry.cjs';

const desktop = fileURLToPath(new URL('..', import.meta.url));
const cli = join(desktop, '..', 'cli');
const out = join(desktop, 'resources');

function node(args, cwd) {
  const r = spawnSync(process.execPath, args, { cwd, stdio: 'inherit', shell: false, windowsHide: true });
  if (r.status !== 0) throw new Error(`this step failed: node ${args.join(' ')}`);
}

if (process.platform !== 'win32') throw new Error('The desktop app is built on Windows: it carries this PC\'s node.exe.');

// 1. the command-line tool, built as `npm run build` in cli/ builds it
const tsc = join(cli, 'node_modules', 'typescript', 'bin', 'tsc');
if (!existsSync(tsc)) throw new Error(`no TypeScript at ${tsc}: install the packages of cli/ first`);
node([join(cli, 'scripts', 'clean.mjs')], cli);
node([tsc, '-p', 'tsconfig.json'], cli);
node([join(cli, 'scripts', 'copy-assets.mjs')], cli);

rmSync(out, { recursive: true, force: true });

// 2. the parts of the command-line tool its package would carry, the list of programs among them
carry.carryCli(cli, join(out, 'cli'));

// 3. this Node, and the npm beside it
const nodeHome = dirname(process.execPath);
const npm = join(nodeHome, 'node_modules', 'npm');
if (!existsSync(join(npm, 'bin', 'npm-cli.js'))) throw new Error(`no npm beside this Node (looked in ${npm})`);
mkdirSync(join(out, 'node', 'node_modules'), { recursive: true });
cpSync(process.execPath, join(out, 'node', 'node.exe'));
cpSync(npm, join(out, 'node', 'node_modules', 'npm'), { recursive: true });
for (const shim of ['npm.cmd', 'npx.cmd']) {
  if (!existsSync(join(nodeHome, shim))) throw new Error(`no ${shim} beside this Node`);
  cpSync(join(nodeHome, shim), join(out, 'node', shim));
}
carry.writeNpmrc(join(out, 'node'));
const npmVersion = JSON.parse(readFileSync(join(npm, 'package.json'), 'utf8')).version;
// the copy that will be carried is the one that is checked
const signature = carry.nodeSignature(join(out, 'node', 'node.exe'));
const nodeSha = carry.sha256Of(join(out, 'node', 'node.exe'));
writeFileSync(join(out, 'node', 'versions.txt'),
  `node ${process.version}\nnpm ${npmVersion}\nnode.exe sha256 ${nodeSha}\nnode.exe signed by ${signature.signer}\n`);

// 4. the carried Node runs the carried tool
const check = spawnSync(join(out, 'node', 'node.exe'), [join(out, 'cli', 'dist', 'index.js'), '--version'], { encoding: 'utf8', shell: false, windowsHide: true });
if (check.status !== 0) throw new Error(`the carried Node could not run the carried command-line tool: ${check.stderr}`);

// 5. nothing the app needs is missing
const carried = carry.checkCarried(out, { what: 'desktop/resources' });

const mb = (file) => `${(statSync(file).size / 2 ** 20).toFixed(0)} MB`;
console.log(`resources ready in ${out}`);
console.log(`  node ${process.version} (${mb(join(out, 'node', 'node.exe'))}), npm ${npmVersion}, command-line tool ${check.stdout.trim()}`);
console.log(`  node.exe sha256 ${nodeSha}`);
console.log(`  node.exe signature: ${signature.status}, signed by ${signature.signer}`);
console.log(carry.imagesLine(carried.images));
