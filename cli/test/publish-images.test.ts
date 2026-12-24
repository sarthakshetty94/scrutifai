// scripts/publish_images.ps1: the owner's one step at release time. It tags and pushes the three parts built on the
// PC, reads back their digests and writes the release constant into cli/src/release.ts.
//
// No Docker runs here. The script is given a stand-in (fake-docker-cli.mjs, through a .cmd file), a copy of
// release.ts in a temp folder, a Docker settings folder of the test's own, a registry name that cannot exist
// (.invalid) and a PATH without Docker. What this cannot prove is listed in the report: a real sign-in check, a real
// push and the digest a real registry answers with.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { BUILT_HERE, checkRelease, PARTS, partName, pullRef, REGISTRY, releaseOf, VERSION, type Release } from '../src/release.ts';

const SCRIPT = fileURLToPath(new URL('../../scripts/publish_images.ps1', import.meta.url));
const SOURCE = fileURLToPath(new URL('../src/release.ts', import.meta.url));
const FAKE = fileURLToPath(new URL('./fake-docker-cli.mjs', import.meta.url));
const SYSTEM = join(process.env.SystemRoot ?? 'C:\\Windows', 'System32');

function findPwsh(): string | null {
  if (process.platform !== 'win32') return null;
  const r = spawnSync(join(SYSTEM, 'where.exe'), ['pwsh.exe'], { encoding: 'utf8' });
  const first = r.status === 0 ? r.stdout.split(/\r?\n/)[0]!.trim() : '';
  if (!first) return null;
  // (a copy from the Store is a link that existsSync does not see, so it is asked for its version instead)
  const v = spawnSync(first, ['-NoLogo', '-NoProfile', '-NonInteractive', '-Command', '$PSVersionTable.PSVersion.Major'], { encoding: 'utf8' });
  return v.status === 0 && Number(v.stdout.trim()) >= 7 ? first : null;
}
const PWSH = findPwsh();
const skip = !PWSH && 'needs Windows with PowerShell 7 (pwsh)';

const REG = 'registry.invalid/scrutifai';
const D = (c: string) => `sha256:${c.repeat(64)}`;
const remote = (part: 'server' | 'egress' | 'desktop-base', version = '0.3.0') => `${REG}/scrutifai-${part}:${version}`;
const pushed = (version: string, digest: string) => `The push refers to repository [${REG}/x]\n5f70bf18a086: Pushed\n${version}: digest: ${digest} size: 2413`;
const MB = 1024 * 1024;

interface State {
  stopped?: boolean;
  images?: Record<string, { id: string; size: number; created?: string }>;
  push?: Record<string, { code?: number; out: string }>;
  repoDigests?: Record<string, string[]>;
  manifests?: Record<string, unknown>;
}
/** The three parts are built, every push works, and the registry answers with a digest and a size for each. */
function good(): State {
  return {
    images: {
      [BUILT_HERE.server]: { id: D('1'), size: 900 * MB, created: '2026-12-21T18:30:59.5Z' },
      [BUILT_HERE.egress]: { id: D('2'), size: 300 * MB },
      [BUILT_HERE.base]: { id: D('3'), size: 5000 * MB },
    },
    push: {
      [remote('server')]: { out: pushed('0.3.0', D('a')) },
      [remote('egress')]: { out: pushed('0.3.0', D('b')) },
      [remote('desktop-base')]: { out: pushed('0.3.0', D('c')) },
    },
    repoDigests: {
      [remote('server')]: [`${REG}/scrutifai-server@${D('a')}`],
      // an older push of the same part is still listed: the one this push answered with is taken
      [remote('egress')]: [`${REG}/scrutifai-egress@${D('9')}`, `${REG}/scrutifai-egress@${D('b')}`],
      // nothing listed: the push's own line is taken
      [remote('desktop-base')]: [],
    },
    manifests: {
      [remote('server')]: { schemaVersion: 2, config: { size: 4000 }, layers: [{ size: 200 * MB }, { size: 112 * MB }] },
      // a list of manifests (one per kind of PC, and Docker's own notes): the one for linux is looked up by its digest
      [remote('egress')]: { schemaVersion: 2, manifests: [{ digest: D('e'), platform: { os: 'unknown', architecture: 'unknown' } }, { digest: D('f'), platform: { os: 'linux', architecture: 'amd64' } }] },
      [`${REG}/scrutifai-egress@${D('f')}`]: { schemaVersion: 2, config: { size: 1000 }, layers: [{ size: 95 * MB }] },
      // the size of the third cannot be read: it is left out, and the download line then shows none
    },
  };
}

