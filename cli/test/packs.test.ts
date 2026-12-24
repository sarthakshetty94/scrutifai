// The app packs and the Dockerfile of a PC's own desktop image (src/packs.ts), held to the image builder's contract
// (images/local/README.md): the same choice gives the same text as images/local/generate.py, byte for byte.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';
import { join } from 'node:path';
import {
  BASE_NAME, ChoiceError, choiceFromText, findPack, imagesDir, loadPacks, PACK_ID, readFragments, renderDockerfile,
  resolveChoice, sizeText, type Pack, type Packs,
} from '../src/packs.ts';
import { PKG_ROOT } from '../src/paths.ts';
import { tempCtx } from './helpers.ts';
import { CERT_FRAGMENT, FINISH_FRAGMENT, packJson, standInImages, STAND_IN_PACKS, writeImages } from './stand-in-images.ts';

const BASE = 'scrutifai-desktop-base:dev';
const REPO_IMAGES = fileURLToPath(new URL('../../images', import.meta.url));
const REAL = existsSync(join(REPO_IMAGES, 'local', 'sample', 'Dockerfile.expected')) && existsSync(join(REPO_IMAGES, 'packs', 'lib.sh'));

const fake = (): Packs => loadPacks(join(standInImages(), 'packs'));
const scratch = () => mkdtempSync(join(tmpdir(), 'scrutifai-cli-packs-'));

// -- the allow-list ---------------------------------------------------------------------------------------------

test('loadPacks: every real pack folder, by id, with its checked fields', () => {
  const packs = fake();
  assert.deepEqual([...packs.keys()], ['addon', 'alpha', 'beta', 'deep', 'zeta']);
  const zeta = packs.get('zeta')!;
  assert.deepEqual(zeta, { id: 'zeta', name: 'Zeta', summary: 'A drawing program.', category: 'Graphics and photo', version: '2.0',
    sizeMb: 1400, recommended: true, needs: [], tested: true, apps: ['Zeta'] } satisfies Pack);
  assert.deepEqual(packs.get('deep')!.needs, ['addon', 'alpha']);
  assert.equal(packs.get('deep')!.tested, false);
});

