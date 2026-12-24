// Contract C4: the CLI config keeps two places, `local` (this PC) and `cloud` (ScrutifAI's servers).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import {
  activePlace, configPath, DEFAULT_API, DEFAULT_WEB, getPlace, loadConfig, loadLocalPlace, loadPlaces, saveConfig,
  saveLocalPlace, savePlace, setActivePlace, withPlace,
} from '../src/config.ts';
import { logout } from '../src/login.ts';
import { tempCtx, type TestCtx } from './helpers.ts';

const OLD = { api: 'https://old.example', web: 'https://old-web.example', token: 'scr_old_token' };
const LOCAL = { api: 'http://localhost:8000', web: 'http://localhost:8080', token: 'scr_local_token' };

function writeRaw(ctx: TestCtx, value: unknown) {
  mkdirSync(dirname(configPath(ctx)), { recursive: true });
  writeFileSync(configPath(ctx), JSON.stringify(value));
}
const raw = (ctx: TestCtx) => JSON.parse(readFileSync(configPath(ctx), 'utf8'));

test('no config file: the only place is cloud, at the hosted address, and it is the active one', () => {
  const ctx = tempCtx();
  try {
    const p = loadPlaces(ctx);
    assert.equal(p.active, 'cloud');
    assert.equal(p.local, undefined);
    assert.deepEqual(p.cloud, { api: DEFAULT_API, web: DEFAULT_WEB });
    assert.equal(getPlace(ctx, 'local'), undefined);
  } finally { ctx.cleanup(); }
});

test('an old single-place config is read as the cloud place', () => {
  const ctx = tempCtx();
  try {
    writeRaw(ctx, OLD);
    const p = loadPlaces(ctx);
    assert.deepEqual(p.cloud, OLD);
    assert.equal(p.local, undefined);
    assert.equal(p.active, 'cloud');
    assert.deepEqual(loadConfig(ctx), OLD);
  } finally { ctx.cleanup(); }
});

test('savePlace("local") keeps the old sign-in as cloud, writes the new shape, and local becomes the active place', () => {
  const ctx = tempCtx();
  try {
    writeRaw(ctx, OLD);
    savePlace(ctx, 'local', { ...LOCAL, web: 'http://localhost:8080/' });
    // the old top keys stay as a copy of the cloud place, for an older CLI on the same PC (round 8, O-6)
    assert.deepEqual(raw(ctx), { ...OLD, places: { local: LOCAL, cloud: OLD } });
    assert.equal(activePlace(ctx), 'local');
    assert.deepEqual(loadConfig(ctx), LOCAL);
    assert.deepEqual(loadConfig(ctx, 'cloud'), OLD);
    assert.deepEqual(getPlace(ctx, 'cloud'), OLD);
  } finally { ctx.cleanup(); }
});

test('setActivePlace switches the place commands use, and is remembered', () => {
  const ctx = tempCtx();
  try {
    savePlace(ctx, 'local', LOCAL);
    savePlace(ctx, 'cloud', OLD);
    setActivePlace(ctx, 'cloud');
    assert.equal(raw(ctx).active, 'cloud');
    assert.deepEqual(loadConfig(ctx), OLD);
    setActivePlace(ctx, 'local');
    assert.deepEqual(loadConfig(ctx), LOCAL);
  } finally { ctx.cleanup(); }
});

test('local cannot be the active place before it exists', () => {
  const ctx = tempCtx();
  try {
    assert.throws(() => setActivePlace(ctx, 'local'), /scrutifai start/);
    writeRaw(ctx, { active: 'local', places: { cloud: OLD } }); // a hand-edited file
    assert.equal(activePlace(ctx), 'cloud');
  } finally { ctx.cleanup(); }
});

test('saveConfig and loadConfig without a place use the active one (as before the places)', () => {
  const ctx = tempCtx();
  try {
    saveConfig(ctx, OLD); // no local: cloud
    assert.deepEqual(raw(ctx), { ...OLD, places: { cloud: OLD } });
    savePlace(ctx, 'local', LOCAL);
    saveConfig(ctx, { ...loadConfig(ctx), token: 'scr_new_local' });
    assert.equal(getPlace(ctx, 'local')!.token, 'scr_new_local');
    assert.equal(getPlace(ctx, 'cloud')!.token, OLD.token);
  } finally { ctx.cleanup(); }
});

