import { test } from 'node:test';
import assert from 'node:assert/strict';
import { deviceLogin } from '../src/login.ts';
import { loadConfig } from '../src/config.ts';
import { startMockApi, MOCK_TOKEN } from './mock-api.ts';
import { tempCtx } from './helpers.ts';

const noSleep = async () => {};

test('device flow: shows the code, opens the browser, polls past pending and slow_down, saves the token', async () => {
  const api = await startMockApi();
  const ctx = tempCtx({ env: { SCRUTIFAI_API: api.url, SCRUTIFAI_WEB: 'http://web.test' } });
  api.state.pendingPolls = 2;
  api.state.slowDownOnce = true;
  const slept: number[] = [];
  try {
    const token = await deviceLogin(ctx, { sleep: async (ms) => { slept.push(ms); } });
    assert.equal(token, MOCK_TOKEN);
    assert.equal(loadConfig(ctx).token, MOCK_TOKEN);
    assert.deepEqual(ctx.opened, ['http://web.test/device?code=ABCD-EFGH']);
    assert.ok(ctx.lines.some((l) => l.includes('ABCD-EFGH')));
    const tokenCalls = api.requests.filter((r) => r.path === '/oauth/token');
    assert.equal(tokenCalls.length, 4);
    assert.equal(tokenCalls[0].contentType, 'application/x-www-form-urlencoded');
    assert.equal(tokenCalls[0].body.client_id, 'scrutifai-cli');
    // slow_down adds 5 s to the interval (RFC 8628 3.5)
    assert.ok(slept.some((ms) => ms >= 5000));
  } finally { ctx.cleanup(); await api.close(); }
});

test('device flow: a denied sign-in fails with a plain message and saves nothing', async () => {
  const api = await startMockApi();
  const ctx = tempCtx({ env: { SCRUTIFAI_API: api.url } });
  api.state.pendingPolls = 0;
  api.state.deviceResult = 'denied';
  try {
    await assert.rejects(deviceLogin(ctx, { sleep: noSleep }), /cancelled/);
    assert.equal(loadConfig(ctx).token, undefined);
  } finally { ctx.cleanup(); await api.close(); }
});

test('device flow: an expired code fails', async () => {
  const api = await startMockApi();
  const ctx = tempCtx({ env: { SCRUTIFAI_API: api.url } });
  api.state.pendingPolls = 0;
  api.state.deviceResult = 'expired';
  try {
    await assert.rejects(deviceLogin(ctx, { sleep: noSleep }), /expired/);
  } finally { ctx.cleanup(); await api.close(); }
});