interface Run { code: number | null; out: string; calls: string[][]; file: string; before: string; dir: string }
function publish(args: string[], state: State, o: { signedIn?: string[] | null; source?: string } = {}): Run {
  const dir = mkdtempSync(join(tmpdir(), 'scrutifai-publish-'));
  const file = join(dir, 'release.ts');
  if (o.source !== undefined) writeFileSync(file, o.source); else cpSync(SOURCE, file);
  const before = readFileSync(file, 'utf8');
  const shim = join(dir, 'docker.cmd');
  writeFileSync(shim, `@"${process.execPath}" "${FAKE}" %*\r\n`);
  writeFileSync(join(dir, 'state.json'), JSON.stringify(state));
  writeFileSync(join(dir, 'log.txt'), '');
  mkdirSync(join(dir, 'docker-config'));
  // null: no settings file at all. Otherwise the registries Docker is signed in to (the tokens are in a helper).
  const signedIn = o.signedIn === undefined ? ['registry.invalid'] : o.signedIn;
  if (signedIn) writeFileSync(join(dir, 'docker-config', 'config.json'), JSON.stringify({ auths: Object.fromEntries(signedIn.map((h) => [h, {}])), credsStore: 'desktop' }));
  const r = spawnSync(PWSH!, ['-NoLogo', '-NoProfile', '-NonInteractive', '-File', SCRIPT, ...args, '-Docker', shim, '-ReleaseFile', file], {
    encoding: 'utf8',
    env: {
      SystemRoot: process.env.SystemRoot, ComSpec: join(SYSTEM, 'cmd.exe'), PATHEXT: '.COM;.EXE;.BAT;.CMD', TEMP: process.env.TEMP, TMP: process.env.TMP, USERPROFILE: dir, HOME: dir,
      // no Docker on this PATH: a slip in the script cannot reach the real one
      PATH: [dirname(PWSH!), SYSTEM].join(';'),
      DOCKER_CONFIG: join(dir, 'docker-config'), FAKE_DOCKER_STATE: join(dir, 'state.json'), FAKE_DOCKER_LOG: join(dir, 'log.txt'),
    } as NodeJS.ProcessEnv,
  });
  const calls = readFileSync(join(dir, 'log.txt'), 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l) as string[]);
  return { code: r.status, out: `${r.stdout}${r.stderr}`, calls, file, before, dir };
}
const done = (r: Run) => rmSync(r.dir, { recursive: true, force: true });
const changing = (r: Run) => r.calls.filter((c) => !(c[0] === 'image' && c[1] === 'inspect') && c[0] !== 'manifest');
const ARGS = ['-Registry', REG, '-Version', '0.3.0'];
/** The version of the command: the example the sentences give. */
const PACKAGE_VERSION = (JSON.parse(readFileSync(fileURLToPath(new URL('../package.json', import.meta.url)), 'utf8')) as { version: string }).version;

test('the script names the same three parts and checks its two inputs by the same rules as release.ts', () => {
  const text = readFileSync(SCRIPT, 'utf8');
  for (const name of Object.values(BUILT_HERE)) assert.ok(text.includes(`'${name}'`), name);
  for (const part of PARTS) assert.ok(text.includes(`'${partName(releaseOf({ SCRUTIFAI_REGISTRY: 'x.example', SCRUTIFAI_VERSION: 'v' }), part).slice('x.example/'.length, -2)}'`), part);
  assert.ok(text.includes(`'${REGISTRY.source}'`), 'the registry rule');
  assert.ok(text.includes(`'${VERSION.source}'`), 'the version rule');
  // it never signs in, never downloads, never removes
  assert.doesNotMatch(text, /Invoke-Docker[^\n]*'(login|logout|pull|rmi|rm|prune)'/);
});

