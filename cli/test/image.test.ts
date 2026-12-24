// This PC's own desktop image (src/image.ts): the saved choice, when it is built again, the build folder, the lines
// of progress, a pack that fails. Docker is a stand-in: nothing here builds or removes a real image.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { buildDirOf, BuildWatch, buildUnderWay, ensureImage, imageThere, LOCAL_IMAGE, lockFileOf, packLine, readApps, saveApps, SAY } from '../src/image.ts';
import { loadPacks, renderDockerfile } from '../src/packs.ts';
import { BUILT_HERE } from '../src/release.ts';
import { CERT, fail, id, KEY, pc, type Pc } from './image-world.ts';
import { CERT_FRAGMENT, FINISH_FRAGMENT } from './stand-in-images.ts';

/** The lines Docker prints for one pack step, as `docker build --progress=plain` gives them (taken from a real build). */
const step = (n: number, pack: string, end: 'DONE' | 'CACHED' | 'ERROR', said = '') => [
  `#${n} [stage-0 ${n - 3}/9] RUN --mount=type=bind,source=packs/lib.sh,target=/packs/lib.sh --mount=type=bind,source=packs/${pack},target=/packs/${pack} --mount=type=cache,target=/cache bash /packs/${pack}/install.sh`,
  ...(end === 'CACHED' ? [`#${n} CACHED`] : [
    `#${n} 0.583 pack ${pack}: installing`,
    ...(said ? [`#${n} 4.100 ${said}`] : []),
    ...(end === 'DONE' ? [`#${n} 9.912 pack ${pack}: done, version 1, 12 MB`, `#${n} DONE 10.2s`]
      : [`#${n} ERROR: process "/bin/sh -c bash /packs/${pack}/install.sh" did not complete successfully: exit code: 1`]),
  ]),
  '',
].join('\n');
const finishStep = (n: number) => `#${n} [stage-0 9/9] RUN --mount=type=bind,source=packs/finish.sh,target=/packs/finish.sh bash /packs/finish.sh beta zeta\n#${n} DONE 0.4s\n`;

// -- the first build ------------------------------------------------------------------------------------------------

test('the first build: the Dockerfile of the choice, a build folder with only what the build needs, one docker build', async () => {
  const p = pc();
  try {
    const r = await p.go({ apps: 'recommended' });
    assert.deepEqual(r, { ok: true, built: true, choice: 'recommended', installed: ['beta', 'zeta'], failed: [] });
    assert.equal(p.w.builds.length, 1);
    const b = p.w.builds[0]!;
    const dir = buildDirOf(p.inst.dir);
    assert.equal(dir, join(p.inst.dir, 'image-build'));
    // an argument list: the image's name, the Dockerfile and the folder. Nothing is pulled or pushed.
    assert.deepEqual(b.args, ['build', '--progress=plain', '-t', 'scrutifai-desktop:local', '-f', join(dir, 'Dockerfile'), dir]);
    assert.equal(b.env?.DOCKER_BUILDKIT, '1');
    assert.ok(!Object.keys(b.env ?? {}).some((k) => /^SCRUTIFAI_/.test(k)), 'docker does not get the shell\'s own settings');
    const packs = loadPacks(join(p.images, 'packs'));
    assert.equal(b.dockerfile, renderDockerfile(BUILT_HERE.base, ['beta', 'zeta'], CERT_FRAGMENT, FINISH_FRAGMENT));
    assert.equal(packs.size, 5);
    // only the certificate, lib.sh, finish.sh and the chosen packs' files: no other pack, no key
    assert.deepEqual(b.files, ['Dockerfile', 'packs/beta/install.sh', 'packs/beta/knowledge/notes.md', 'packs/beta/pack.json',
      'packs/finish.sh', 'packs/lib.sh', 'packs/zeta/install.sh', 'packs/zeta/knowledge/notes.md', 'packs/zeta/pack.json', 'proxy-ca.crt']);
    assert.equal(readFileSync(join(dir, 'proxy-ca.crt'), 'utf8'), CERT);
    for (const f of b.files) assert.ok(!readFileSync(join(dir, f), 'utf8').includes('PRIVATE KEY'), f);
    // copied as bytes
    assert.deepEqual(readFileSync(join(dir, 'packs', 'zeta', 'install.sh')), readFileSync(join(p.images, 'packs', 'zeta', 'install.sh')));
    // the choice and what was built are saved in the install's folder
    const saved = readApps(p.inst.dir);
    assert.equal(saved.choice, 'recommended');
    assert.deepEqual([saved.built?.packs, saved.built?.failed], [['beta', 'zeta'], []]);
    assert.match(saved.built!.hash, /^[0-9a-f]{64}$/);
    assert.deepEqual(p.said, [
      'Setting up 2 programs for your computers, about 2 GB on your disk. This is done once. It downloads a lot and can take a long time.',
      'Your computers now have: Beta, Zeta.',
    ]);
    assert.ok(!existsSync(lockFileOf(p.inst.dir)), 'the mark of a build under way is gone');
  } finally { p.done(); }
});

test('Basic: no pack step, and the image is still built (a computer needs the certificate)', async () => {
  const p = pc();
  try {
    const r = await p.go({ apps: 'basic' });
    assert.deepEqual(r, { ok: true, built: true, choice: 'basic', installed: [], failed: [] });
    assert.ok(!p.w.builds[0]!.dockerfile.includes('install.sh'));
    assert.deepEqual(p.w.builds[0]!.files, ['Dockerfile', 'packs/finish.sh', 'packs/lib.sh', 'proxy-ca.crt']);
    assert.deepEqual(p.said, ['Setting up your computers. This is done once and takes a few minutes.', 'Your computers have the basic programs.']);
  } finally { p.done(); }
});

test('names a person typed are taken as packs: by id, by name, whatever the capitals. Needed packs are added', async () => {
  const p = pc();
  try {
    const r = await p.go({ apps: ['Alpha Calc', 'ADDON'] });
    assert.deepEqual(r.ok && [r.choice, r.installed], [['alpha', 'addon'], ['zeta', 'addon', 'alpha']]);
    assert.deepEqual(readApps(p.inst.dir).choice, ['alpha', 'addon'], 'what was chosen is saved, not what it needs');
    // one size is not measured (0), so no total is promised
    const q = pc();
    try {
      await q.go({ apps: ['deep'] });
      assert.equal(q.said[0], 'Setting up 4 programs for your computers. This is done once. It downloads a lot and can take a long time.');
    } finally { q.done(); }
  } finally { p.done(); }
});