test('withPlace (SCRUTIFAI_PLACE) picks the place for one command without changing the file', () => {
  const ctx = tempCtx();
  try {
    savePlace(ctx, 'local', LOCAL);
    savePlace(ctx, 'cloud', OLD);
    const before = readFileSync(configPath(ctx), 'utf8');
    const cloud = withPlace(ctx, 'cloud');
    assert.equal(activePlace(cloud), 'cloud');
    assert.deepEqual(loadConfig(cloud), OLD);
    assert.deepEqual(loadConfig(ctx), LOCAL);
    assert.equal(readFileSync(configPath(ctx), 'utf8'), before);
    assert.throws(() => withPlace(ctx, 'moon'), /local or cloud/);
    assert.throws(() => activePlace({ ...ctx, env: { SCRUTIFAI_PLACE: 'moon' } }), /local or cloud/);
  } finally { ctx.cleanup(); }
});

test('asking for local before it exists fails with what to run', () => {
  const ctx = tempCtx();
  try {
    assert.throws(() => loadConfig(withPlace(ctx, 'local')), /scrutifai start/);
  } finally { ctx.cleanup(); }
});

test('SCRUTIFAI_API and SCRUTIFAI_WEB override the active place only', () => {
  const ctx = tempCtx({ env: { SCRUTIFAI_API: 'http://localhost:8110/', SCRUTIFAI_WEB: 'http://localhost:5183' } });
  try {
    savePlace(ctx, 'local', LOCAL);
    savePlace(ctx, 'cloud', OLD);
    assert.deepEqual(loadConfig(ctx), { api: 'http://localhost:8110', web: 'http://localhost:5183', token: LOCAL.token });
    assert.deepEqual(loadConfig(ctx, 'cloud'), OLD);
    assert.deepEqual(loadPlaces(ctx).local, LOCAL, 'loadPlaces is the file, without the overrides');
  } finally { ctx.cleanup(); }
});

test('a place with a missing address falls back to the hosted address for cloud and is refused for local', () => {
  const ctx = tempCtx();
  try {
    writeRaw(ctx, { places: { cloud: { token: 'scr_t' } } });
    assert.deepEqual(loadConfig(ctx), { api: DEFAULT_API, web: DEFAULT_WEB, token: 'scr_t' });
    assert.throws(() => savePlace(ctx, 'local', { api: '', web: '' }), /address/);
  } finally { ctx.cleanup(); }
});

test('saveLocalPlace and loadLocalPlace are the local place (what `scrutifai up` calls)', () => {
  const ctx = tempCtx();
  try {
    writeRaw(ctx, OLD);
    assert.equal(loadLocalPlace(ctx), undefined);
    saveLocalPlace(ctx, { api: 'http://127.0.0.1:8000', web: 'http://127.0.0.1:8000' });
    assert.deepEqual(loadLocalPlace(ctx), { api: 'http://127.0.0.1:8000', web: 'http://127.0.0.1:8000' });
    assert.deepEqual(raw(ctx), { ...OLD, places: { local: { api: 'http://127.0.0.1:8000', web: 'http://127.0.0.1:8000' }, cloud: OLD } });
  } finally { ctx.cleanup(); }
});

test('H3: only config.ts names the hosted address; every other source file reads it from the place', async () => {
  const { readdirSync, statSync } = await import('node:fs');
  const { join } = await import('node:path');
  const { fileURLToPath } = await import('node:url');
  const src = fileURLToPath(new URL('../src', import.meta.url));
  const files = (dir: string): string[] => readdirSync(dir).flatMap((n) => {
    const p = join(dir, n);
    return statSync(p).isDirectory() ? files(p) : n.endsWith('.ts') ? [p] : [];
  });
  const naming = files(src).filter((p) => readFileSync(p, 'utf8').includes('app.scrutifai.com')).map((p) => p.slice(src.length + 1));
  assert.deepEqual(naming, ['config.ts']);
});

