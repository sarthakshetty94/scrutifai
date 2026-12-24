import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import { loadConfig, saveConfig, configPath, mcpUrl, DEFAULT_API, DEFAULT_WEB } from '../src/config.ts';
import { tempCtx } from './helpers.ts';

test('defaults when there is no config file', () => {
  const ctx = tempCtx();
  try {
    const c = loadConfig(ctx);
    assert.equal(c.api, DEFAULT_API);
    assert.equal(c.web, DEFAULT_WEB);
    assert.equal(c.token, undefined);
  } finally { ctx.cleanup(); }
});

test('the defaults are the production app over https, never localhost', () => {
  assert.equal(DEFAULT_API, 'https://app.scrutifai.com');
  assert.equal(DEFAULT_WEB, 'https://app.scrutifai.com');
  assert.equal(mcpUrl(DEFAULT_WEB), 'https://app.scrutifai.com/mcp');
});

test('save then load keeps api, web and token in ~/.scrutifai/config.json', () => {
  const ctx = tempCtx();
  try {
    saveConfig(ctx, { api: 'http://a:1', web: 'http://w:2', token: 'scr_abc' });
    const p = configPath(ctx);
    assert.equal(p, join(ctx.home, '.scrutifai', 'config.json'));
    // with no local place, the one place is cloud (places.test.ts has the two-place cases)
    assert.deepEqual(JSON.parse(readFileSync(p, 'utf8')), { api: 'http://a:1', web: 'http://w:2', token: 'scr_abc', places: { cloud: { api: 'http://a:1', web: 'http://w:2', token: 'scr_abc' } } });
    assert.deepEqual(loadConfig(ctx), { api: 'http://a:1', web: 'http://w:2', token: 'scr_abc' });
  } finally { ctx.cleanup(); }
});

test('env SCRUTIFAI_API / SCRUTIFAI_WEB override the file', () => {
  const ctx = tempCtx({ env: { SCRUTIFAI_API: 'http://localhost:8110/', SCRUTIFAI_WEB: 'http://localhost:5183' } });
  try {
    saveConfig(ctx, { api: 'http://a:1', web: 'http://w:2', token: 'scr_abc' });
    const c = loadConfig(ctx);
    assert.equal(c.api, 'http://localhost:8110');
    assert.equal(c.web, 'http://localhost:5183');
    assert.equal(c.token, 'scr_abc');
  } finally { ctx.cleanup(); }
});

test('saving with token undefined removes it (logout)', () => {
  const ctx = tempCtx();
  try {
    saveConfig(ctx, { api: 'http://a:1', web: 'http://w:2', token: 'scr_abc' });
    saveConfig(ctx, { ...loadConfig(ctx), token: undefined });
    assert.equal(loadConfig(ctx).token, undefined);
    assert.ok(existsSync(configPath(ctx)));
  } finally { ctx.cleanup(); }
});

test('mcpUrl joins the web address and /mcp', () => {
  assert.equal(mcpUrl('http://localhost:5183/'), 'http://localhost:5183/mcp');
  assert.equal(mcpUrl('https://x.y'), 'https://x.y/mcp');
});