// -- when it is built again -----------------------------------------------------------------------------------------

test('nothing changed: no build, nothing said', async () => {
  const p = pc();
  try {
    await p.go({ apps: 'recommended' });
    p.said.length = 0;
    assert.deepEqual(await p.go(), { ok: true, built: false, choice: 'recommended', installed: ['beta', 'zeta'], failed: [] });
    assert.deepEqual(await p.go({ apps: 'recommended' }), { ok: true, built: false, choice: 'recommended', installed: ['beta', 'zeta'], failed: [] });
    // the same packs named one by one are the same image: the choice is saved, nothing is built
    assert.equal((await p.go({ apps: ['zeta', 'beta'] })).ok, true);
    assert.deepEqual(readApps(p.inst.dir).choice, ['zeta', 'beta']);
    assert.equal(p.w.builds.length, 1);
    assert.deepEqual(p.said, []);
  } finally { p.done(); }
});

test('built again when the image is gone, the choice changed, a chosen pack changed, the certificate changed, the base changed or lib.sh changed', async () => {
  const p = pc();
  try {
    await p.go({ apps: 'recommended' });
    const builds = () => p.w.builds.length;
    // a pack that was not chosen changes: nothing to do
    writeFileSync(join(p.images, 'packs', 'alpha', 'install.sh'), '#!/bin/bash\necho new\n');
    await p.go();
    assert.equal(builds(), 1);
    // the image is gone from Docker
    p.w.images.delete(LOCAL_IMAGE);
    await p.go();
    assert.equal(builds(), 2);
    // another choice
    await p.go({ apps: ['beta'] });
    assert.equal(builds(), 3);
    assert.deepEqual(readApps(p.inst.dir).built?.packs, ['beta']);
    // a new version of a chosen pack: any of its files
    writeFileSync(join(p.images, 'packs', 'beta', 'knowledge', 'notes.md'), '# beta, second edition\n');
    await p.go();
    assert.equal(builds(), 4);
    // another certificate
    writeFileSync(join(p.inst.dir, 'certs', 'mitmproxy-ca-cert.pem'), CERT.replace('NOT-A-REAL', 'ANOTHER'));
    writeFileSync(join(p.inst.dir, 'certs', 'mitmproxy-ca.pem'), KEY + CERT.replace('NOT-A-REAL', 'ANOTHER'));
    await p.go();
    assert.equal(builds(), 5);
    // a new base image under the same name
    p.w.images.set(BUILT_HERE.base, id(2));
    await p.go();
    assert.equal(builds(), 6);
    // the packs' shared helper
    writeFileSync(join(p.images, 'packs', 'lib.sh'), '#!/bin/bash\n# newer\n');
    await p.go();
    assert.equal(builds(), 7);
    await p.go();
    assert.equal(builds(), 7);
  } finally { p.done(); }
});

test('the image a build replaced is taken off the disk only when no name is left on it, and never by force', async () => {
  const p = pc();
  try {
    await p.go({ apps: 'basic' });
    assert.deepEqual(p.w.removed, [], 'the first build replaced nothing');
    await p.go({ apps: ['beta'] });
    assert.deepEqual(p.w.removed, [id(101)]);
    assert.ok(!p.ctx.ran.some((r) => r.args[0] === 'image' && r.args[1] === 'rm' && r.args.some((a) => a === '-f' || a === '--force')));
    // someone gave the old image a name of their own: it is theirs now
    p.w.named.add(id(102));
    await p.go({ apps: ['zeta'] });
    assert.deepEqual(p.w.removed, [id(101)]);
  } finally { p.done(); }
});

// -- what is said while it builds -------------------------------------------------------------------------------------

test('progress: one plain line as each pack starts, with its place in the list, then the last step', async () => {
  const p = pc();
  try {
    p.w.onBuild = () => ({ out: step(6, 'beta', 'DONE') + step(7, 'zeta', 'DONE') + finishStep(8) });
    await p.go({ apps: 'recommended' });
    assert.deepEqual(p.said.slice(1), ['Getting Beta, 1 of 2', 'Getting Zeta, 2 of 2', 'Finishing up.', 'Your computers now have: Beta, Zeta.']);
    // a step Docker already has is not announced: nothing is fetched for it
    p.said.length = 0;
    p.w.images.delete(LOCAL_IMAGE);
    p.w.onBuild = () => ({ out: step(6, 'beta', 'CACHED') + step(7, 'zeta', 'DONE') + finishStep(8) });
    await p.go();
    assert.deepEqual(p.said.slice(1), ['Getting Zeta, 2 of 2', 'Finishing up.', 'Your computers now have: Beta, Zeta.']);
  } finally { p.done(); }
});

test('while a build runs, the install says so with its last line, and a second build is refused', async () => {
  const p = pc();
  try {
    let during: ReturnType<typeof buildUnderWay> | undefined;
    let second: Awaited<ReturnType<typeof ensureImage>> | undefined;
    const later: Promise<void>[] = [];
    p.w.onBuild = () => {
      during = buildUnderWay(p.inst.dir);
      later.push(p.go({ apps: 'basic' }).then((r) => { second = r; }));
      return undefined;
    };
    await p.go({ apps: 'recommended' });
    await Promise.all(later);
    assert.equal(during?.here, true);
    assert.match(during!.line, /^Setting up 2 programs/);
    assert.deepEqual(second, { ok: false, message: SAY.busy });
    assert.equal(SAY.busy, 'The programs for your computers are being set up in another window. Wait until that is done, then try again.');
    assert.equal(buildUnderWay(p.inst.dir), null);
    assert.equal(readApps(p.inst.dir).choice, 'recommended', 'the refused choice was not saved');
    // another program's build (its process id is in the file) counts too, a file left by a program that is gone does not
    writeFileSync(lockFileOf(p.inst.dir), JSON.stringify({ pid: process.ppid, line: 'Getting Beta, 1 of 2\u001b[2J' }));
    assert.deepEqual(buildUnderWay(p.inst.dir), { line: 'Getting Beta, 1 of 2[2J', here: false });
    assert.deepEqual(await p.go({ apps: 'basic' }), { ok: false, message: SAY.busy });
    writeFileSync(lockFileOf(p.inst.dir), JSON.stringify({ pid: 2 ** 22 + 12345, line: 'x' }));
    assert.equal(buildUnderWay(p.inst.dir), null);
    assert.equal((await p.go({ apps: 'basic' })).ok, true);
  } finally { p.done(); }
});

