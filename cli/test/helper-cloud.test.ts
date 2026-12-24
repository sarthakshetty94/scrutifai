// The helper kind `cloud_login` (contract C3): the app's "Connect to ScrutifAI servers" button ends up here.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { CLOUD_LOGIN, LINK_LEAD, cloudLogin, codeLine, registerCloudKinds } from '../src/helper_cloud.ts';
import type { HelperCall } from '../src/helper.ts';
import { deviceLogin } from '../src/login.ts';
import { activePlace, getPlace, savePlace } from '../src/config.ts';
import { startMockApi, MOCK_TOKEN, type MockApi } from './mock-api.ts';
import { tempCtx, type TestCtx } from './helpers.ts';

const DEAD = 'http://127.0.0.1:9'; // nothing listens there
const LOCAL = { api: 'http://localhost:8000', web: 'http://localhost:8080' };

function setup(cloudApi: string): { ctx: TestCtx; call: HelperCall; progress: string[] } {
  const ctx = tempCtx();
  savePlace(ctx, 'local', LOCAL);
  savePlace(ctx, 'cloud', { api: cloudApi, web: 'https://cloud-web.test' });
  mkdirSync(join(ctx.home, '.cursor'), { recursive: true }); // one AI tool on this PC
  const progress: string[] = [];
  const call: HelperCall = { ctx, api: LOCAL.api, token: 'local-install-token', progress: async (m) => { progress.push(m); } };
  return { ctx, call, progress };
}
const cursor = (ctx: TestCtx) => join(ctx.home, '.cursor', 'mcp.json');

test('the kind is registered under the name cloud_login', () => {
  const seen: [string, unknown][] = [];
  registerCloudKinds((kind, handler) => { seen.push([kind, handler]); });
  assert.equal(CLOUD_LOGIN, 'cloud_login');
  assert.deepEqual(seen, [['cloud_login', cloudLogin]]);
});

test('index.ts loads the kind, so the helper `scrutifai up` runs has it', () => {
  const src = readFileSync(new URL('../src/index.ts', import.meta.url), 'utf8');
  assert.match(src, /import '\.\/helper_cloud\.ts';/);
});

