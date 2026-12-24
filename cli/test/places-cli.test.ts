// The commands that work with the two places: use, login, logout, status, and --place.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { main } from '../src/index.ts';
import { activePlace, getPlace, savePlace, teamPlace } from '../src/config.ts';
import { startMockApi, MOCK_TOKEN, type MockApi } from './mock-api.ts';
import { tempCtx, type TestCtx } from './helpers.ts';

const DEAD = 'http://127.0.0.1:9'; // nothing listens there
const LOCAL = { api: 'http://localhost:8000', web: 'http://localhost:8080', token: 'scr_local_token_123456' };

async function both(): Promise<{ ctx: TestCtx; local: MockApi; cloud: MockApi; close: () => Promise<void> }> {
  const local = await startMockApi('http://local-web.test');
  const cloud = await startMockApi('http://cloud-web.test');
  const ctx = tempCtx({ env: { SCRUTIFAI_FAKE_HARNESS: '1' } });
  savePlace(ctx, 'local', { api: local.url, web: 'http://local-web.test', token: MOCK_TOKEN });
  savePlace(ctx, 'cloud', { api: cloud.url, web: 'http://cloud-web.test' });
  return { ctx, local, cloud, close: async () => { ctx.cleanup(); await local.close(); await cloud.close(); } };
}

test('--help lists use and --place', async () => {
  const ctx = tempCtx();
  try {
    assert.equal(await main(['--help'], ctx), 0);
    const out = ctx.lines.join('\n');
    assert.match(out, /\buse local\|cloud\b/);
    assert.match(out, /--place/);
  } finally { ctx.cleanup(); }
});