// -- a pack that fails ------------------------------------------------------------------------------------------------

test('a pack that fails is named, left out, and the image is built without it. Trying again is one command', async () => {
  const p = pc();
  try {
    p.w.onBuild = (_b, n) => (n === 1
      ? { out: step(6, 'beta', 'DONE') + step(7, 'zeta', 'ERROR', 'pack: could not download zeta from https://example.org/zeta.tar\u001b[31m'), result: fail('ERROR: failed to build') }
      : { out: step(6, 'beta', 'CACHED') + finishStep(7) });
    const r = await p.go({ apps: 'recommended' });
    assert.deepEqual(r, { ok: true, built: true, choice: 'recommended', installed: ['beta'], failed: ['zeta'] });
    assert.equal(p.w.builds.length, 2);
    assert.equal(p.w.builds[1]!.dockerfile, renderDockerfile(BUILT_HERE.base, ['beta'], CERT_FRAGMENT, FINISH_FRAGMENT));
    assert.deepEqual(p.said.slice(1), [
      'Getting Beta, 1 of 2',
      'Getting Zeta, 2 of 2',
      'Zeta could not be installed. Your computers will work without it.',
      'What went wrong: could not download zeta from https://example.org/zeta.tar[31m',
      'To try again later, run: npx scrutifai apps add zeta',
      'Finishing up.',
      'Your computers now have: Beta.',
    ]);
    const saved = readApps(p.inst.dir);
    assert.deepEqual([saved.choice, saved.built?.packs, saved.built?.failed], ['recommended', ['beta'], ['zeta']]);
    // the next start does not try the failed pack again by itself: that would be a long wait at every start
    assert.equal((await p.go()).ok, true);
    assert.equal(p.w.builds.length, 2);
    // asking for it again does
    p.w.onBuild = undefined;
    assert.deepEqual(await p.go({ retry: true }), { ok: true, built: true, choice: 'recommended', installed: ['beta', 'zeta'], failed: [] });
    assert.equal(p.w.builds.length, 3);
  } finally { p.done(); }
});

test('a pack that needs the failed one is left out with it, and says why', async () => {
  const p = pc();
  try {
    // order: zeta, addon (needs zeta), alpha, deep (needs addon and alpha)
    p.w.onBuild = (_b, n) => (n === 1 ? { out: step(6, 'zeta', 'ERROR'), result: fail() } : undefined);
    const r = await p.go({ apps: ['deep'] });
    assert.deepEqual(r.ok && [r.installed, r.failed], [['alpha'], ['zeta', 'addon', 'deep']]);
    assert.deepEqual(p.said.slice(2, 6), [
      'Zeta could not be installed. Your computers will work without it.',
      'Addon (for Zeta) was left out too: it needs Zeta.',
      'Deep was left out too: it needs Addon (for Zeta).',
      'To try again later, run: npx scrutifai apps add zeta',
    ]);
    assert.ok(p.w.builds[1]!.dockerfile.includes('bash /packs/finish.sh alpha\n'));
  } finally { p.done(); }
});

test('a build that fails somewhere else: says what Docker said, keeps the choice, and the old image stays as it was', async () => {
  const p = pc();
  try {
    await p.go({ apps: 'basic' });
    p.said.length = 0;
    // an id in the output that is not a pack of this build is never taken for one
    p.w.onBuild = () => ({ out: step(6, 'alpha', 'ERROR'), result: fail('line 1\nERROR: failed to solve: no space left on device') });
    const r = await p.go({ apps: 'recommended' });
    assert.equal(r.ok, false);
    assert.deepEqual(p.said.slice(1), ['The programs for your computers could not be set up. Docker said:', 'line 1\nERROR: failed to solve: no space left on device', 'Try again with: npx scrutifai start']);
    const saved = readApps(p.inst.dir);
    assert.equal(saved.choice, 'recommended');
    assert.deepEqual(saved.built?.packs, [], 'what is in the image did not change');
    assert.ok(!existsSync(lockFileOf(p.inst.dir)));
    // the next start tries again
    p.w.onBuild = undefined;
    assert.equal((await p.go()).ok, true);
    assert.equal(p.w.builds.length, 3);
  } finally { p.done(); }
});

test('Ctrl+C during the build: the build gets the signal, nothing more is said', async () => {
  const p = pc();
  try {
    const ac = new AbortController();
    p.w.onBuild = (b) => { assert.equal(b.signal, ac.signal); ac.abort(); return { result: fail('context canceled') }; };
    assert.deepEqual(await p.go({ apps: 'recommended', signal: ac.signal }), { ok: false, stopped: true, message: '' });
    assert.equal(p.said.length, 1);
    assert.equal(readApps(p.inst.dir).built, undefined);
    assert.equal(buildUnderWay(p.inst.dir), null);
  } finally { p.done(); }
});

// -- what stops a build before it starts ------------------------------------------------------------------------------

test('the base image is not on this PC: says so plainly, builds nothing, keeps the choice for the next start', async () => {
  const p = pc({ base: false });
  try {
    const r = await p.go({ apps: ['beta'] });
    assert.equal(r.ok, false);
    assert.deepEqual(p.said, [
      'The starting set of programs for your computers (scrutifai-desktop-base:dev) is not on this PC yet.',
      'Downloading it is not available in this early version. Build it first: see "Build the images" in docs/install.md.',
    ]);
    assert.equal(p.w.builds.length, 0);
    assert.ok(!p.ctx.ran.some((x) => x.args[0] === 'pull'));
    assert.deepEqual(readApps(p.inst.dir).choice, ['beta']);
    // the install's own settings may name another base
    p.w.images.set('example.org/base:2', id(9));
    p.inst.env.SCRUTIFAI_DESKTOP_BASE_IMAGE = 'example.org/base:2';
    assert.equal((await p.go()).ok, true);
    assert.match(p.w.builds[0]!.dockerfile, /^FROM example\.org\/base:2$/m);
    // and a name that is not an image's name never reaches the Dockerfile
    p.w.images.set('x\nRUN id', id(9));
    p.inst.env.SCRUTIFAI_DESKTOP_BASE_IMAGE = 'x\nRUN id';
    assert.equal((await p.go({ apps: 'basic' })).ok, false);
    assert.equal(p.w.builds.length, 1);
  } finally { p.done(); }
});

