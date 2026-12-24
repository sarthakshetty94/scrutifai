// A team started from the app (the helper starts it), and what ends it: `scrutifai stop` from a second window, the
// app's own Stop button, `scrutifai down`. The helper here is a real second program, as `scrutifai up` is on a PC,
// and `stop` is a real third one: a stop that ended its team's "launcher" would end that helper (fix round 7, X1).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn, type ChildProcess } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { savePlace } from '../src/config.ts';
import { isAlive, killTree } from '../src/launcher.ts';
import { askHelper, startMockApi, MOCK_LOCAL_TOKEN, MOCK_TOKEN, type MockApi } from './mock-api.ts';
import { tempCtx, type TestCtx } from './helpers.ts';

const CLI = join(dirname(fileURLToPath(import.meta.url)), '..', 'src', 'index.ts');
const sleep = (ms: number) => new Promise<void>((r) => { setTimeout(r, ms); });

async function waitFor<T>(fn: () => T | undefined | false, ms = 30_000): Promise<T> {
  const end = Date.now() + ms;
  for (;;) {
    const v = fn();
    if (v) return v;
    if (Date.now() > end) throw new Error('timed out waiting');
    await sleep(25);
  }
}

interface Cli { child: ChildProcess; text: () => string; code: Promise<number> }

/** Run the real command in its own program, with the temp PC as its home. */
function cli(ctx: TestCtx, args: string[]): Cli {
  const env: NodeJS.ProcessEnv = { ...process.env, ...ctx.env, USERPROFILE: ctx.home, HOME: ctx.home, APPDATA: ctx.appData };
  for (const k of ['SCRUTIFAI_API', 'SCRUTIFAI_WEB', 'SCRUTIFAI_PLACE']) if (!(k in ctx.env)) delete env[k];
  mkdirSync(ctx.cwd, { recursive: true });
  const child = spawn(process.execPath, [CLI, ...args], { cwd: ctx.cwd, env, stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true });
  let out = '';
  child.stdout!.on('data', (d) => { out += String(d); });
  child.stderr!.on('data', (d) => { out += String(d); });
  const code = new Promise<number>((r) => { child.on('exit', (c) => r(c ?? -1)); });
  return { child, text: () => out, code };
}

/** A mock server, a temp PC, and the helper running for it in a program of its own. */
async function world() {
  const api = await startMockApi();
  const ctx = tempCtx({ env: { SCRUTIFAI_LOCAL_TOKEN: MOCK_LOCAL_TOKEN, SCRUTIFAI_FAKE_HARNESS: 'claude', SCRUTIFAI_FAKE_AGENT_MS: '120000' } });
  // What `scrutifai up` leaves: this PC's place with its own sign-in, so `stop` in another window reaches it.
  savePlace(ctx, 'local', { api: api.url, web: api.url, token: MOCK_TOKEN });
  const helper = cli(ctx, ['helper', '--api', api.url]);
  await waitFor(() => api.requests.some((r) => r.path === '/local/helper/claim'));
  const close = async () => {
    if (helper.child.pid && isAlive(helper.child.pid)) killTree(helper.child.pid);
    await Promise.race([helper.code, sleep(10_000)]);
    await api.close();
    for (let n = 0; n < 20; n++) { try { ctx.cleanup(); return; } catch { await sleep(250); } }
  };
  return { api, ctx, helper, close };
}

const doneOf = (api: MockApi, id: string) => waitFor(() => api.state.local.reports.get(id)?.done);
const agentPosts = (api: MockApi, label: string) => api.requests.filter((r) => r.path.endsWith('/agents') && r.body.label === label && !r.body.activity);
const TEAM = { task: 'T', members: [{ label: 'Lead', tool: 'claude', model: 'claude-haiku-5-5' }, { label: 'W1', tool: 'claude', model: 'claude-haiku-5-5' }] };