test('a registry or a version that is not one stops the script before Docker is called', { skip }, () => {
  for (const [args, sentence] of [
    [['-Registry', 'GHCR.io/Scrutifai', '-Version', '0.3.0'], '-Registry is not a place Docker can publish to. It looks like: ghcr.io/scrutifai'],
    [['-Registry', 'ghcr.io/scrutifai/', '-Version', '0.3.0'], '-Registry is not a place Docker can publish to. It looks like: ghcr.io/scrutifai'],
    [['-Registry', `${REG}:0.3.0`, '-Version', '0.3.0'], '-Registry is not a place Docker can publish to. It looks like: ghcr.io/scrutifai'],
    [['-Registry', REG, '-Version', 'a b'], `-Version is not a version. It looks like: ${PACKAGE_VERSION}`],
    [['-Registry', REG, '-Version', '1/2'], `-Version is not a version. It looks like: ${PACKAGE_VERSION}`],
  ] as const) {
    const r = publish([...args], good());
    try {
      assert.equal(r.code, 1, r.out);
      assert.ok(r.out.includes(sentence), r.out);
      assert.deepEqual(r.calls, []);
      assert.equal(readFileSync(r.file, 'utf8'), r.before);
    } finally { done(r); }
  }
});

test('a part that is not built, Docker not running, Docker not signed in: a plain sentence, nothing tagged, nothing pushed, the file as it was', { skip }, () => {
  const missing = good();
  delete missing.images![BUILT_HERE.egress];
  for (const [state, o, sentences] of [
    [missing, {}, ['scrutifai-egress:open-dev is not built on this PC. Build it first: see "Build the images" in docs/install.md.']],
    [{ ...good(), stopped: true }, {}, ['Docker is not running. Start Docker Desktop, then run this again.']],
    [good(), { signedIn: ['ghcr.io'] }, ['Docker is not signed in to registry.invalid on this PC. Sign in first with: docker login registry.invalid', 'Nothing was published and nothing was changed.']],
    [good(), { signedIn: null }, ['Docker is not signed in to registry.invalid on this PC. Sign in first with: docker login registry.invalid']],
  ] as [State, { signedIn?: string[] | null }, string[]][]) {
    for (const more of [[], ['-WhatIf']]) {
      const r = publish([...ARGS, ...more], state, o);
      try {
        assert.equal(r.code, 1, r.out);
        for (const s of sentences) assert.ok(r.out.includes(s), r.out);
        assert.deepEqual(changing(r), []);
        assert.equal(readFileSync(r.file, 'utf8'), r.before);
      } finally { done(r); }
    }
  }
});

test('-WhatIf shows the three parts and every command, runs none that changes anything, and leaves the file as it was', { skip }, () => {
  const r = publish([...ARGS, '-WhatIf'], good());
  try {
    assert.equal(r.code, 0, r.out);
    assert.deepEqual(r.calls, Object.values(BUILT_HERE).map((n) => ['image', 'inspect', '--format', '{{.Id}},{{.Size}},{{.Created}}', n]), 'it only looks');
    assert.ok(r.out.includes('Dry run: nothing is changed.'), r.out);
    // each part with its id, the day and time it was built, and its size: a part left from an older build is seen
    for (const [name, id, built, size] of [[BUILT_HERE.server, '111111111111', '2026-12-21 18:30 UTC', '0.9 GB'], [BUILT_HERE.egress, '222222222222', '2026-12-20 09:08 UTC', '0.3 GB'], [BUILT_HERE.base, '333333333333', '2026-12-20 09:08 UTC', '4.9 GB']]) {
      assert.match(r.out, new RegExp(`${name.replace(/[.]/g, '\\.')}\\s+${id}\\s+built ${built}\\s+${size.replace('.', '\\.')}`), r.out);
    }
    // the tag is given to the id that was shown, not to whatever has the name a moment later
    for (const [id, there] of [[D('1'), remote('server')], [D('2'), remote('egress')], [D('3'), remote('desktop-base')]]) {
      assert.ok(r.out.includes(`docker tag ${id} ${there}`), r.out);
      assert.ok(r.out.includes(`docker push ${there}`), r.out);
    }
    assert.ok(r.out.includes(`write ${r.file}`), r.out);
    assert.equal(readFileSync(r.file, 'utf8'), r.before);
  } finally { done(r); }
});