// Fix round 1, M1: a file with the old keys and places.local (a build of `up` from before the merge wrote that).
test('old top-level keys next to places.local are still the cloud sign-in, and the next save keeps it', () => {
  const ctx = tempCtx();
  try {
    writeRaw(ctx, { ...OLD, places: { local: LOCAL } });
    assert.deepEqual(getPlace(ctx, 'cloud'), OLD);
    assert.deepEqual(loadConfig(ctx, 'cloud'), OLD);
    assert.equal(activePlace(ctx), 'local');
    setActivePlace(ctx, 'cloud');
    assert.deepEqual(raw(ctx), { ...OLD, active: 'cloud', places: { local: LOCAL, cloud: OLD } });
    // places.cloud wins over old keys once it is there
    writeRaw(ctx, { ...OLD, places: { local: LOCAL, cloud: { api: 'https://new.example', web: 'https://new.example' } } });
    assert.deepEqual(getPlace(ctx, 'cloud'), { api: 'https://new.example', web: 'https://new.example' });
  } finally { ctx.cleanup(); }
});

// Fix round 1, M8: `use cloud` while cloud is the only place must not make cloud stick once this PC is set up.
test('use cloud before ScrutifAI runs on this PC is not remembered: after up, this PC is the place in use', () => {
  const ctx = tempCtx();
  try {
    savePlace(ctx, 'cloud', OLD);
    setActivePlace(ctx, 'cloud');
    assert.equal(raw(ctx).active, undefined);
    saveLocalPlace(ctx, LOCAL);
    assert.equal(activePlace(ctx), 'local');
    // a file that already holds the stale choice from an earlier version is not healed by guessing: only `use` writes it
    setActivePlace(ctx, 'cloud');
    assert.equal(activePlace(ctx), 'cloud');
  } finally { ctx.cleanup(); }
});

// Fix round 8, O-6. An older CLI on the same PC reads only the top keys `api`, `web` and `token` (the owner's PC runs
// the prototype's CLI from this file, for a live team). Those keys are the cloud place, and they stay in the file.
test('an old one-place file keeps its top keys when a place is saved, so an older CLI on the same PC still finds its sign-in', () => {
  const ctx = tempCtx();
  try {
    writeRaw(ctx, OLD);
    savePlace(ctx, 'local', LOCAL); // what `scrutifai up` does
    assert.deepEqual(raw(ctx), { ...OLD, places: { local: LOCAL, cloud: OLD } });
    assert.deepEqual(loadConfig(ctx), LOCAL);
    setActivePlace(ctx, 'cloud');
    assert.deepEqual(raw(ctx), { ...OLD, active: 'cloud', places: { local: LOCAL, cloud: OLD } });

    // a later sign-in to the servers updates both
    const NEW = { api: 'https://new.example', web: 'https://new-web.example', token: 'scr_new_token' };
    savePlace(ctx, 'cloud', NEW);
    assert.deepEqual(raw(ctx), { ...NEW, active: 'cloud', places: { local: LOCAL, cloud: NEW } });
    assert.deepEqual(getPlace(ctx, 'cloud'), NEW);

    // signing out of the servers takes the token out of both, and leaves this PC's place alone
    assert.equal(logout(ctx), true);
    const out = { api: NEW.api, web: NEW.web };
    assert.deepEqual(raw(ctx), { ...out, active: 'cloud', places: { local: LOCAL, cloud: out } });
    assert.equal(logout(ctx, 'local'), true);
    assert.deepEqual(raw(ctx), { ...out, active: 'cloud', places: { local: { api: LOCAL.api, web: LOCAL.web }, cloud: out } });
  } finally { ctx.cleanup(); }
});

test('the top keys are the cloud place only: a PC that only ever ran up has none, and this PC\'s token is never there', () => {
  const ctx = tempCtx();
  try {
    savePlace(ctx, 'local', LOCAL);
    assert.deepEqual(raw(ctx), { places: { local: LOCAL } });
    // top keys that no longer match places.cloud (a file two builds wrote) are written again from places.cloud
    writeRaw(ctx, { api: 'https://stale.example', web: 'https://stale.example', token: 'scr_stale', places: { local: LOCAL, cloud: OLD } });
    savePlace(ctx, 'local', LOCAL);
    assert.deepEqual(raw(ctx), { ...OLD, places: { local: LOCAL, cloud: OLD } });
  } finally { ctx.cleanup(); }
});