/** Start the team from the app, and wait until both agents run. */
async function started(w: { api: MockApi; ctx: TestCtx }) {
  const done = await doneOf(w.api, askHelper(w.api, 'start_team', TEAM));
  assert.equal(done.ok, true, done.message);
  const team = [...w.api.state.teams.values()][0];
  await waitFor(() => ['Lead', 'W1'].every((l) => agentPosts(w.api, l).some((r) => r.body.state === 'started')));
  const priv = join(w.ctx.home, '.scrutifai', 'teams', team.id);
  const pids = JSON.parse(readFileSync(join(priv, 'pids.json'), 'utf8')) as { label: string; pid: number }[];
  return { team, priv, pids, agents: pids.filter((p) => p.label !== 'launcher').map((p) => p.pid) };
}

/** The helper is still there and still does what the app asks. */
async function answers(w: { api: MockApi; helper: Cli }): Promise<void> {
  assert.ok(isAlive(w.helper.child.pid!), `the helper was ended:\n${w.helper.text()}`);
  const status = await doneOf(w.api, askHelper(w.api, 'agent_status'));
  assert.equal(status.ok, true);
  assert.ok(isAlive(w.helper.child.pid!));
}

test('a team started from the app saves no launcher that `stop` could end, and keeps its logs in ScrutifAI\'s own folder', async () => {
  const w = await world();
  try {
    const t = await started(w);
    assert.deepEqual(t.pids.map((p) => p.label).sort(), ['Lead', 'W1']);
    assert.ok(!t.pids.some((p) => p.pid === w.helper.child.pid));
    assert.ok(t.agents.every(isAlive));
    // X4: nothing in the folder ScrutifAI was started in
    assert.ok(!existsSync(join(w.ctx.cwd, '.scrutifai')), 'a folder was made where ScrutifAI was started');
    const log = join(t.priv, 'logs', 'lead.jsonl');
    const lead = await waitFor(() => (existsSync(log) && readFileSync(log, 'utf8').trim() ? JSON.parse(readFileSync(log, 'utf8').trim().split('\n')[0]) : undefined));
    assert.equal(lead.fake, true);
    // the folder the agents may write is outside ScrutifAI's own folder, which is closed to them
    const own = join(w.ctx.home, 'scrutifai-teams', `team-${t.team.id}`);
    assert.ok(existsSync(join(own, 'out')));
    assert.equal(lead.cwd, own);
    assert.ok(lead.args.some((a: string) => a.startsWith('Edit(') && a.includes(`team-${t.team.id}/out`)));
  } finally { await w.close(); }
});

test('`stop` from a second window ends the agents of a team started from the app, and the helper lives and still answers', async () => {
  const w = await world();
  try {
    const t = await started(w);
    const stop = cli(w.ctx, ['stop', t.team.id]);
    assert.equal(await stop.code, 0, stop.text());
    assert.match(stop.text(), /stopped the Lead agent/);
    assert.match(stop.text(), /stopped the W1 agent/);
    assert.match(stop.text(), new RegExp(`Team ${t.team.id} stopped`));
    assert.ok(w.api.requests.some((r) => r.method === 'POST' && r.path === `/teams/${t.team.id}/stop`));
    await waitFor(() => !t.agents.some(isAlive));
    await answers(w);
    // the launcher inside the helper ends for this team, and says nothing went wrong with the agents
    await waitFor(() => /Team stopped\./.test(w.helper.text()));
    assert.deepEqual(w.api.requests.filter((r) => r.path.endsWith('/agents') && r.body.state !== 'started').map((r) => r.body), []);
    assert.doesNotMatch(w.helper.text(), /agent stopped/);
  } finally { await w.close(); }
});

test('the Stop button in the app ends the agents of a team started from the app, and the helper lives and still answers', async () => {
  const w = await world();
  try {
    const t = await started(w);
    const r = await fetch(`${w.api.url}/teams/${t.team.id}/stop`, { method: 'POST', headers: { authorization: `Bearer ${MOCK_TOKEN}` } });
    assert.equal(r.status, 200);
    await waitFor(() => !t.agents.some(isAlive));
    await waitFor(() => /Team stopped\./.test(w.helper.text()));
    assert.deepEqual(JSON.parse(readFileSync(join(t.priv, 'pids.json'), 'utf8')), []);
    await answers(w);
    assert.deepEqual(w.api.requests.filter((r) => r.path.endsWith('/agents') && r.body.state !== 'started').map((r) => r.body), []);
  } finally { await w.close(); }
});
