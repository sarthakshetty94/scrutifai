// The one place for the names of ScrutifAI's downloaded parts (src/release.ts). With no registry the names are the
// ones a developer builds on the PC, and nothing is downloaded.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import {
  BUILT_HERE, checkRelease, DIGEST, PARTS, partName, pullRef, REGISTRY, RELEASE, releaseOf, VERSION, type Release,
} from '../src/release.ts';
import { DEFAULTS } from '../src/local.ts';
import { IMAGE_NAME } from '../src/docker.ts';

const SOURCE = fileURLToPath(new URL('../src/release.ts', import.meta.url));
const COMPOSE = fileURLToPath(new URL('../../deploy/open/docker-compose.yml', import.meta.url));
const D = (c: string) => `sha256:${c.repeat(64)}`;
const published: Release = { registry: 'ghcr.io/scrutifai', version: '1.2.0', digests: { server: D('a'), base: D('c') }, sizes: { base: 1100 } };

test('the release in this copy is well formed, and its file keeps the marks the publish script writes between', () => {
  assert.deepEqual(checkRelease(RELEASE), RELEASE);
  const text = readFileSync(SOURCE, 'utf8');
  assert.equal(text.split('// <release>').length, 2);
  assert.equal(text.split('// </release>').length, 2);
  assert.ok(text.indexOf('// <release>') < text.indexOf('export const RELEASE') && text.indexOf('export const RELEASE') < text.indexOf('// </release>'));
  // nothing but types comes from another file: the publish script's test loads a copy of this file from a temp folder
  assert.ok(!/^import (?!type )/m.test(text));
});

test('with no registry the three names are the ones built on the PC, the same as before', () => {
  const r = releaseOf({}, { registry: '', version: '0.1.0', digests: {}, sizes: {} });
  assert.deepEqual(PARTS.map((p) => partName(r, p)), ['scrutifai-server:open-dev', 'scrutifai-egress:open-dev', 'scrutifai-desktop-base:dev']);
  assert.deepEqual(PARTS.map((p) => pullRef(r, p)), PARTS.map((p) => partName(r, p)));
  assert.deepEqual([BUILT_HERE.server, BUILT_HERE.egress, BUILT_HERE.base], [DEFAULTS.serverImage, DEFAULTS.egressImage, 'scrutifai-desktop-base:dev']);
  // the Compose file's own defaults are these names: `up` swaps exactly these texts for a release's names
  const compose = readFileSync(COMPOSE, 'utf8');
  assert.equal(compose.split(`:-${BUILT_HERE.server}}`).length - 1, 3, 'the app, the worker and the computer starter');
  assert.equal(compose.split(`:-${BUILT_HERE.egress}}`).length - 1, 1);
});

test('with a registry the names are <registry>/<part>:<version>, and a part with a digest is fetched by it', () => {
  const r = releaseOf({}, published);
  assert.deepEqual(PARTS.map((p) => partName(r, p)), [
    'ghcr.io/scrutifai/scrutifai-server:1.2.0', 'ghcr.io/scrutifai/scrutifai-egress:1.2.0', 'ghcr.io/scrutifai/scrutifai-desktop-base:1.2.0',
  ]);
  assert.equal(pullRef(r, 'server'), `ghcr.io/scrutifai/scrutifai-server@${D('a')}`);
  assert.equal(pullRef(r, 'egress'), 'ghcr.io/scrutifai/scrutifai-egress:1.2.0', 'no digest: by its version');
  assert.equal(pullRef(r, 'base'), `ghcr.io/scrutifai/scrutifai-desktop-base@${D('c')}`);
  assert.equal(r.sizes.base, 1100);
});

test('a developer sets the registry and the version in the environment, without editing the file', () => {
  const none = { registry: '', version: '0.1.0', digests: {}, sizes: {} };
  const r = releaseOf({ SCRUTIFAI_REGISTRY: 'localhost:5000/try', SCRUTIFAI_VERSION: 'test-1' }, none);
  assert.deepEqual(r, { registry: 'localhost:5000/try', version: 'test-1', digests: {}, sizes: {} });
  assert.equal(partName(r, 'egress'), 'localhost:5000/try/scrutifai-egress:test-1');
  assert.equal(releaseOf({ SCRUTIFAI_REGISTRY: 'ghcr.io/me' }, none).version, '0.1.0', 'the version of the file');
  assert.equal(releaseOf({ SCRUTIFAI_VERSION: '9' }, none).registry, '', 'a version alone downloads nothing');
  assert.equal(releaseOf({ SCRUTIFAI_REGISTRY: '', SCRUTIFAI_VERSION: '' }, none).registry, '', 'empty counts as not set');
  // Windows names have no case
  assert.equal(releaseOf({ scrutifai_registry: 'ghcr.io/me' }, none).registry, 'ghcr.io/me');
  // the digests belong to one registry and one version: another place or version is fetched by its name
  assert.deepEqual(releaseOf({ SCRUTIFAI_REGISTRY: 'ghcr.io/other' }, published).digests, {});
  assert.deepEqual(releaseOf({ SCRUTIFAI_VERSION: '1.3.0' }, published).digests, {});
  assert.deepEqual(releaseOf({ SCRUTIFAI_VERSION: '1.3.0' }, published).sizes, {});
  assert.deepEqual(releaseOf({ SCRUTIFAI_REGISTRY: 'ghcr.io/scrutifai', SCRUTIFAI_VERSION: '1.2.0' }, published), published);
});