test('a real run tags, pushes, reads the digests back and writes the constant: the file loads, and says what was published', { skip }, async () => {
  const r = publish(ARGS, good());
  try {
    assert.equal(r.code, 0, r.out);
    assert.deepEqual(changing(r), [
      ['tag', D('1'), remote('server')], ['push', remote('server')],
      ['tag', D('2'), remote('egress')], ['push', remote('egress')],
      ['tag', D('3'), remote('desktop-base')], ['push', remote('desktop-base')],
    ]);
    const after = readFileSync(r.file, 'utf8');
    const expected: Release = {
      registry: REG, version: '0.3.0',
      digests: { server: D('a'), egress: D('b'), base: D('c') },
      sizes: { server: 312, egress: 95 },
    };
    const loaded = (await import(pathToFileURL(r.file).href)) as typeof import('../src/release.ts');
    assert.deepEqual(loaded.RELEASE, expected);
    assert.deepEqual(loaded.checkRelease(loaded.RELEASE), expected);
    assert.deepEqual(checkRelease(expected), expected);
    // the CLI then fetches each part by the digest that was read back
    assert.deepEqual(PARTS.map((p) => pullRef(expected, p)), [`${REG}/scrutifai-server@${D('a')}`, `${REG}/scrutifai-egress@${D('b')}`, `${REG}/scrutifai-desktop-base@${D('c')}`]);
    // only the lines between the two marks changed, and the line ends are the file's own
    const outside = (t: string) => [t.slice(0, t.indexOf('// <release>')), t.slice(t.indexOf('// </release>'))];
    assert.deepEqual(outside(after), outside(r.before));
    assert.equal(after.includes('\r\n'), r.before.includes('\r\n'));
    assert.equal(after.split('// <release>').length, 2);
    assert.ok(!after.startsWith('\ufeff'));
    assert.ok(r.out.includes(`Wrote ${r.file}`), r.out);
    assert.ok(r.out.includes('The download size of scrutifai-desktop-base could not be read'), r.out);
    // a second run on the written file gives the same file
    const again = publish(ARGS, good(), { source: after });
    try {
      assert.equal(again.code, 0, again.out);
      assert.equal(readFileSync(again.file, 'utf8'), after);
    } finally { done(again); }
  } finally { done(r); }
});

test('a file with Windows line ends keeps them', { skip }, async () => {
  const crlf = readFileSync(SOURCE, 'utf8').replace(/\r?\n/g, '\r\n');
  const r = publish(ARGS, good(), { source: crlf });
  try {
    assert.equal(r.code, 0, r.out);
    const after = readFileSync(r.file, 'utf8');
    assert.ok(!/[^\r]\n/.test(after), 'every line ends as before');
    assert.ok(after.includes(`registry: '${REG}',\r\n`));
  } finally { done(r); }
});

test('an upload that is refused, one that fails, a digest that cannot be read, a file without the marks: the file is as it was', { skip }, () => {
  const refused = good();
  refused.push![remote('server')] = { code: 1, out: 'denied: requested access to the resource is denied' };
  const second = good();
  second.push![remote('egress')] = { code: 1, out: 'received unexpected HTTP status: 503 Service Unavailable\n\u001b[31mtry later' };
  const noDigest = good();
  noDigest.push![remote('desktop-base')] = { out: 'pushed, and no more is said' };
  const twoDigests = good();
  twoDigests.push![remote('egress')] = { out: 'pushed, and no more is said' };
  for (const [state, source, sentences, pushes] of [
    [refused, undefined, ['registry.invalid did not take the upload: Docker is not signed in there, or this account may not publish to registry.invalid/scrutifai.', 'Sign in with: docker login registry.invalid'], 1],
    [second, undefined, [`Docker could not publish ${remote('egress')}. Docker said:`, '503 Service Unavailable', 'It is safe to run this again.'], 2],
    [noDigest, undefined, [`Docker did not say under which digest ${remote('desktop-base')} was published.`], 3],
    [twoDigests, undefined, [`Docker did not say under which digest ${remote('egress')} was published.`], 2],
    [good(), 'export const RELEASE = {};\n', ['does not have the two marks'], 0],
    [good(), `${readFileSync(SOURCE, 'utf8')}\n// <release>\n`, ['does not have the two marks'], 0],
  ] as [State, string | undefined, string[], number][]) {
    const r = publish(ARGS, state, { source });
    try {
      assert.equal(r.code, 1, r.out);
      for (const s of sentences) assert.ok(r.out.includes(s), r.out);
      assert.equal(r.calls.filter((c) => c[0] === 'push').length, pushes, r.out);
      assert.equal(readFileSync(r.file, 'utf8'), r.before);
      assert.ok(!r.out.includes('\u001b'), 'what Docker said is shown as plain letters');
      assert.ok(!r.out.includes('Wrote '));
    } finally { done(r); }
  }
});