test('use cloud, then use local, switch the active place and say so in plain words', async () => {
  const ctx = tempCtx();
  try {
    savePlace(ctx, 'local', LOCAL);
    assert.equal(await main(['use', 'cloud'], ctx), 0);
    assert.equal(activePlace(ctx), 'cloud');
    assert.ok(ctx.lines.some((l) => /ScrutifAI's servers/.test(l)));
    assert.ok(ctx.lines.some((l) => /scrutifai login/.test(l)), 'cloud has no sign-in yet: says how to sign in');
    assert.equal(await main(['use', 'local'], ctx), 0);
    assert.equal(activePlace(ctx), 'local');
    assert.ok(ctx.lines.some((l) => /this PC/.test(l)));
  } finally { ctx.cleanup(); }
});

test('use local before ScrutifAI runs on this PC, use with a wrong name and use with no name fail plainly', async () => {
  const ctx = tempCtx();
  try {
    assert.equal(await main(['use', 'local'], ctx), 1);
    assert.ok(ctx.lines.some((l) => /scrutifai start/.test(l)));
    assert.equal(await main(['use', 'moon'], ctx), 1);
    assert.equal(await main(['use'], ctx), 1);
    assert.equal(ctx.lines.filter((l) => /local or cloud/.test(l)).length, 2);
    assert.equal(activePlace(ctx), 'cloud');
  } finally { ctx.cleanup(); }
});

test('login signs in to cloud while local stays the active place and keeps its own token', async () => {
  const { ctx, local, cloud, close } = await both();
  cloud.state.pendingPolls = 0;
  try {
    assert.equal(await main(['login'], ctx), 0);
    assert.equal(getPlace(ctx, 'cloud')!.token, MOCK_TOKEN);
    assert.equal(getPlace(ctx, 'cloud')!.api, cloud.url);
    assert.deepEqual(getPlace(ctx, 'local'), { api: local.url, web: 'http://local-web.test', token: MOCK_TOKEN });
    assert.equal(activePlace(ctx), 'local');
    assert.equal(local.requests.length, 0, 'the sign-in never talks to this PC');
    assert.deepEqual(ctx.opened, ['http://cloud-web.test/device?code=ABCD-EFGH']);
    assert.ok(ctx.lines.some((l) => /scrutifai-cloud/.test(l)), 'says how the agent reaches the servers');
  } finally { await close(); }
});

test('logout forgets the cloud sign-in only', async () => {
  const ctx = tempCtx();
  try {
    savePlace(ctx, 'local', LOCAL);
    savePlace(ctx, 'cloud', { api: DEAD, web: DEAD, token: 'scr_cloud_token_123456' });
    assert.equal(await main(['logout'], ctx), 0);
    assert.equal(getPlace(ctx, 'cloud')!.token, undefined);
    assert.equal(getPlace(ctx, 'local')!.token, LOCAL.token);
    assert.equal(await main(['logout'], ctx), 0);
    assert.ok(ctx.lines.some((l) => /not signed in/.test(l)));
  } finally { ctx.cleanup(); }
});

test('status shows both places, which one is in use, and the live teams of each, never a token', async () => {
  const { ctx, local, cloud, close } = await both();
  savePlace(ctx, 'cloud', { api: cloud.url, web: 'http://cloud-web.test', token: MOCK_TOKEN });
  const post = (api: MockApi, name: string) => fetch(`${api.url}/teams`, { method: 'POST',
    headers: { authorization: `Bearer ${MOCK_TOKEN}`, 'content-type': 'application/json' }, body: JSON.stringify({ name, workers: 0 }) });
  try {
    await post(local, 'Here');
    await post(cloud, 'There');
    assert.equal(await main(['status'], ctx), 0);
    const out = ctx.lines.join('\n');
    assert.match(out, new RegExp(`This PC \\(in use\\): +${local.url}`));
    assert.match(out, new RegExp(`ScrutifAI's servers: +${cloud.url}.*Signed in`));
    assert.doesNotMatch(out.split('\n').find((l) => l.startsWith("ScrutifAI's servers"))!, /in use/);
    assert.match(out, /^  A token for the team commands is saved\.$/m);
    assert.match(out, /Live teams on this PC:\n +Here +http:\/\/local-web\.test\/teams\//);
    assert.match(out, /Live teams on ScrutifAI's servers:\n +There +http:\/\/cloud-web\.test\/teams\//);
    assert.ok(!out.includes(MOCK_TOKEN));
    // W6: no part of a token either
    assert.ok(!out.includes(MOCK_TOKEN.slice(0, 8)) && !out.includes(MOCK_TOKEN.slice(-8)) && !out.includes('…'));
    assert.doesNotMatch(out, /\(token/);
    assert.equal(ctx.lines.filter((l) => /This PC/.test(l) && !/teams on this PC/i.test(l)).length, 1, 'this PC is named once');
  } finally { await close(); }
});

test('status with no local place and no sign-in says how to get each', async () => {
  const ctx = tempCtx();
  try {
    assert.equal(await main(['status'], ctx), 0);
    const out = ctx.lines.join('\n');
    assert.match(out, /This PC: +not set up.*scrutifai start/);
    assert.match(out, /ScrutifAI's servers \(in use\): +https:\/\/app\.scrutifai\.com.*Not signed in.*scrutifai login/);
  } finally { ctx.cleanup(); }
});

test('team --place cloud starts the team on the servers, not on the active place', async () => {
  const { ctx, local, cloud, close } = await both();
  savePlace(ctx, 'cloud', { api: cloud.url, web: 'http://cloud-web.test', token: MOCK_TOKEN });
  try {
    assert.equal(await main(['team', 'Count the files', '--place', 'cloud', '--no-agents'], ctx), 0);
    assert.equal(cloud.state.teams.size, 1);
    assert.equal(local.state.teams.size, 0);
    assert.ok(ctx.lines.some((l) => l.startsWith('Watch your team: http://cloud-web.test/teams/')));
    assert.equal(activePlace(ctx), 'local', 'the saved active place is not changed');
  } finally { await close(); }
});

test('team with no --place uses the active place (local)', async () => {
  const { ctx, local, cloud, close } = await both();
  try {
    assert.equal(await main(['team', 'Count the files', '--no-agents'], ctx), 0);
    assert.equal(local.state.teams.size, 1);
    assert.equal(cloud.state.teams.size, 0);
  } finally { await close(); }
});

test('--place with a wrong name fails before anything starts', async () => {
  const { ctx, local, cloud, close } = await both();
  try {
    assert.equal(await main(['team', 'Count the files', '--place', 'moon'], ctx), 1);
    assert.ok(ctx.lines.some((l) => /local or cloud/.test(l)));
    assert.equal(local.requests.length + cloud.requests.length, 0);
  } finally { await close(); }
});

test('team on local with no token there does not start a cloud sign-in', async () => {
  const { ctx, cloud, close } = await both();
  savePlace(ctx, 'local', { api: DEAD, web: DEAD });
  try {
    assert.equal(await main(['team', 'Count the files', '--no-agents'], ctx), 1);
    assert.ok(ctx.lines.some((l) => /scrutifai start/.test(l)));
    assert.equal(cloud.requests.length, 0);
  } finally { await close(); }
});

// Fix round 1, I1: a team remembers the place it was started on, so the lines the CLI prints work as they are.
const teamId = (api: MockApi) => [...api.state.teams.keys()][0];

test('stop <id> with no --place stops a team that was started with --place cloud', async () => {
  const { ctx, local, cloud, close } = await both();
  savePlace(ctx, 'cloud', { api: cloud.url, web: 'http://cloud-web.test', token: MOCK_TOKEN });
  try {
    assert.equal(await main(['team', 'Count the files', '--place', 'cloud', '--no-agents'], ctx), 0);
    const id = teamId(cloud);
    assert.ok(ctx.lines.includes(`Stop it: npx scrutifai stop ${id}`), 'the printed line has no place');
    assert.equal(teamPlace(ctx, id), 'cloud');
    local.requests.length = 0;
    assert.equal(await main(['stop', id], ctx), 0);
    assert.ok(cloud.state.teams.get(id)!.stopped_at, 'the team on the servers is stopped');
    assert.equal(local.requests.length, 0, 'this PC is not asked');
    assert.equal(activePlace(ctx), 'local');
  } finally { await close(); }
});

test('worker and team --attach with no --place go to the place the team was started on', async () => {
  const { ctx, local, cloud, close } = await both();
  savePlace(ctx, 'cloud', { api: cloud.url, web: 'http://cloud-web.test', token: MOCK_TOKEN });
  try {
    assert.equal(await main(['team', 'Count the files', '--place', 'cloud', '--no-agents'], ctx), 0);
    const id = teamId(cloud);
    local.requests.length = 0;
    cloud.requests.length = 0;
    assert.equal(await main(['team', '--attach', id, '--no-agents'], ctx), 0);
    assert.ok(cloud.requests.some((r) => r.method === 'GET' && r.path === `/teams/${id}`));
    // a worker that does not exist: the answer still has to come from the servers
    assert.equal(await main(['worker', '--team', id, '--label', 'W9'], ctx), 1);
    assert.ok(ctx.lines.some((l) => /no member W9/.test(l)));
    assert.equal(local.requests.length, 0);
  } finally { await close(); }
});

test('an explicit --place wins over the remembered one, and a team with no remembered place uses the active place', async () => {
  const { ctx, local, cloud, close } = await both();
  savePlace(ctx, 'cloud', { api: cloud.url, web: 'http://cloud-web.test', token: MOCK_TOKEN });
  try {
    assert.equal(await main(['team', 'Count the files', '--place', 'cloud', '--no-agents'], ctx), 0);
    const id = teamId(cloud);
    assert.equal(await main(['stop', id, '--place', 'local'], ctx), 1);
    assert.ok(local.requests.some((r) => r.path === `/teams/${id}/stop`));
    assert.equal(cloud.state.teams.get(id)!.stopped_at, null);
    local.requests.length = 0;
    assert.equal(await main(['stop', '00000000-0000-4000-8000-00000000ffff'], ctx), 1);
    assert.equal(local.requests.length, 1, 'an unknown team is looked for on the active place');
  } finally { await close(); }
});

test('a team started on the active place is remembered too, so use cloud later does not lose it', async () => {
  const { ctx, local, cloud, close } = await both();
  savePlace(ctx, 'cloud', { api: cloud.url, web: 'http://cloud-web.test', token: MOCK_TOKEN });
  try {
    assert.equal(await main(['team', 'Count the files', '--no-agents'], ctx), 0);
    const id = teamId(local);
    assert.equal(teamPlace(ctx, id), 'local');
    assert.equal(await main(['use', 'cloud'], ctx), 0);
    assert.equal(await main(['stop', id], ctx), 0);
    assert.ok(local.state.teams.get(id)!.stopped_at);
    assert.equal(cloud.requests.filter((r) => r.path.includes('/stop')).length, 0);
  } finally { await close(); }
});

test('no sign-in for this PC: stop says how to sign in to this PC, not to the servers', async () => {
  const { ctx, close } = await both();
  savePlace(ctx, 'local', { api: DEAD, web: DEAD });
  try {
    assert.equal(await main(['stop', '00000000-0000-4000-8000-000000000001'], ctx), 1);
    const out = ctx.lines.join('\n');
    assert.match(out, /not signed in to ScrutifAI on this PC: run npx scrutifai login --place local/);
  } finally { await close(); }
});

test('this PC refuses the token (401): the advice is to sign in to this PC again', async () => {
  const { ctx, local, close } = await both();
  savePlace(ctx, 'local', { api: local.url, web: 'http://local-web.test', token: 'scr_wrong_token_123456' });
  try {
    assert.equal(await main(['status'], ctx), 0);
    const line = ctx.lines.find((l) => /Could not list your teams on this PC/.test(l))!;
    assert.ok(line);
    assert.match(line, /scrutifai login --place local/);
    assert.equal(await main(['stop', '00000000-0000-4000-8000-000000000001'], ctx), 1);
    assert.match(ctx.lines.slice(-1)[0], /scrutifai login --place local/);
  } finally { await close(); }
});

test('the servers refuse the token (401): the advice is still scrutifai login', async () => {
  const { ctx, cloud, close } = await both();
  savePlace(ctx, 'cloud', { api: cloud.url, web: 'http://cloud-web.test', token: 'scr_wrong_token_123456' });
  try {
    assert.equal(await main(['stop', '00000000-0000-4000-8000-000000000001', '--place', 'cloud'], ctx), 1);
    assert.match(ctx.lines.slice(-1)[0], /scrutifai login/);
  } finally { await close(); }
});

// Fix round 1, M2 and M5: what login and logout say.
test('logout says the AI tools keep their own copy of the sign-in', async () => {
  const ctx = tempCtx();
  try {
    savePlace(ctx, 'local', LOCAL);
    savePlace(ctx, 'cloud', { api: DEAD, web: DEAD, token: 'scr_cloud_token_123456' });
    assert.equal(await main(['logout'], ctx), 0);
    const out = ctx.lines.join('\n');
    assert.match(out, /AI tools keep their own copy/);
    assert.match(out, /Revoke/);
  } finally { ctx.cleanup(); }
});

test('login with ScrutifAI on this PC advises connect --place cloud, which leaves the entry for this PC alone', async () => {
  const { ctx, cloud, close } = await both();
  cloud.state.pendingPolls = 0;
  try {
    assert.equal(await main(['login'], ctx), 0);
    assert.ok(ctx.lines.some((l) => /npx scrutifai connect --place cloud/.test(l)));
  } finally { await close(); }
});

// Integration with the main build: `scrutifai up` saves this PC's place with no token (the app's sign-in is a cookie).
// The commands that need one get it with the same browser sign-in the servers use, asked of this PC.
async function afterUp(): Promise<{ ctx: TestCtx; local: MockApi; cloud: MockApi; close: () => Promise<void> }> {
  const b = await both();
  savePlace(b.ctx, 'local', { api: b.local.url, web: 'http://local-web.test' });
  b.local.state.pendingPolls = 0;
  return b;
}

test('login --place local signs in to this PC: the token is saved there and the servers are never asked', async () => {
  const { ctx, local, cloud, close } = await afterUp();
  try {
    assert.equal(await main(['login', '--place', 'local'], ctx), 0);
    assert.equal(getPlace(ctx, 'local')!.token, MOCK_TOKEN);
    assert.equal(getPlace(ctx, 'cloud')!.token, undefined);
    assert.equal(cloud.requests.length, 0);
    assert.deepEqual(ctx.opened, ['http://local-web.test/device?code=ABCD-EFGH']);
    const out = ctx.lines.join('\n');
    assert.match(out, /ScrutifAI on this PC/);
    assert.doesNotMatch(out, /scrutifai-cloud/);
    assert.ok(local.requests.some((r) => r.path === '/oauth/device'));
  } finally { await close(); }
});

test('team on this PC with no token asks this PC for the sign-in by itself, then starts the team here', async () => {
  const { ctx, local, cloud, close } = await afterUp();
  try {
    assert.equal(await main(['team', 'Count the files', '--no-agents'], ctx), 0);
    assert.equal(getPlace(ctx, 'local')!.token, MOCK_TOKEN);
    assert.equal(local.state.teams.size, 1);
    assert.equal(cloud.requests.length, 0);
  } finally { await close(); }
});

test('login --place local before ScrutifAI is set up on this PC, or while it is stopped, says to run up', async () => {
  const never = tempCtx();
  savePlace(never, 'cloud', { api: DEAD, web: DEAD }); // a wrong turn to the servers fails at once, and reaches nothing real
  const { ctx, cloud, close } = await both();
  savePlace(ctx, 'local', { api: DEAD, web: DEAD });
  try {
    assert.equal(await main(['login', '--place', 'local'], never), 1);
    assert.match(never.lines.slice(-1)[0], /not set up on this PC yet\. Run: npx scrutifai start/);
    assert.equal(await main(['login', '--place', 'local'], ctx), 1);
    assert.match(ctx.lines.slice(-1)[0], /ScrutifAI on this PC did not answer\. Start it with: npx scrutifai start/);
    assert.equal(cloud.requests.length, 0);
  } finally { never.cleanup(); await close(); }
});

test('logout --place local forgets the sign-in of this PC only', async () => {
  const ctx = tempCtx();
  try {
    savePlace(ctx, 'local', LOCAL);
    savePlace(ctx, 'cloud', { api: DEAD, web: DEAD, token: 'scr_cloud_token_123456' });
    assert.equal(await main(['logout', '--place', 'local'], ctx), 0);
    assert.equal(getPlace(ctx, 'local')!.token, undefined);
    assert.equal(getPlace(ctx, 'local')!.api, LOCAL.api);
    assert.equal(getPlace(ctx, 'cloud')!.token, 'scr_cloud_token_123456');
    assert.match(ctx.lines.slice(-1)[0], /ScrutifAI on this PC/);
  } finally { ctx.cleanup(); }
});

test('status after up, with no sign-in to the servers: this PC comes first and the servers are an option, not a fault', async () => {
  const { ctx, local, close } = await afterUp();
  try {
    assert.equal(await main(['status'], ctx), 0);
    const pc = ctx.lines.findIndex((l) => l.startsWith('This PC (in use):'));
    const servers = ctx.lines.findIndex((l) => l.startsWith("ScrutifAI's servers:"));
    assert.ok(pc > 0 && servers > pc);
    assert.ok(ctx.lines[pc].includes(local.url));
    assert.match(ctx.lines[pc + 1], /^  No token for the team commands is saved yet\. To get one: npx scrutifai login --place local$/);
    assert.match(ctx.lines[servers], /not connected\. Optional, for more computers/);
    assert.doesNotMatch(ctx.lines.join('\n'), /Not signed in/);
  } finally { await close(); }
});

test('--help says login and logout take --place', async () => {
  const ctx = tempCtx();
  try {
    assert.equal(await main(['--help'], ctx), 0);
    assert.match(ctx.lines.join('\n'), /With login or logout: that place's sign-in/);
  } finally { ctx.cleanup(); }
});

test('an old one-place settings file is only read: nothing rewrites it until a command that saves is run on purpose', async () => {
  const { existsSync, mkdirSync, readFileSync, writeFileSync } = await import('node:fs');
  const { join } = await import('node:path');
  const config = await import('../src/config.ts');
  const api = await startMockApi();
  const ctx = tempCtx();
  const path = config.configPath(ctx);
  const old = JSON.stringify({ api: api.url, web: 'http://localhost:5183', token: MOCK_TOKEN });
  mkdirSync(join(ctx.home, '.scrutifai'), { recursive: true });
  writeFileSync(path, old);
  const same = (after: string) => assert.equal(readFileSync(path, 'utf8'), old, after);
  try {
    config.loadConfig(ctx); config.loadConfig(ctx, 'cloud'); config.loadPlaces(ctx); config.getPlace(ctx, 'cloud'); config.getPlace(ctx, 'local');
    config.activePlace(ctx); config.loadConfig(config.withPlace(ctx, 'cloud')); config.teamPlace(ctx, 'abc');
    same('reading the places');
    assert.equal(await main(['status'], ctx), 0);
    same('status');
    assert.equal(await main(['connect', '--dry-run'], ctx), 0);
    same('connect --dry-run');
    assert.equal(await main(['use', 'local'], ctx), 1); // refused: ScrutifAI is not on this PC
    same('a refused use');
    assert.equal(await main(['stop', '11111111-1111-1111-1111-111111111111'], ctx) >= 0, true);
    same('stop');
    assert.ok(!existsSync(`${path}.bak`));
    // a command that saves, run on purpose, writes the two-place shape and keeps the old sign-in as the servers',
    // with the old top keys still there for an older CLI on the same PC (round 8, O-6)
    assert.equal(await main(['logout'], ctx), 0);
    assert.deepEqual(JSON.parse(readFileSync(path, 'utf8')), { api: api.url, web: 'http://localhost:5183', places: { cloud: { api: api.url, web: 'http://localhost:5183' } } });
  } finally { ctx.cleanup(); await api.close(); }
});

// Follow-up round, W6: the servers in use are marked the same way, and their line says only that a sign-in is saved.
test('status with the servers in use: the mark is on their line, and no part of the token is shown', async () => {
  const { ctx, cloud, close } = await both();
  savePlace(ctx, 'cloud', { api: cloud.url, web: 'http://cloud-web.test', token: MOCK_TOKEN });
  try {
    assert.equal(await main(['use', 'cloud'], ctx), 0);
    ctx.lines.length = 0;
    assert.equal(await main(['status'], ctx), 0);
    const line = ctx.lines.find((l) => l.startsWith("ScrutifAI's servers"))!;
    assert.equal(line, `ScrutifAI's servers (in use): ${cloud.url}   Web: http://cloud-web.test   Signed in`);
    assert.ok(ctx.lines.some((l) => l.startsWith('This PC: ')), 'this PC has no mark');
    assert.doesNotMatch(ctx.lines.join('\n'), /\(token|…/);
  } finally { await close(); }
});