test('a name that is no program: says so, saves nothing, builds nothing', async () => {
  const p = pc();
  try {
    for (const bad of [['nothing'], ['beta', '../../etc'], ['beta\nRUN id'], ['recommended'], [7 as unknown as string]]) {
      p.said.length = 0;
      const r = await p.go({ apps: bad });
      assert.equal(r.ok, false, JSON.stringify(bad));
      assert.match(p.said[0]!, /^There is no program called ("nothing"|that name|"recommended")\. See the list with: npx scrutifai apps$/);
    }
    assert.equal(p.w.builds.length, 0);
    assert.deepEqual(readApps(p.inst.dir), {});
    assert.ok(!existsSync(buildDirOf(p.inst.dir)));
  } finally { p.done(); }
});

test('the certificate file must be the certificate alone: a file with a private key in it never reaches the build folder', async () => {
  for (const cert of [KEY + CERT, null, 'hello']) {
    const p = pc({ cert });
    try {
      const r = await p.go({ apps: 'basic' });
      assert.equal(r.ok, false);
      assert.equal(p.said[0], SAY.badCert(join(p.inst.dir, 'certs')));
      assert.equal(p.w.builds.length, 0);
      assert.ok(!existsSync(buildDirOf(p.inst.dir)));
      assert.ok(!JSON.stringify([p.said, p.ctx.ran]).includes('NOT-A-REAL-KEY'));
    } finally { p.done(); }
  }
});

test('this copy of ScrutifAI has no list of programs: says so', async () => {
  const p = pc();
  try {
    p.ctx.env.SCRUTIFAI_IMAGES_DIR = join(p.ctx.home, 'nothing-here');
    assert.deepEqual(await p.go({ apps: 'basic' }), { ok: false, message: SAY.noList });
    assert.equal(p.w.builds.length, 0);
  } finally { p.done(); }
});

test('a pack that holds a link is not used: a link could point at any file of this PC, the private key included', async () => {
  const p = pc();
  try {
    // a link to the folder with the key (a junction on Windows, which needs no special right)
    symlinkSync(join(p.inst.dir, 'certs'), join(p.images, 'packs', 'beta', 'extra'), 'junction');
    const r = await p.go({ apps: ['beta'] });
    assert.equal(r.ok, false);
    assert.match(p.said[0]!, /The files of the program pack "beta" cannot be used/);
    assert.equal(p.w.builds.length, 0);
    assert.ok(!existsSync(buildDirOf(p.inst.dir)));
  } finally { p.done(); }
});

// -- the question -------------------------------------------------------------------------------------------------------

/** A terminal that answers the questions in turn. */
function answers(p: Pc, ...lines: (string | null)[]): string[] {
  const asked: string[] = [];
  p.ctx.ask = async (q) => { asked.push(q); return lines.length ? lines.shift()! : null; };
  return asked;
}

test('the question: asked once, the first time, when there is a terminal. Enter alone means Recommended', async () => {
  const p = pc();
  try {
    const asked = answers(p, '');
    const r = await p.go({ ask: true });
    assert.deepEqual(r.ok && [r.choice, r.installed], ['recommended', ['beta', 'zeta']]);
    assert.deepEqual(p.said.slice(0, 4), [
      'Which programs should your computers have?',
      '  1. Recommended: Beta, Zeta (about 2 GB)',
      '  2. Basic: a browser, LibreOffice, Python and the everyday tools only',
      '  3. Pick from a list',
    ]);
    assert.deepEqual(asked, ['Type 1, 2 or 3 and press Enter. Enter alone means Recommended: ']);
    // the choice is saved: no question the next time
    await p.go({ ask: true });
    assert.equal(asked.length, 1);
  } finally { p.done(); }
});

test('the question: 2 is Basic, and an answer that is none of the three is asked again', async () => {
  const p = pc();
  try {
    const asked = answers(p, 'what', '2');
    const r = await p.go({ ask: true });
    assert.deepEqual(r.ok && r.choice, 'basic');
    assert.equal(asked.length, 2);
    assert.ok(p.said.includes('Type 1, 2 or 3.'));
  } finally { p.done(); }
});

test('the question: 3 shows every pack by kind with its size, and takes numbers or names', async () => {
  const p = pc();
  try {
    const asked = answers(p, '3', '99', '5, alpha calc');
    const r = await p.go({ ask: true });
    // by kind, then by name: 1 Beta, 2 Addon, 3 Zeta, 4 Alpha Calc, 5 Deep
    assert.deepEqual(p.said.slice(4, 14), [
      '', '3D, rendering and BIM', '   1. Beta (600 MB): A 3D program.',
      '', 'Graphics and photo', '   2. Addon (for Zeta) (40 MB): More brushes for Zeta. Needs Zeta.', '   3. Zeta (1.4 GB): A drawing program.',
      '', 'Office and documents', '   4. Alpha Calc (300 MB): A sums program.',
    ]);
    assert.equal(p.said[14], '   5. Deep: Needs two others. Needs Addon (for Zeta) and Alpha Calc. Not tested yet, it may fail.');
    assert.ok(p.said.includes('There is no program number 99.'));
    assert.equal(asked[1], 'Type the numbers of the programs you want, with commas between them, then press Enter: ');
    assert.deepEqual(r.ok && [r.choice, r.installed], [['deep', 'alpha'], ['zeta', 'addon', 'alpha', 'deep']]);
    // nothing typed at the list: Basic, and it says so
    const q = pc();
    try {
      answers(q, '3', '');
      const r2 = await q.go({ ask: true });
      assert.deepEqual(r2.ok && r2.choice, 'basic');
      assert.ok(q.said.includes('Nothing was picked, so your computers get the basic programs.'));
    } finally { q.done(); }
  } finally { p.done(); }
});

test('no terminal: nothing is asked and nothing waits. The choice is Recommended, with one line that says so and how to change it', async () => {
  for (const make of [(p: Pc) => { delete p.ctx.ask; }, (p: Pc) => { answers(p, null); }]) {
    const p = pc();
    try {
      make(p);
      const r = await p.go({ ask: true });
      assert.deepEqual(r.ok && r.choice, 'recommended');
      assert.equal(p.said.filter((l) => l === 'Your computers get the recommended programs. To choose others, run: npx scrutifai apps').length, 1);
      assert.equal(readApps(p.inst.dir).choice, 'recommended');
      // said once: the choice is saved
      p.said.length = 0;
      await p.go({ ask: true });
      assert.deepEqual(p.said, []);
    } finally { p.done(); }
  }
});