test('a registry, version or digest that is not plain is refused, wherever it comes from', () => {
  for (const good of ['ghcr.io/scrutifai', 'docker.io/scrutifai', 'localhost:5000', 'registry.example.com:443/a/b-c_d.e']) assert.ok(REGISTRY.test(good), good);
  for (const bad of ['-x', 'ghcr.io/', '/x', 'ghcr.io//x', 'GHCR.io/x', 'a b', 'ghcr.io/x:1', 'ghcr.io/x@sha256', 'x/--y', 'x\ny', 'x;y', 'x$y', 'a'.repeat(201), 'https://ghcr.io/x', 'x/..', 'x/.y']) {
    assert.ok(!REGISTRY.test(bad), bad);
    assert.throws(() => releaseOf({ SCRUTIFAI_REGISTRY: bad }), /SCRUTIFAI_REGISTRY/);
  }
  for (const good of ['0.1.0', '1.2.0-rc.1', 'dev', 'open_dev']) assert.ok(VERSION.test(good), good);
  for (const bad of ['-1', '.1', '1 2', '1:2', '1/2', '1@2', 'v'.repeat(129), '1\n']) {
    assert.ok(!VERSION.test(bad), bad);
    assert.throws(() => releaseOf({ SCRUTIFAI_REGISTRY: 'ghcr.io/x', SCRUTIFAI_VERSION: bad }), /SCRUTIFAI_VERSION/);
  }
  assert.ok(DIGEST.test(D('0')) && !DIGEST.test('sha256:abc') && !DIGEST.test(`sha512:${'a'.repeat(64)}`) && !DIGEST.test(`${D('a')}\n`));
  // the file's own constant: a wrong shape is an error, never a name passed on to Docker
  const bad = (r: unknown) => assert.throws(() => checkRelease(r as Release), /Install ScrutifAI again/);
  bad({ ...published, registry: 'x y' });
  bad({ ...published, version: '' });
  bad({ ...published, digests: { server: 'latest' } });
  bad({ ...published, digests: { other: D('a') } });
  bad({ ...published, sizes: { base: -1 } });
  bad({ ...published, sizes: { base: 1.5 } });
  bad({ registry: '', version: '1', digests: { server: D('a') }, sizes: {} }); // digests with nowhere to fetch from
  bad(null);
  // a part that is not one of the three has no name
  assert.throws(() => partName(published, 'postgres' as never));
  assert.throws(() => pullRef(published, '__proto__' as never));
});

test('H9: every name a release gives is one Docker takes as a name, never as an option', () => {
  for (const env of [{}, { SCRUTIFAI_REGISTRY: 'ghcr.io/scrutifai', SCRUTIFAI_VERSION: '0.1.0' }, { SCRUTIFAI_REGISTRY: 'localhost:5000', SCRUTIFAI_VERSION: 'RC_1.x-y' }]) {
    const r = releaseOf(env);
    for (const part of PARTS) {
      assert.match(partName(r, part), IMAGE_NAME);
      assert.match(pullRef(r, part), IMAGE_NAME);
    }
  }
  const pinned = checkRelease({ registry: 'ghcr.io/scrutifai', version: '0.1.0', digests: { server: `sha256:${'a'.repeat(64)}` }, sizes: {} });
  assert.match(pullRef(pinned, 'server'), IMAGE_NAME);
  for (const bad of ['-x', '--format=x', 'a b', 'a\nb', '', 'x'.repeat(201)]) assert.doesNotMatch(bad, IMAGE_NAME);
});

test('SCRUTIFAI_REGISTRY=none: a released copy uses the parts built on this PC, and has nothing to download', () => {
  const r = releaseOf({ SCRUTIFAI_REGISTRY: 'none' }, published);
  assert.deepEqual(r, { registry: '', version: '1.2.0', digests: {}, sizes: {} });
  assert.deepEqual(PARTS.map((p) => partName(r, p)), [BUILT_HERE.server, BUILT_HERE.egress, BUILT_HERE.base]);
  assert.deepEqual(PARTS.map((p) => pullRef(r, p)), [BUILT_HERE.server, BUILT_HERE.egress, BUILT_HERE.base]);
  // only that one word, in small letters: another word is a place, as before
  assert.equal(releaseOf({ SCRUTIFAI_REGISTRY: 'nonesuch' }, published).registry, 'nonesuch');
  assert.throws(() => releaseOf({ SCRUTIFAI_REGISTRY: 'None' }, published), /SCRUTIFAI_REGISTRY is not a place/);
  // the tests of the commands run with it, so they do not depend on what this copy was published as
  assert.equal(releaseOf({ scrutifai_registry: 'none' }).registry, '');
});

test('M7: the example in the sentence about a wrong version is the version of this copy', () => {
  assert.throws(() => releaseOf({ SCRUTIFAI_VERSION: 'a b' }, published), { message: 'SCRUTIFAI_VERSION is not a version ScrutifAI can download. It looks like: 1.2.0' });
  assert.throws(() => releaseOf({ SCRUTIFAI_VERSION: '1/2' }), { message: `SCRUTIFAI_VERSION is not a version ScrutifAI can download. It looks like: ${RELEASE.version}` });
});