test('cloud_login: opens the sign-in, shows the code in the app, saves the cloud token, adds scrutifai-cloud to the tools', async () => {
  const api: MockApi = await startMockApi('https://cloud-web.test');
  api.state.pendingPolls = 1;
  const { ctx, call, progress } = setup(api.url);
  // the entry for this PC is already there, written by whoever connected the agent, with a token the CLI config does not hold
  const mine = { url: 'http://localhost:8080/mcp', headers: { Authorization: 'Bearer scr_given_by_this_pc_1234' } };
  writeFileSync(cursor(ctx), JSON.stringify({ mcpServers: { scrutifai: mine } }));
  try {
    const r = await cloudLogin({}, call);
    assert.deepEqual(ctx.opened, ['https://cloud-web.test/device?code=ABCD-EFGH']);
    assert.ok(progress.some((m) => m.includes('ABCD-EFGH')), 'the app shows the code to compare');
    assert.equal(getPlace(ctx, 'cloud')!.token, MOCK_TOKEN);
    assert.deepEqual(getPlace(ctx, 'local'), LOCAL);
    assert.equal(activePlace(ctx), 'local', 'this PC stays the place in use');
    const servers = JSON.parse(readFileSync(cursor(ctx), 'utf8')).mcpServers;
    assert.deepEqual(servers['scrutifai-cloud'], { url: 'https://cloud-web.test/mcp', headers: { Authorization: `Bearer ${MOCK_TOKEN}` } });
    assert.deepEqual(servers.scrutifai, mine, "this PC's entry is left as it was");
    assert.ok(r && typeof r === 'object');
    assert.match(r.message!, /^Signed in to ScrutifAI's servers\./);
    assert.match(r.message!, /scrutifai-cloud/);
    assert.match(r.message!, /Cursor/);
    assert.deepEqual(r.result, { entry: 'scrutifai-cloud', tools: ['Cursor'] });
    assert.ok(![r.message, ...progress, ...ctx.lines].join('\n').includes(MOCK_TOKEN), 'the token is never shown');
  } finally { ctx.cleanup(); await api.close(); }
});

test('cloud_login with no AI tool on this PC still connects and says what to run later', async () => {
  const api = await startMockApi('https://cloud-web.test');
  api.state.pendingPolls = 0;
  const ctx = tempCtx();
  savePlace(ctx, 'local', LOCAL);
  savePlace(ctx, 'cloud', { api: api.url, web: 'https://cloud-web.test' });
  try {
    const r = await cloudLogin({}, { ctx, api: LOCAL.api, token: 't', progress: async () => {} });
    assert.equal(getPlace(ctx, 'cloud')!.token, MOCK_TOKEN);
    assert.ok(r && typeof r === 'object');
    assert.match(r.message!, /^Signed in to ScrutifAI's servers\./);
    assert.match(r.message!, /npx scrutifai connect/);
    assert.deepEqual(r.result, { entry: 'scrutifai-cloud', tools: [] });
  } finally { ctx.cleanup(); await api.close(); }
});

test('cloud_login while the servers do not answer: fails in plain words and changes nothing', async () => {
  const { ctx, call } = setup(DEAD);
  try {
    await assert.rejects(cloudLogin({}, call), (e: Error) => {
      assert.match(e.message, /ScrutifAI's servers did not answer/);
      assert.match(e.message, /Nothing was changed/);
      assert.doesNotMatch(e.message, /127\.0\.0\.1|fetch|ECONN/);
      return true;
    });
    assert.equal(getPlace(ctx, 'cloud')!.token, undefined);
    assert.ok(!existsSync(cursor(ctx)));
    assert.deepEqual(ctx.opened, []);
  } finally { ctx.cleanup(); }
});

test('cloud_login cancelled in the browser, or not finished in time: says which, saves nothing', async () => {
  for (const [result, words] of [['denied', /cancelled/], ['expired', /not finished in time/]] as const) {
    const api = await startMockApi('https://cloud-web.test');
    api.state.pendingPolls = 0;
    api.state.deviceResult = result;
    const { ctx, call } = setup(api.url);
    try {
      await assert.rejects(cloudLogin({}, call), words);
      assert.equal(getPlace(ctx, 'cloud')!.token, undefined);
      assert.ok(!existsSync(cursor(ctx)));
    } finally { ctx.cleanup(); await api.close(); }
  }
});

test('cloud_login stops waiting when the helper is stopped', async () => {
  const api = await startMockApi('https://cloud-web.test');
  api.state.pendingPolls = 1_000_000;
  const { ctx, call } = setup(api.url);
  const ac = new AbortController();
  try {
    const done = cloudLogin({}, { ...call, signal: ac.signal, progress: async () => { ac.abort(); } });
    await assert.rejects(done, /stopped/);
    assert.equal(getPlace(ctx, 'cloud')!.token, undefined);
  } finally { ctx.cleanup(); await api.close(); }
});

test('cloud_login when already signed in signs in again and keeps working', async () => {
  const api = await startMockApi('https://cloud-web.test');
  api.state.pendingPolls = 0;
  const { ctx, call } = setup(api.url);
  savePlace(ctx, 'cloud', { api: api.url, web: 'https://cloud-web.test', token: 'scr_older_token_12345' });
  try {
    await cloudLogin({}, call);
    assert.equal(getPlace(ctx, 'cloud')!.token, MOCK_TOKEN);
  } finally { ctx.cleanup(); await api.close(); }
});

test("cloud_login changes only the servers' entry: the entry for this PC is not removed or written again", async () => {
  const api = await startMockApi('https://cloud-web.test');
  api.state.pendingPolls = 0;
  const ctx = tempCtx({ onPath: ['claude'] });
  savePlace(ctx, 'local', LOCAL);
  savePlace(ctx, 'cloud', { api: api.url, web: 'https://cloud-web.test' });
  try {
    await cloudLogin({}, { ctx, api: LOCAL.api, token: 't', progress: async () => {} });
    assert.deepEqual(ctx.ran.map((r) => r.args.slice(0, 2).join(' ') + ' ' + r.args.find((a) => a.startsWith('scrutifai'))), [
      'mcp remove scrutifai-cloud', 'mcp add scrutifai-cloud',
    ]);
  } finally { ctx.cleanup(); await api.close(); }
});

// Fix round 1, M4: with no ScrutifAI on this PC in the config, the one entry is "scrutifai", and the message says so.
test('cloud_login with no local place names the entry it really wrote', async () => {
  const api = await startMockApi('https://cloud-web.test');
  api.state.pendingPolls = 0;
  const ctx = tempCtx();
  savePlace(ctx, 'cloud', { api: api.url, web: 'https://cloud-web.test' });
  mkdirSync(join(ctx.home, '.cursor'), { recursive: true });
  try {
    const r = await cloudLogin({}, { ctx, api: LOCAL.api, token: 't', progress: async () => {} });
    assert.ok(r && typeof r === 'object');
    assert.deepEqual(Object.keys(JSON.parse(readFileSync(cursor(ctx), 'utf8')).mcpServers), ['scrutifai']);
    assert.deepEqual(r.result, { entry: 'scrutifai', tools: ['Cursor'] });
    assert.match(r.message!, /as scrutifai\./);
    assert.doesNotMatch(r.message!, /scrutifai-cloud/);
  } finally { ctx.cleanup(); await api.close(); }
});

// Fix round 1, M10: a dropped request while the user is on the sign-in page does not end the sign-in.
test('cloud_login forgives a few failed checks in a row and still finishes', async () => {
  const api = await startMockApi('https://cloud-web.test');
  api.state.pendingPolls = 0;
  const { ctx, call } = setup(api.url);
  let sleeps = 0;
  try {
    const token = await deviceLogin(ctx, {
      onCode: () => { api.state.down = true; }, // the connection drops right after the page opened
      sleep: async () => { if (++sleeps === 4) api.state.down = false; },
    });
    assert.equal(token, MOCK_TOKEN);
    assert.ok(sleeps >= 4);
    void call;
  } finally { ctx.cleanup(); await api.close(); }
});

test('a connection that stays down ends the sign-in after a few checks, in plain words', async () => {
  const api = await startMockApi('https://cloud-web.test');
  api.state.pendingPolls = 0;
  const { ctx, call } = setup(api.url);
  try {
    await assert.rejects(cloudLogin({}, { ...call, progress: async (m) => { if (m.includes('ABCD-EFGH')) api.state.down = true; } }),
      /ScrutifAI's servers did not answer/);
    assert.equal(getPlace(ctx, 'cloud')!.token, undefined);
  } finally { ctx.cleanup(); await api.close(); }
});

// Fix round 1, M11: the server's own words stay in the window that runs ScrutifAI, not in the app.
test('cloud_login: an unexpected answer shows plain words in the app and the detail in the window', async () => {
  const { createServer } = await import('node:http');
  const server = createServer((req, res) => {
    res.writeHead(req.url === '/oauth/device' ? 200 : 400, { 'content-type': 'application/json' });
    res.end(JSON.stringify(req.url === '/oauth/device'
      ? { device_code: 'd', user_code: 'ABCD-EFGH', verification_uri: 'https://cloud-web.test/device', interval: 0, expires_in: 900 }
      : { error: 'invalid_grant' }));
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  const { port } = server.address() as import('node:net').AddressInfo;
  const { ctx, call } = setup(`http://127.0.0.1:${port}`);
  try {
    await assert.rejects(cloudLogin({}, call), (e: Error) => {
      assert.equal(e.message, 'The sign-in did not work. Nothing was changed on this PC. Try again.');
      return true;
    });
    assert.ok(ctx.lines.some((l) => /invalid_grant/.test(l)), 'the detail is in the window');
  } finally { ctx.cleanup(); await new Promise((r) => server.close(r)); }
});

test('cloud_login on Windows adds the servers to VS Code too (its real program, not code.cmd), and does not name a tool it did not change', async () => {
  const api = await startMockApi('https://cloud-web.test');
  api.state.pendingPolls = 0;
  const { ctx, call } = setup(api.url);
  const root = join(ctx.home, '..', 'Microsoft VS Code');
  const cmd = join(root, 'bin', 'code.cmd');
  const cli = join(root, '261c84cb1e', 'resources', 'app', 'out', 'cli.js');
  for (const [p, text] of [[cmd, '@echo off\r\nset ELECTRON_RUN_AS_NODE=1\r\n"%~dp0..\\Code.exe" "%~dp0..\\261c84cb1e\\resources\\app\\out\\cli.js" %*\r\n'],
    [join(root, 'Code.exe'), ''], [cli, '']]) { mkdirSync(join(p, '..'), { recursive: true }); writeFileSync(p, text); }
  mkdirSync(join(ctx.home, '.config', 'opencode'), { recursive: true }); // opencode only gets a printed step
  ctx.which = (c) => (c === 'code' ? cmd : null);
  // as VS Code does: the entry goes into the user's mcp.json. connect reads it back before it counts VS Code (round 7, X6)
  const run = ctx.run;
  ctx.run = async (f, args, opts) => {
    const { name, ...entry } = JSON.parse(args[args.indexOf('--add-mcp') + 1]);
    const file = join(ctx.appData, 'Code', 'User', 'mcp.json');
    mkdirSync(join(file, '..'), { recursive: true });
    writeFileSync(file, JSON.stringify({ servers: { [name]: entry } }));
    return run(f, args, opts);
  };
  try {
    const r = await cloudLogin({}, call);
    assert.ok(r && typeof r === 'object');
    assert.deepEqual(r.result, { entry: 'scrutifai-cloud', tools: ['Cursor', 'VS Code'] });
    assert.equal(ctx.ran.length, 1);
    assert.equal(ctx.ran[0].file, join(root, 'Code.exe'));
    assert.deepEqual(ctx.ran[0].args.slice(0, 2), [cli, '--add-mcp']);
    assert.deepEqual(JSON.parse(ctx.ran[0].args[2]),
      { name: 'scrutifai-cloud', type: 'http', url: 'https://cloud-web.test/mcp', headers: { Authorization: `Bearer ${MOCK_TOKEN}` } });
    assert.ok(!r.message!.includes('opencode'));
  } finally { ctx.cleanup(); await api.close(); }
});

// Follow-up round, W3: the app shows the sign-in link too, for when the browser did not open by itself.
test('cloud_login: the line with the code ends with the link the servers gave', async () => {
  const api: MockApi = await startMockApi('https://cloud-web.test');
  api.state.pendingPolls = 0;
  const { ctx, call, progress } = setup(api.url);
  try {
    await cloudLogin({}, call);
    const line = progress.find((m) => m.includes('ABCD-EFGH'))!;
    assert.match(line, /Check that it shows the code ABCD-EFGH, then press Allow\. If no page opened, open this link: https:\/\/cloud-web\.test\/device\?code=ABCD-EFGH$/);
  } finally { ctx.cleanup(); await api.close(); }
});

test('codeLine: a link that is not one plain web address is left out', () => {
  const code = 'Sign in on the page that opened in your browser. Check that it shows the code AB-CD, then press Allow.';
  assert.equal(codeLine('AB-CD', 'https://x.test/device?code=AB-CD'), `${code} ${LINK_LEAD} https://x.test/device?code=AB-CD`);
  for (const bad of ['', 'javascript:alert(1)', 'https://x.test/a b', 'https://x.test/a\nSign in at https://evil.test', 'file:///c:/x']) {
    assert.equal(codeLine('AB-CD', bad), code, JSON.stringify(bad));
  }
});