test('with --apps, or without the leave to ask, no question is asked', async () => {
  const p = pc();
  try {
    const asked = answers(p, '2');
    await p.go({ ask: true, apps: ['beta'] });
    p.w.images.delete(LOCAL_IMAGE);
    saveApps(p.inst.dir, {});
    const r = await p.go();
    assert.deepEqual(r.ok && r.choice, 'recommended');
    assert.equal(asked.length, 0);
  } finally { p.done(); }
});

// -- the desktop app (`up --host-app`): Basic when nothing was chosen, and no sentence names a terminal command -----------

test('nobody to ask and `otherwise: basic` (the desktop app): Basic, with one line that says so and where to add more', async () => {
  const p = pc();
  try {
    const asked = answers(p, '1');
    const r = await p.go({ otherwise: 'basic', inApp: true });
    assert.deepEqual(r, { ok: true, built: true, choice: 'basic', installed: [], failed: [] });
    assert.equal(asked.length, 0, 'nobody is asked');
    assert.deepEqual(p.said, [
      'Your computers get the basic programs for now. To add more, open Programs in ScrutifAI.',
      'Setting up your computers. This is done once and takes a few minutes.',
      'Your computers have the basic programs.',
    ]);
    assert.equal(readApps(p.inst.dir).choice, 'basic');
    // said once: the choice is saved
    p.said.length = 0;
    await p.go({ otherwise: 'basic', inApp: true });
    assert.deepEqual(p.said, []);
  } finally { p.done(); }
});

test('`otherwise` never beats a saved choice or a new one, and a question that is answered', async () => {
  const p = pc();
  try {
    // a saved choice
    await p.go({ apps: ['alpha'] });
    p.w.images.delete(LOCAL_IMAGE);
    p.said.length = 0;
    assert.deepEqual((await p.go({ otherwise: 'basic' })).ok && readApps(p.inst.dir).choice, ['alpha']);
    assert.ok(!p.said.some((l) => /basic programs for now/.test(l)), p.said.join('\n'));
    // a new choice
    saveApps(p.inst.dir, {});
    const r = await p.go({ otherwise: 'basic', apps: 'recommended' });
    assert.deepEqual(r.ok && r.choice, 'recommended');
    // a question that is answered
    saveApps(p.inst.dir, {});
    answers(p, '1');
    assert.deepEqual((await p.go({ otherwise: 'basic', ask: true })).ok && readApps(p.inst.dir).choice, 'recommended');
  } finally { p.done(); }
});

test('in the desktop app a failed pack, a failed build and a bad certificate file say what to do there, not a command', async () => {
  const commands = /npx scrutifai|run:/;
  const p = pc();
  try {
    p.w.onBuild = (_b, n) => (n === 1
      ? { out: step(6, 'beta', 'DONE') + step(7, 'zeta', 'ERROR', 'pack: could not download zeta'), result: fail('ERROR: failed to build') }
      : { out: step(6, 'beta', 'CACHED') + finishStep(7) });
    assert.equal((await p.go({ apps: 'recommended', inApp: true })).ok, true);
    assert.ok(p.said.includes('To try again later, open Programs in ScrutifAI.'));
    assert.ok(!p.said.some((l) => commands.test(l)), p.said.join('\n'));
    p.said.length = 0;
    p.w.onBuild = () => ({ result: fail('ERROR: failed to solve: no space left on device') });
    assert.equal((await p.go({ apps: 'basic', inApp: true })).ok, false);
    assert.deepEqual(p.said.slice(1), ['The programs for your computers could not be set up. Docker said:', 'ERROR: failed to solve: no space left on device', 'Press Try again.']);
  } finally { p.done(); }
  const bad = pc({ cert: 'hello' });
  try {
    assert.equal((await bad.go({ apps: 'basic', inApp: true })).ok, false);
    assert.deepEqual(bad.said, [`The certificate file in ${join(bad.inst.dir, 'certs')} cannot be used. Delete that folder, then press Try again.`]);
  } finally { bad.done(); }
  const mixed = pc({ cert: CERT.replace('NOT-A-REAL', 'ANOTHER') });
  try {
    assert.equal((await mixed.go({ apps: 'basic', inApp: true })).ok, false);
    assert.deepEqual(mixed.said, [
      'The two certificate files do not belong together: the certificate in the key file is not the one in the other file.',
      `They are in ${join(mixed.inst.dir, 'certs')}. Put back the two that belong together, or delete that folder and press Try again.`,
    ]);
  } finally { mixed.done(); }
});

test('Ctrl+C at the question: stopped, nothing chosen, nothing built', async () => {
  const p = pc();
  try {
    const ac = new AbortController();
    p.ctx.ask = async () => { ac.abort(); return null; };
    assert.deepEqual(await p.go({ ask: true, signal: ac.signal }), { ok: false, stopped: true, message: '' });
    assert.deepEqual(readApps(p.inst.dir), {});
    assert.equal(p.w.builds.length, 0);
  } finally { p.done(); }
});

// -- the saved choice ---------------------------------------------------------------------------------------------------