test('loadPacks: a folder is a pack only with a plain id, a pack.json that names the folder, and an install.sh', () => {
  const root = scratch();
  try {
    const dir = join(writeImages(root, { good: { recommended: true } }), 'packs');
    const add = (name: string, json: string | null, install = true) => {
      mkdirSync(join(dir, name), { recursive: true });
      if (json !== null) writeFileSync(join(dir, name, 'pack.json'), json);
      if (install) writeFileSync(join(dir, name, 'install.sh'), '#!/bin/bash\n');
    };
    add('Upper', packJson('Upper', {}));
    add('has space', packJson('has space', {}));
    add('a'.repeat(41), packJson('a'.repeat(41), {}));
    add('-dash', packJson('-dash', {}));
    add('nojson', null);
    add('noinstall', packJson('noinstall', {}), false);
    add('notjson', '{ nope');
    add('list', '[]');
    add('other-id', packJson('good', {}));                                  // says another pack's id
    add('badneeds', JSON.stringify({ id: 'badneeds', needs: ['../x'] }));
    add('needstext', JSON.stringify({ id: 'needstext', needs: 'good' }));
    add('huge', JSON.stringify({ id: 'huge', summary: 'x'.repeat(70_000) }));  // a pack.json far too big to be one
    writeFileSync(join(dir, 'afile'), 'x');
    assert.deepEqual([...loadPacks(dir).keys()], ['good']);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('loadPacks: text from a pack.json is shown only when it is plain, otherwise a safe stand-in is', () => {
  const root = scratch();
  try {
    const dir = join(writeImages(root, {}), 'packs');
    mkdirSync(join(dir, 'odd'));
    writeFileSync(join(dir, 'odd', 'install.sh'), '#!/bin/bash\n');
    writeFileSync(join(dir, 'odd', 'pack.json'), JSON.stringify({
      id: 'odd', name: 'Evil\u001b[2J\u0007', summary: 'line one\nline two', category: 42, version: '1.0; rm -rf /',
      size_mb: -5, recommended: 'yes', needs: [], tested: 'no', apps: [{ name: 'Fine' }, { name: 'bad\u202ename' }, 7],
    }));
    assert.deepEqual(loadPacks(dir).get('odd'), { id: 'odd', name: 'odd', summary: '', category: 'Other', version: '',
      sizeMb: 0, recommended: false, needs: [], tested: true, apps: ['Fine'] });
    writeFileSync(join(dir, 'odd', 'pack.json'), JSON.stringify({ id: 'odd', size_mb: 1e12, name: 'x'.repeat(61), summary: 'y'.repeat(201) }));
    const p = loadPacks(dir).get('odd')!;
    assert.deepEqual([p.sizeMb, p.name, p.summary], [0, 'odd', '']);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('loadPacks: a link to a folder is not a pack', () => {
  const root = scratch();
  try {
    const dir = join(writeImages(root, { good: {} }), 'packs');
    symlinkSync(join(dir, 'good'), join(dir, 'linked'), 'junction'); // a junction on Windows, which needs no special right
    assert.deepEqual([...loadPacks(dir).keys()], ['good']);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('the id pattern and the base name pattern are the contract\'s', () => {
  for (const ok of ['blender', 'r', 'bio-tools', '3d', 'a'.repeat(40)]) assert.ok(PACK_ID.test(ok), ok);
  for (const bad of ['', 'Blender', '-x', 'a'.repeat(41), 'a b', 'a/b', '..', 'a\n', 'a.b', 'a_b']) assert.ok(!PACK_ID.test(bad), JSON.stringify(bad));
  for (const ok of [BASE, 'ghcr.io/scrutifai/desktop-base:1.0.0', `registry.example.com:5000/scrutifai/desktop-base@sha256:${'a'.repeat(64)}`]) assert.ok(BASE_NAME.test(ok), ok);
  for (const bad of ['base\nRUN id', 'base image', '', 'Base', 'base;x', '$(id)', 'base\n']) assert.ok(!BASE_NAME.test(bad), JSON.stringify(bad));
});

// -- the choice and the order (README section 3, the same cases as tests/images/test_local_dockerfile.py) ---------

test('resolve: recommended first, then the others, each by id, and a need before the pack that needs it', () => {
  const packs = fake();
  assert.deepEqual(resolveChoice(['alpha', 'zeta', 'beta'], packs), ['beta', 'zeta', 'alpha']);
  assert.deepEqual(resolveChoice(['addon'], packs), ['zeta', 'addon']);
  assert.deepEqual(resolveChoice(['deep', 'beta'], packs), ['beta', 'zeta', 'addon', 'alpha', 'deep']);
  assert.deepEqual(resolveChoice(['zeta', 'zeta', 'beta', 'zeta'], packs), ['beta', 'zeta'], 'repeats are dropped');
});

test('resolve: recommended and basic', () => {
  const packs = fake();
  assert.deepEqual(resolveChoice('recommended', packs), ['beta', 'zeta']);
  assert.deepEqual(resolveChoice('basic', packs), []);
  assert.deepEqual(resolveChoice([], packs), []);
});

test('resolve: an id that is not a real pack is refused before anything is done with it', () => {
  const packs = fake();
  const bad = ['../etc', 'zeta/../../x', 'Zeta', 'zeta;rm', 'zeta install', '', 'a'.repeat(41), '-x', 'no-such-pack',
    'zeta\nRUN id', 'recommended2', '.', 'packs/zeta', 'recommended', 'basic', '__proto__', 'constructor'];
  for (const id of bad) {
    assert.throws(() => resolveChoice([id], packs), ChoiceError, JSON.stringify(id));
    assert.throws(() => resolveChoice(['zeta', id], packs), ChoiceError, JSON.stringify(id));
  }
  assert.throws(() => resolveChoice([7 as unknown as string], packs), ChoiceError);
  // what it says never repeats odd text back
  try { resolveChoice(['zeta\u001b[2J'], packs); assert.fail('refused'); } catch (e) {
    assert.ok(!/\u001b/.test((e as Error).message));
    assert.match((e as Error).message, /There is no program pack called/);
  }
});

test('resolve: a need that does not exist and packs that need each other in a circle are refused', () => {
  const pack = (id: string, needs: string[]): Pack => ({ id, name: id, summary: '', category: 'Other', version: '', sizeMb: 0, recommended: false, needs, tested: true, apps: [] });
  assert.throws(() => resolveChoice(['a'], new Map([['a', pack('a', ['b'])], ['b', pack('b', ['a'])]])), /need each other in a circle/);
  assert.throws(() => resolveChoice(['a'], new Map([['a', pack('a', ['gone'])]])), /needs "gone", which does not exist/);
});

// -- the Dockerfile text (README section 2) -------------------------------------------------------------------------

test('render: the header, FROM, the certificate fragment, one RUN a pack, the finish step, the finish fragment', () => {
  const text = renderDockerfile(BASE, ['beta', 'zeta'], CERT_FRAGMENT, FINISH_FRAGMENT);
  assert.equal(text, [
    "# ScrutifAI made this file for this PC's own desktop image. It is written again at every build.",
    `FROM ${BASE}`,
    CERT_FRAGMENT.trimEnd(),
    '# pack: beta',
    'RUN --mount=type=bind,source=packs/lib.sh,target=/packs/lib.sh --mount=type=bind,source=packs/beta,target=/packs/beta --mount=type=cache,target=/cache bash /packs/beta/install.sh',
    '# pack: zeta',
    'RUN --mount=type=bind,source=packs/lib.sh,target=/packs/lib.sh --mount=type=bind,source=packs/zeta,target=/packs/zeta --mount=type=cache,target=/cache bash /packs/zeta/install.sh',
    '# what this computer has',
    'RUN --mount=type=bind,source=packs/finish.sh,target=/packs/finish.sh bash /packs/finish.sh beta zeta',
    FINISH_FRAGMENT.trimEnd(),
    '',
  ].join('\n'));
  assert.ok(!text.includes('\r'));
  assert.ok(!/^# syntax=/m.test(text), 'a syntax line would download a frontend image');
});

test('render: with no pack there is no pack step and the finish step names none', () => {
  const text = renderDockerfile(BASE, [], CERT_FRAGMENT, FINISH_FRAGMENT);
  assert.ok(!text.includes('install.sh'));
  assert.ok(text.includes('bash /packs/finish.sh\n'));
});

test('render: the same choice gives the same text, whatever order it was given in', () => {
  const packs = fake();
  const a = renderDockerfile(BASE, resolveChoice(['deep', 'beta', 'zeta'], packs), CERT_FRAGMENT, FINISH_FRAGMENT);
  const b = renderDockerfile(BASE, resolveChoice(['zeta', 'beta', 'deep', 'beta'], packs), CERT_FRAGMENT, FINISH_FRAGMENT);
  assert.equal(a, b);
});

test('render checks the ids, the base name and the fragments again', () => {
  for (const id of ['x y', '../x', 'x\nRUN id', '', 'X']) assert.throws(() => renderDockerfile(BASE, [id], CERT_FRAGMENT, FINISH_FRAGMENT), ChoiceError, JSON.stringify(id));
  for (const base of ['base\nRUN id', 'base image', '', 'Base', 'base;x', '$(id)']) assert.throws(() => renderDockerfile(base, [], CERT_FRAGMENT, FINISH_FRAGMENT), ChoiceError, JSON.stringify(base));
  assert.throws(() => renderDockerfile(BASE, [], 'USER root', FINISH_FRAGMENT), ChoiceError, 'no line feed at the end');
  assert.throws(() => renderDockerfile(BASE, [], 'USER root\r\n', FINISH_FRAGMENT), ChoiceError, 'a carriage return');
  assert.throws(() => renderDockerfile(BASE, [], CERT_FRAGMENT, 'USER agent\r\n'), ChoiceError);
});

// -- what a person types ----------------------------------------------------------------------------------------

test('choiceFromText: the two words, or names with commas between them', () => {
  assert.equal(choiceFromText('recommended'), 'recommended');
  assert.equal(choiceFromText(' Recommended '), 'recommended');
  assert.equal(choiceFromText('BASIC'), 'basic');
  assert.deepEqual(choiceFromText('zeta, alpha ,,beta'), ['zeta', 'alpha', 'beta']);
  assert.deepEqual(choiceFromText(''), []);
});

test('findPack: by id, by the pack\'s name or by one of its programs\' names, whatever the capitals', () => {
  const packs = fake();
  assert.equal(findPack(packs, 'zeta')?.id, 'zeta');
  assert.equal(findPack(packs, ' ZETA ')?.id, 'zeta');
  assert.equal(findPack(packs, 'alpha calc')?.id, 'alpha');
  assert.equal(findPack(packs, 'Addon (for Zeta)')?.id, 'addon');
  assert.equal(findPack(packs, 'nothing'), undefined);
  assert.equal(findPack(packs, '../zeta'), undefined);
  assert.equal(findPack(packs, ''), undefined);
});

test('sizeText: megabytes under a thousand, then gigabytes with one decimal', () => {
  assert.equal(sizeText(40), '40 MB');
  assert.equal(sizeText(999), '999 MB');
  assert.equal(sizeText(1400), '1.4 GB');
  assert.equal(sizeText(12_000), '12 GB');
  assert.equal(sizeText(0), '');
});

// -- where the packs are ------------------------------------------------------------------------------------------

test('imagesDir: the folder SCRUTIFAI_IMAGES_DIR names, when it holds the fragments and the packs', () => {
  const ctx = tempCtx({ env: { SCRUTIFAI_IMAGES_DIR: standInImages() } });
  try {
    assert.equal(imagesDir(ctx), standInImages());
    const { certificate, finish } = readFragments(standInImages());
    assert.deepEqual([certificate, finish], [CERT_FRAGMENT, FINISH_FRAGMENT]);
    // a folder that is not one is not used, and nothing else is tried in its place
    ctx.env.SCRUTIFAI_IMAGES_DIR = ctx.home;
    assert.equal(imagesDir(ctx), null);
    ctx.env.SCRUTIFAI_IMAGES_DIR = 'relative/folder';
    assert.equal(imagesDir(ctx), null);
  } finally { ctx.cleanup(); }
});

test('imagesDir: without the setting, the clone\'s images folder for a developer, else the copy the package carries', () => {
  const ctx = tempCtx();
  try {
    const found = imagesDir(ctx);
    const inPackage = join(PKG_ROOT, 'images');
    if (REAL) assert.equal(found, REPO_IMAGES);
    else if (existsSync(join(inPackage, 'packs', 'lib.sh'))) assert.equal(found, inPackage);
    else assert.equal(found, null);
  } finally { ctx.cleanup(); }
});

// -- the real packs and the image builder's sample (after the two branches are joined) ----------------------------

test('the real packs: the sample choice gives the sample Dockerfile, byte for byte', { skip: !REAL && 'images/local is not in this branch yet' }, () => {
  const packs = loadPacks(join(REPO_IMAGES, 'packs'));
  const { certificate, finish } = readFragments(REPO_IMAGES);
  const sample = JSON.parse(readFileSync(join(REPO_IMAGES, 'local', 'sample', 'choice.json'), 'utf8')) as { base: string; packs: string[] };
  const want = readFileSync(join(REPO_IMAGES, 'local', 'sample', 'Dockerfile.expected'), 'utf8');
  assert.equal(renderDockerfile(sample.base, resolveChoice(sample.packs, packs), certificate, finish), want);
});

test('the real packs: each loads with a name, and Recommended resolves', { skip: !REAL && 'images/packs is not in this branch yet' }, () => {
  const packs = loadPacks(join(REPO_IMAGES, 'packs'));
  assert.ok(packs.size >= 10);
  for (const p of packs.values()) {
    assert.ok(p.name && p.name !== p.id || p.name === p.id, p.id);
    assert.ok(p.summary, `${p.id} has a summary that can be shown`);
    assert.notEqual(p.category, 'Other', `${p.id} has a category that can be shown`);
  }
  const rec = resolveChoice('recommended', packs);
  assert.ok(rec.length >= 3);
  assert.deepEqual(resolveChoice(rec, packs), rec);
});

test('the real packs: the copy the published package carries holds the same packs, byte for byte', { skip: !REAL && 'images/packs is not in this branch yet' }, () => {
  // scripts/copy-assets.mjs makes the copy before the tests run (npm test) and at build time.
  const inPackage = join(PKG_ROOT, 'images');
  const real = loadPacks(join(REPO_IMAGES, 'packs'));
  assert.deepEqual([...loadPacks(join(inPackage, 'packs')).keys()], [...real.keys()]);
  const same = (rel: string[]) => assert.ok(readFileSync(join(inPackage, ...rel)).equals(readFileSync(join(REPO_IMAGES, ...rel))), rel.join('/'));
  for (const f of ['certificate.dockerfile', 'finish.dockerfile']) same(['local', f]);
  for (const f of ['lib.sh', 'finish.sh']) same(['packs', f]);
  for (const id of real.keys()) for (const f of ['install.sh', 'pack.json']) same(['packs', id, f]);
});

test('H18: a package cannot be packed without the list of programs: the copy step fails in prepack, and only warns in npm test', () => {
  const cli = fileURLToPath(new URL('..', import.meta.url));
  const scripts = JSON.parse(readFileSync(join(cli, 'package.json'), 'utf8')).scripts as Record<string, string>;
  assert.match(scripts.prepack!, /node scripts\/copy-assets\.mjs --need-programs$/);
  assert.doesNotMatch(scripts.test!, /--need-programs/);
  // a scratch repo with everything the copy step needs but the programs
  const repo = mkdtempSync(join(tmpdir(), 'scrutifai-cli-copy-'));
  try {
    for (const d of ['cli/scripts', 'cli/assets', 'scripts/team-prompts', 'deploy/open']) mkdirSync(join(repo, d), { recursive: true });
    cpSync(join(cli, 'scripts', 'copy-assets.mjs'), join(repo, 'cli', 'scripts', 'copy-assets.mjs'));
    for (const f of ['cli/assets/scrutifai.ico', 'cli/assets/scrutifai.png', 'scripts/team-prompts/lead.md', 'deploy/open/docker-compose.yml']) writeFileSync(join(repo, f), 'x');
    const copy = (...args: string[]) => spawnSync(process.execPath, [join(repo, 'cli', 'scripts', 'copy-assets.mjs'), ...args], { encoding: 'utf8' });
    const test = copy();
    assert.equal(test.status, 0, test.stderr);
    assert.match(test.stderr, /the package has no list of programs/);
    const pack = copy('--need-programs');
    assert.equal(pack.status, 1);
    assert.match(pack.stderr, /no images\/local and images\/packs in .*: a package without the list of programs cannot set up a computer, so it is not packed/);
    assert.doesNotMatch(pack.stderr, /\n\s+at /, 'a sentence, not a stack');
    // with the programs there, both work and the copy is made
    mkdirSync(join(repo, 'images', 'local'), { recursive: true });
    mkdirSync(join(repo, 'images', 'packs', 'beta'), { recursive: true });
    for (const f of ['images/local/certificate.dockerfile', 'images/local/finish.dockerfile', 'images/packs/lib.sh', 'images/packs/beta/pack.json']) writeFileSync(join(repo, f), 'x');
    const ok = copy('--need-programs');
    assert.equal(ok.status, 0, ok.stderr);
    assert.equal(ok.stderr, '');
    assert.ok(existsSync(join(repo, 'cli', 'images', 'packs', 'beta', 'pack.json')));
  } finally { rmSync(repo, { recursive: true, force: true }); }
});