test('apps.json: only what this writes is read back, and anything else in the file is left out', () => {
  const dir = mkdtempSync(join(tmpdir(), 'scrutifai-cli-apps-'));
  try {
    assert.deepEqual(readApps(dir), {});
    saveApps(dir, { choice: ['beta'], built: { hash: 'a'.repeat(64), packs: ['beta'], failed: [], at: '2026-12-23T00:00:00.000Z' } });
    assert.deepEqual(readApps(dir), { choice: ['beta'], built: { hash: 'a'.repeat(64), packs: ['beta'], failed: [], at: '2026-12-23T00:00:00.000Z' } });
    for (const bad of ['{', '[]', '"x"', JSON.stringify({ choice: 'everything' }), JSON.stringify({ choice: ['../x'] }), JSON.stringify({ choice: ['ok'], built: { hash: 'short', packs: [], failed: [] } }),
      JSON.stringify({ built: { hash: 'a'.repeat(64), packs: ['Bad Id'], failed: [] } })]) {
      writeFileSync(join(dir, 'apps.json'), bad);
      const got = readApps(dir);
      assert.ok(got.built === undefined && (got.choice === undefined || JSON.stringify(got.choice) === '["ok"]'), bad);
    }
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

// -- Docker's output ----------------------------------------------------------------------------------------------------

test('BuildWatch: reads the plain build output in any pieces, and takes a pack id only when it is one of this build\'s', () => {
  const seen: string[] = [];
  const w = new BuildWatch(['beta', 'zeta'], { start: (i) => seen.push(i), finish: () => seen.push('finish') });
  const text = step(6, 'beta', 'DONE') + step(7, 'evil', 'DONE') + step(8, 'zeta', 'ERROR', 'pack: no such file');
  for (const ch of text) w.feed(ch);
  assert.deepEqual(seen, ['beta', 'zeta']);
  assert.equal(w.failed(), 'zeta');
  assert.equal(w.reason('zeta'), 'no such file');
  assert.equal(w.reason('beta'), 'done, version 1, 12 MB');
  // a pack script cannot name another pack as the one that failed, or start another pack's line
  const x = new BuildWatch(['beta', 'zeta'], { start: (i) => seen.push(`x:${i}`), finish: () => undefined });
  x.feed(step(6, 'beta', 'DONE').replace('#6 9.912 pack beta: done, version 1, 12 MB', '#6 1.0 pack zeta: installing\n#6 2.0 #9 ERROR: process "/bin/sh -c bash /packs/zeta/install.sh" did not complete successfully'));
  assert.deepEqual(seen.slice(2), ['x:beta']);
  assert.equal(x.failed(), null);
  // the last line of Docker's own summary names the step too
  const y = new BuildWatch(['beta'], { start: () => undefined, finish: () => undefined });
  y.feed('ERROR: failed to build: failed to solve: process "/bin/sh -c bash /packs/beta/install.sh" did not complete successfully: exit code: 1');
  assert.equal(y.failed(), 'beta');
  const z = new BuildWatch(['beta'], { start: () => undefined, finish: () => undefined });
  z.feed('ERROR: failed to build: failed to solve: process "/bin/sh -c bash /packs/finish.sh beta" did not complete successfully: exit code: 1\n');
  assert.equal(z.failed(), null);
});

test('packLine: the name, the size when it was measured, the sentence, what it needs, and a word when it is not tested', () => {
  const p = pc();
  try {
    const packs = loadPacks(join(p.images, 'packs'));
    assert.equal(packLine(packs.get('zeta')!, packs), 'Zeta (1.4 GB): A drawing program.');
    assert.equal(packLine(packs.get('deep')!, packs), 'Deep: Needs two others. Needs Addon (for Zeta) and Alpha Calc. Not tested yet, it may fail.');
  } finally { p.done(); }
});

// -- the starting set is downloaded when the release has somewhere to download from --------------------------------

const REG_BASE = 'ghcr.io/scrutifai/scrutifai-desktop-base:1.2.0';
const withRegistry = (p: ReturnType<typeof pc>) => { Object.assign(p.ctx.env, { SCRUTIFAI_REGISTRY: 'ghcr.io/scrutifai', SCRUTIFAI_VERSION: '1.2.0' }); return p; };

test('ensureImage with a release to download from: a missing starting set is downloaded, then the programs are built on it', async () => {
  const p = withRegistry(pc({ base: false }));
  try {
    const r = await p.go({ apps: ['beta'] });
    assert.equal(r.ok, true);
    assert.deepEqual(p.w.pulls, [REG_BASE]);
    assert.equal(p.said[0], 'Downloading ScrutifAI, part 1 of 1: the starting set of programs for your computers. This is done once.');
    assert.ok(p.w.builds[0]!.dockerfile.includes(`FROM ${REG_BASE}\n`));
    // there now: the next call downloads nothing
    await p.go({ apps: ['beta', 'zeta'] });
    assert.deepEqual(p.w.pulls, [REG_BASE]);
  } finally { p.done(); }
});

test('ensureImage: a download that fails is said in plain words, the choice is kept, and nothing is built', async () => {
  const p = withRegistry(pc({ base: false }));
  try {
    p.w.onPull = () => fail('Error response from daemon: manifest unknown');
    const r = await p.go({ apps: ['beta'] });
    assert.deepEqual(r, { ok: false, message: 'ScrutifAI could not be downloaded: version 1.2.0 is not there to download. Install the newest ScrutifAI.' });
    assert.deepEqual(p.said.slice(1), ['ScrutifAI could not be downloaded: version 1.2.0 is not there to download. Install the newest ScrutifAI.', 'To try again, start ScrutifAI again.']);
    assert.equal(p.w.builds.length, 0);
    assert.deepEqual(readApps(p.inst.dir).choice, ['beta']);
    // the caller that shows the message itself is not told twice
    p.said.length = 0;
    const quiet = await p.go({ apps: ['beta'], quietFailure: true });
    assert.equal(quiet.ok, false);
    assert.deepEqual(p.said, ['Downloading ScrutifAI, part 1 of 1: the starting set of programs for your computers. This is done once.']);
  } finally { p.done(); }
});

test('ensureImage: Ctrl+C during the download stops it, and nothing is built', async () => {
  const p = withRegistry(pc({ base: false }));
  try {
    const ac = new AbortController();
    p.w.onPull = () => { ac.abort(); return fail('context canceled'); };
    assert.deepEqual(await p.go({ apps: ['beta'], signal: ac.signal }), { ok: false, stopped: true, message: '' });
    assert.equal(p.w.builds.length, 0);
    assert.equal(p.said.length, 1);
  } finally { p.done(); }
});

test('ensureImage: a starting set the install names itself is never downloaded, and with no release nothing is', async () => {
  const p = withRegistry(pc({ base: false }));
  try {
    p.inst.env.SCRUTIFAI_DESKTOP_BASE_IMAGE = 'my/base:2';
    const r = await p.go({ apps: ['beta'] });
    assert.equal(r.ok, false);
    // a released copy does not say "not available in this early version": it says why it does not download this one
    assert.deepEqual(p.said, [
      'The starting set of programs for your computers (my/base:2) is not on this PC yet.',
      'The settings file of this install names it itself, so ScrutifAI does not download it. Build it first: see "Build the images" in docs/install.md.',
    ]);
    assert.ok(!r.ok && !r.message.includes('early version'));
    assert.deepEqual(p.w.pulls ?? [], []);
  } finally { p.done(); }
  const q = pc({ base: false });
  try {
    const r = await q.go({ apps: ['beta'] });
    assert.equal(r.ok, false);
    assert.deepEqual(q.said, [
      'The starting set of programs for your computers (scrutifai-desktop-base:dev) is not on this PC yet.',
      'Downloading it is not available in this early version. Build it first: see "Build the images" in docs/install.md.',
    ]);
    assert.deepEqual(q.w.pulls ?? [], []);
  } finally { q.done(); }
});

// -- review round H ---------------------------------------------------------------------------------------------

test('H2: a saved choice that names a program that is no longer in the list does not stop the start: it is left out, said once and saved', async () => {
  const p = pc();
  try {
    writeFileSync(join(p.inst.dir, 'apps.json'), JSON.stringify({ choice: ['alpha', 'gone', 'also-gone'] }));
    const r = await p.go({});
    assert.deepEqual(r, { ok: true, built: true, choice: ['alpha'], installed: ['alpha'], failed: [] });
    assert.equal(p.said[0], 'These programs are no longer in ScrutifAI\'s list, so they were left out: gone, also-gone.');
    assert.deepEqual(readApps(p.inst.dir).choice, ['alpha']);
    // the next start says nothing of it
    p.said.length = 0;
    assert.equal((await p.go({})).ok, true);
    assert.deepEqual(p.said, []);
    // nothing of the list is left: the basic programs
    writeFileSync(join(p.inst.dir, 'apps.json'), JSON.stringify({ choice: ['gone'] }));
    const none = await p.go({});
    assert.equal(none.ok, true);
    assert.equal(p.said[0], 'This program is no longer in ScrutifAI\'s list, so it was left out: gone.');
    assert.equal(readApps(p.inst.dir).choice, 'basic');
  } finally { p.done(); }
});

test('H3, H8: certificate files that do not belong together are never built into the programs, and the page gets a line without the folder\'s full path', async () => {
  const p = pc({ cert: CERT.replace('NOT-A-REAL', 'ANOTHER') });
  try {
    const certs = join(p.inst.dir, 'certs');
    const r = await p.go({ apps: ['beta'] });
    assert.equal(p.w.builds.length, 0);
    assert.deepEqual(p.said, [
      'The two certificate files do not belong together: the certificate in the key file is not the one in the other file.',
      `They are in ${certs}. Put back the two that belong together, or delete that folder and run this again: npx scrutifai start`,
    ]);
    assert.deepEqual(r, { ok: false, message: 'The two certificate files do not belong together: the certificate in the key file is not the one in the other file. They are in the folder .scrutifai/local/certs of your user folder.' });
    // a file that is no certificate at all
    writeFileSync(join(certs, 'mitmproxy-ca-cert.pem'), 'hello');
    p.said.length = 0;
    const bad = await p.go({ apps: ['beta'] });
    assert.deepEqual(p.said, [`The certificate file in ${certs} cannot be used. Delete that folder, then run: npx scrutifai start`]);
    assert.deepEqual(bad, { ok: false, message: 'The certificate file of this PC cannot be used. It is in the folder .scrutifai/local/certs of your user folder.' });
  } finally { p.done(); }
});

test('H4: another image put under the name of this PC\'s own image does not count as the one that was built', async () => {
  const p = pc();
  try {
    assert.equal((await p.go({ apps: ['beta'] })).ok, true);
    const built = p.w.images.get(LOCAL_IMAGE)!;
    assert.equal(readApps(p.inst.dir).built?.id, built);
    assert.deepEqual(await p.go({}), { ok: true, built: false, choice: ['beta'], installed: ['beta'], failed: [] });
    assert.equal(await imageThere(p.ctx, p.ctx.which('docker')!, readApps(p.inst.dir).built), true);
    // someone tags another image with the name
    p.w.images.set(LOCAL_IMAGE, id(999));
    assert.equal(await imageThere(p.ctx, p.ctx.which('docker')!, readApps(p.inst.dir).built), false);
    const again = await p.go({});
    assert.equal(again.ok && again.built, true, 'built again from what was chosen');
    assert.equal(p.w.builds.length, 2);
    assert.equal(readApps(p.inst.dir).built?.id, p.w.images.get(LOCAL_IMAGE));
    // a record from before the id was kept: built once more, then it is known
    const old = readApps(p.inst.dir);
    writeFileSync(join(p.inst.dir, 'apps.json'), JSON.stringify({ choice: old.choice, built: { hash: old.built!.hash, packs: old.built!.packs, failed: [], at: '' } }));
    assert.equal(readApps(p.inst.dir).built?.id, undefined);
    const once = await p.go({});
    assert.equal(once.ok && once.built, true);
    const then = await p.go({});
    assert.equal(then.ok && then.built, false);
  } finally { p.done(); }
});

test('H12: the question takes 1, 2, 3 or the whole word, never a word that only starts like one', async () => {
  const p = pc();
  try {
    // "blender" is not "basic": asked again, then the whole word counts
    const asked = answers(p, 'blender', 'Basic');
    const r = await p.go({ ask: true });
    assert.equal(r.ok && r.choice, 'basic');
    assert.equal(asked.length, 2);
    assert.ok(p.said.includes(SAY.pickAgain));
    for (const [typed, want] of [['recommended', 'recommended'], ['1', 'recommended'], ['', 'recommended'], ['BASIC', 'basic'], [' 2 ', 'basic']] as const) {
      const q = pc();
      try {
        answers(q, typed);
        const got = await q.go({ ask: true });
        assert.equal(got.ok && got.choice, want, JSON.stringify(typed));
      } finally { q.done(); }
    }
    for (const typed of ['pick', 'list', '3']) {
      const q = pc();
      try {
        const qa = answers(q, typed, 'beta');
        const got = await q.go({ ask: true });
        assert.deepEqual(got.ok && got.choice, ['beta'], typed);
        assert.equal(qa.length, 2);
      } finally { q.done(); }
    }
  } finally { p.done(); }
});

test('H12: three answers that are none of the three: the basic programs, with a line that says so. No large download nobody chose', async () => {
  const p = pc();
  try {
    const asked = answers(p, 'r', 'b', 'yes please', 'never asked');
    const r = await p.go({ ask: true });
    assert.equal(asked.length, 3);
    assert.equal(r.ok && r.choice, 'basic');
    assert.deepEqual(r.ok && r.installed, []);
    assert.equal(p.said.filter((l) => l === SAY.pickAgain).length, 2);
    assert.ok(p.said.includes('None of the answers was 1, 2 or 3, so your computers get the basic programs. To choose others, run: npx scrutifai apps'));
    assert.equal(readApps(p.inst.dir).choice, 'basic');
  } finally { p.done(); }
});

test('H8: what Docker said last goes to the window and the page as plain letters, each line cut short', async () => {
  const p = pc();
  try {
    p.w.onBuild = () => ({ result: fail(`step failed\n\u001b]0;title\u0007\u001b[2Jwiped\r\n${'x'.repeat(1000)}\ncaf\u00e9 \u202egnp.exe`) });
    const r = await p.go({ apps: 'basic' });
    assert.equal(r.ok, false);
    const all = [...p.said, r.ok ? '' : r.message];
    for (const text of all) assert.doesNotMatch(text, /[^\x20-\x7e\n]/, JSON.stringify(text));
    const docker = p.said[p.said.indexOf(SAY.failed) + 1]!.split('\n');
    assert.deepEqual(docker, ['step failed', ']0;title[2Jwiped', 'x'.repeat(300), 'caf gnp.exe']);
    assert.ok(!r.ok && r.message.length < 1000);
  } finally { p.done(); }
});

test('H9: the name of the starting set is checked before Docker is asked about it', async () => {
  const p = pc();
  try {
    p.inst.env.SCRUTIFAI_DESKTOP_BASE_IMAGE = '--format={{.Config.Env}}';
    const r = await p.go({ apps: 'basic' });
    assert.deepEqual(r, { ok: false, message: 'The settings file of this install has a name Docker cannot use, in the line SCRUTIFAI_DESKTOP_BASE_IMAGE. Correct that line or take it out, then start ScrutifAI again.' });
    assert.deepEqual(p.ctx.ran.filter((x) => /docker/.test(x.file)), [], 'Docker was not called');
    assert.equal(readApps(p.inst.dir).choice, undefined);
  } finally { p.done(); }
});

// -- round M (RA-7): the desktop app still opens when a changed choice cannot be built --------------------------------

const KEPT = 'The programs for your computers could not be changed this time, so your computers keep the programs they had. To try again, open Programs in ScrutifAI.';

test('round M (RA-7): keepOld: a build that fails as a whole keeps the last build, says one line, and leaves what is saved true', async () => {
  const p = pc();
  try {
    assert.equal((await p.go({ apps: 'basic' })).ok, true);
    const before = readApps(p.inst.dir);
    const image = p.w.images.get(LOCAL_IMAGE);
    p.said.length = 0;
    p.w.onBuild = () => ({ result: fail('ERROR: failed to solve: no space left on device') });
    const r = await p.go({ apps: 'recommended', inApp: true, keepOld: true });
    assert.deepEqual(r, { ok: true, built: false, kept: true, choice: 'recommended', installed: [], failed: [] });
    assert.deepEqual(p.said.slice(1), [KEPT]);
    // the choice is the new one, what the computers have is the old build: the page Programs shows both as they are
    const saved = readApps(p.inst.dir);
    assert.equal(saved.choice, 'recommended');
    assert.deepEqual(saved.built, before.built);
    assert.equal(p.w.images.get(LOCAL_IMAGE), image);
    assert.deepEqual(p.w.removed, []);
    assert.equal(await imageThere(p.ctx, p.ctx.which('docker')!, saved.built), true);
    assert.equal(buildUnderWay(p.inst.dir), null);
    // the next start tries the build again, and a build that works then is taken
    const n = p.w.builds.length;
    assert.equal((await p.go({ inApp: true, keepOld: true })).ok, true);
    assert.equal(p.w.builds.length, n + 1);
    p.w.onBuild = undefined;
    const good = await p.go({ inApp: true, keepOld: true });
    assert.ok(good.ok && good.built && !('kept' in good));
    // without keepOld (a terminal, the page Programs) the failure is said as before
    p.w.onBuild = () => ({ result: fail('ERROR: failed to solve: no space left on device') });
    assert.equal((await p.go({ apps: 'basic', inApp: true })).ok, false);
  } finally { p.done(); }
});

test('round M (RA-7): keepOld never keeps a build that stands on another starting set or certificate, or one that is not this PC\'s own', async () => {
  const full = () => ({ result: fail('ERROR: failed to solve: no space left on device') });
  // another starting set (a newer ScrutifAI)
  const base = pc();
  try {
    assert.equal((await base.go({ apps: 'basic' })).ok, true);
    base.w.images.set(BUILT_HERE.base, id(7));
    base.w.onBuild = full;
    base.said.length = 0;
    assert.equal((await base.go({ inApp: true, keepOld: true })).ok, false);
    assert.ok(!base.said.includes(KEPT));
  } finally { base.done(); }
  // another certificate: the computers of the old build could not reach the internet
  const cert = pc();
  try {
    assert.equal((await cert.go({ apps: 'basic' })).ok, true);
    const other = CERT.replace('NOT-A-REAL', 'ANOTHER-NOT-REAL');
    writeFileSync(join(cert.inst.dir, 'certs', 'mitmproxy-ca.pem'), KEY + other);
    writeFileSync(join(cert.inst.dir, 'certs', 'mitmproxy-ca-cert.pem'), other);
    cert.w.onBuild = full;
    assert.equal((await cert.go({ inApp: true, keepOld: true })).ok, false);
  } finally { cert.done(); }
  // a build from before this was kept (no note of what it stands on), an image another hand put under the name,
  // and no image at all
  for (const change of ['old-note', 'other-image', 'no-image'] as const) {
    const p = pc();
    try {
      assert.equal((await p.go({ apps: 'basic' })).ok, true);
      const s = readApps(p.inst.dir);
      if (change === 'old-note') { const { ground: _g, ...built } = s.built!; saveApps(p.inst.dir, { ...s, built }); }
      if (change === 'other-image') p.w.images.set(LOCAL_IMAGE, id(55));
      if (change === 'no-image') p.w.images.delete(LOCAL_IMAGE);
      p.w.onBuild = full;
      assert.equal((await p.go({ apps: 'recommended', inApp: true, keepOld: true })).ok, false, change);
    } finally { p.done(); }
  }
});
