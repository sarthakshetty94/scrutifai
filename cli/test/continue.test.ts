// Team saving, the agents' side: a stopped team that was started again gets its agents back on this PC. Each one
// resumes its own session where its tool can, and is told what happened. No real agent is started: the stand-in
// agent (src/fake-agent.ts) writes what it was started with.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { appendFileSync, existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { againPlan, CONTINUE_NOTE, CONTINUE_RESUME, readRecord } from '../src/continue.ts';
import { agentsLine, continueTeam } from '../src/agents/continue-team.ts';
import { FORGOT, forgetTeam, NOTHING_KEPT, STILL_RUNNING } from '../src/agents/forget-team.ts';
import { runHelper } from '../src/helper.ts';
import { isAlive, runTeam } from '../src/launcher.ts';
import { main } from '../src/index.ts';
import { saveConfig, savePlace } from '../src/config.ts';
import { saveProvider } from '../src/agents/store.ts';
import { askHelper, startMockApi, MOCK_LOCAL_TOKEN, MOCK_TOKEN, type MockApi } from './mock-api.ts';
import { tempCtx, type TestCtx } from './helpers.ts';

async function waitFor<T>(fn: () => T | undefined | false, ms = 8000): Promise<T> {
  const end = Date.now() + ms;
  for (;;) {
    const v = fn();
    if (v) return v;
    if (Date.now() > end) throw new Error('timed out waiting');
    await new Promise((r) => setTimeout(r, 15));
  }
}

async function setup(env: Record<string, string> = {}): Promise<{ api: MockApi; ctx: TestCtx }> {
  const api = await startMockApi();
  const ctx = tempCtx({ env: { SCRUTIFAI_API: api.url, SCRUTIFAI_WEB: 'http://web.test', SCRUTIFAI_FAKE_HARNESS: 'claude,codex,gemini,opencode',
    SCRUTIFAI_FAKE_AGENT_MS: '60000', ...env } });
  saveConfig(ctx, { api: api.url, web: 'http://web.test', token: MOCK_TOKEN });
  return { api, ctx };
}
const started = (api: MockApi, label: string) => api.requests.filter((r) => r.path.endsWith('/agents') && r.body.label === label && r.body.state === 'started' && !r.body.activity);
const runs = (dir: string, key: string) => {
  const p = join(dir, `${key}.jsonl`);
  return existsSync(p) ? readFileSync(p, 'utf8').trim().split('\n').filter(Boolean).map((l) => JSON.parse(l)).filter((l) => l.fake) : [];
};
const MIXED = [
  { label: 'Lead', tool: 'claude', model: 'claude-sonnet-5-5' },
  { label: 'W1', tool: 'codex', model: 'codex' },
  { label: 'W2', tool: 'gemini', model: 'gemini' },
  { label: 'W3', tool: 'opencode', model: 'ollama/llama3.2' },
];

/** A team of four on four tools, run until every agent is up, then stopped. Each log holds a session of its tool. */
async function stoppedTeam(api: MockApi, ctx: TestCtx) {
  await saveProvider(ctx, 'ollama', { model: 'llama3.2' });
  const done = runTeam(ctx, { task: 'Compare three laptops', workers: 3, model: 'claude-sonnet-5-5', members: MIXED, pollMs: 20, open: false });
  await waitFor(() => MIXED.every((m) => started(api, m.label).length > 0));
  const team = [...api.state.teams.values()][0];
  const logDir = join(ctx.cwd, '.scrutifai', `team-${team.id}`);
  await waitFor(() => ['lead', 'w1', 'w2', 'w3'].every((k) => runs(logDir, k).length === 1));
  appendFileSync(join(logDir, 'lead.jsonl'), '{"type":"system","subtype":"init","session_id":"sess-lead"}\n');
  appendFileSync(join(logDir, 'w1.jsonl'), '{"type":"thread.started","thread_id":"thread-w1"}\n');
  appendFileSync(join(logDir, 'w2.jsonl'), '{"type":"init","session_id":"sess-w2"}\n');
  team.stopped_at = new Date().toISOString();
  for (const m of team.members) m.status = 'done';
  assert.equal(await done, 0);
  return { team, logDir };
}

test('the launcher writes down which tool and model each member ran, for a later start again', async () => {
  const { api, ctx } = await setup();
  try {
    const { team } = await stoppedTeam(api, ctx);
    const rec = readRecord(join(ctx.home, '.scrutifai', 'teams', team.id))!;
    assert.equal(rec.hosted, false);
    assert.equal(rec.cwd, ctx.cwd);
    assert.deepEqual(rec.members, {
      Lead: { tool: 'claude', model: 'claude-sonnet-5-5' }, W1: { tool: 'codex', model: 'codex' },
      W2: { tool: 'gemini', model: 'gemini' }, W3: { tool: 'opencode', model: 'ollama/llama3.2' },
    });
  } finally { ctx.cleanup(); await api.close(); }
});

test('start again: the computers are started, then each agent resumes its session with its own tool, or starts fresh with a note', async () => {
  const { api, ctx } = await setup();
  try {
    const { team, logDir } = await stoppedTeam(api, ctx);
    const before = api.requests.length;
    let told: unknown;
    const done = continueTeam(ctx, team.id, { pollMs: 20, onAgents: (r) => { told = r; } });
    await waitFor(() => told);
    const again = api.requests.slice(before);
    assert.equal(again[0].method, 'POST');
    assert.equal(again[0].path, `/teams/${team.id}/start-again`); // first the computers
    assert.equal(team.stopped_at, null);
    assert.deepEqual(told, { resumed: ['Lead', 'W1', 'W2'], fresh: ['W3'], failed: [] });
    await waitFor(() => ['lead', 'w1', 'w2', 'w3'].every((k) => runs(logDir, k).length === 2)); // the same log goes on
    const [lead, w1, w2, w3] = ['lead', 'w1', 'w2', 'w3'].map((k) => runs(logDir, k)[1]);
    // Claude Code, Codex and Gemini CLI: the same command as before plus the tool's own resume option, and one line
    assert.equal(lead.file, 'claude');
    assert.ok(lead.args.includes('claude-sonnet-5-5'));
    assert.deepEqual(lead.args.slice(-2), ['--resume', 'sess-lead']);
    assert.equal(lead.prompt, CONTINUE_RESUME);
    assert.equal(w1.file, 'codex');
    assert.deepEqual(w1.args.slice(-3), ['resume', 'thread-w1', '-']);
    assert.equal(w1.prompt, CONTINUE_RESUME);
    assert.equal(w2.file, 'gemini');
    assert.deepEqual(w2.args.slice(-2), ['--resume', 'sess-w2']);
    assert.equal(w2.prompt, CONTINUE_RESUME);
    // opencode has no session to resume here: its whole prompt again, and what happened after it
    assert.equal(w3.file, 'opencode');
    assert.deepEqual(w3.args, runs(logDir, 'w3')[0].args);
    assert.equal(w3.prompt, runs(logDir, 'w3')[0].prompt + CONTINUE_NOTE);
    assert.match(w3.prompt, /You are W3/);
    for (const m of MIXED) assert.equal(started(api, m.label).length, 2, m.label);
    assert.ok(ctx.lines.some((l) => /Lead's agent resumed \(session sess-lead\)/.test(l)));
    assert.ok(ctx.lines.some((l) => /W3's agent started with its prompt and a note/.test(l)));
    // the new agents are the ones `stop` ends
    const pids = JSON.parse(readFileSync(join(ctx.home, '.scrutifai', 'teams', team.id, 'pids.json'), 'utf8'));
    assert.deepEqual(pids.filter((p: any) => p.label !== 'launcher').map((p: any) => p.label).sort(), ['Lead', 'W1', 'W2', 'W3']);
    team.stopped_at = new Date().toISOString();
    assert.equal(await done, 0);
  } finally { ctx.cleanup(); await api.close(); }
});

test('what a resumed agent and a fresh one are told names the stop, the kept files and the chat', () => {
  for (const text of [CONTINUE_RESUME, CONTINUE_NOTE]) {
    assert.match(text, /stopped and started again/);
    assert.match(text, /\/home\/agent/);
    assert.match(text, /read_messages/);
    assert.match(text, /Do not redo/);
  }
  assert.equal(CONTINUE_RESUME.trim().split('\n').length, 1); // one line
  assert.match(CONTINUE_NOTE, /could not be resumed/);
});

test('againPlan: the resume option of each tool, and none without a session or for a tool that has none', async () => {
  const { api, ctx } = await setup();
  try {
    const log = join(ctx.home, 'a.jsonl');
    assert.deepEqual(againPlan('claude', ['-p'], log), { args: ['-p'], session: null }); // no log yet
    appendFileSync(log, '{"type":"system","session_id":"sess-1"}\n');
    assert.deepEqual(againPlan('claude', ['-p'], log), { args: ['-p', '--resume', 'sess-1'], session: 'sess-1' });
    assert.deepEqual(againPlan('codex', ['exec', '-'], log), { args: ['exec', 'resume', 'sess-1', '-'], session: 'sess-1' });
    assert.deepEqual(againPlan('opencode', ['run'], log), { args: ['run'], session: null });
  } finally { ctx.cleanup(); await api.close(); }
});

test('a refused start again starts nothing here and says why in the server\'s words', async () => {
  const { api, ctx } = await setup();
  try {
    const { team, logDir } = await stoppedTeam(api, ctx);
    api.state.refuseAgain = { status: 409, detail: { code: 'no_room', message: 'This team needs 4 computers and 1 is available now. Stop another team, then try again.', needed: 4, free: 1 } };
    await assert.rejects(continueTeam(ctx, team.id, { pollMs: 20 }), /needs 4 computers and 1 is available now/);
    assert.equal(runs(logDir, 'lead').length, 1);
  } finally { ctx.cleanup(); await api.close(); }
});

test('a team the page already started again: the command only starts the agents', async () => {
  const { api, ctx } = await setup();
  try {
    const { team, logDir } = await stoppedTeam(api, ctx);
    team.stopped_at = null;
    for (const m of team.members) { m.status = 'running'; m.agent = { state: 'none', detail: null }; }
    api.state.refuseAgain = { status: 409, detail: { code: 'running', message: 'The team is running.' } };
    let told: any;
    const done = continueTeam(ctx, team.id, { pollMs: 20, onAgents: (r) => { told = r; } });
    await waitFor(() => told);
    assert.equal(told.resumed.length + told.fresh.length, 4);
    await waitFor(() => runs(logDir, 'lead').length === 2);
    team.stopped_at = new Date().toISOString();
    assert.equal(await done, 0);
  } finally { ctx.cleanup(); await api.close(); }
});

test('a team this PC never started agents for is not guessed at', async () => {
  const { api, ctx } = await setup();
  try {
    const { team } = await stoppedTeam(api, ctx);
    const other = { ...team, id: '00000000-0000-4000-8000-00000000abcd', members: team.members.map((m) => ({ ...m })) };
    api.state.teams.set(other.id, other);
    await assert.rejects(continueTeam(ctx, other.id, { pollMs: 20 }), /did not start this team's agents/);
    assert.equal(api.requests.filter((r) => r.path === `/teams/${other.id}/start-again`).length, 0);
  } finally { ctx.cleanup(); await api.close(); }
});

test('an agent of the team that still runs is not started a second time', async () => {
  const { api, ctx } = await setup();
  try {
    await saveProvider(ctx, 'ollama', { model: 'llama3.2' });
    const first = runTeam(ctx, { task: 'T', workers: 1, model: 'claude-sonnet-5-5', members: MIXED.slice(0, 2), pollMs: 20, open: false });
    await waitFor(() => started(api, 'Lead').length > 0 && started(api, 'W1').length > 0);
    const team = [...api.state.teams.values()][0];
    const logDir = join(ctx.cwd, '.scrutifai', `team-${team.id}`);
    api.state.refuseAgain = { status: 409, detail: { code: 'running', message: 'The team is running.' } };
    let told: any;
    const second = continueTeam(ctx, team.id, { pollMs: 20, onAgents: (r) => { told = r; } });
    await waitFor(() => told);
    assert.deepEqual(told, { resumed: [], fresh: [], failed: [], running: ['Lead', 'W1'] });
    assert.equal(await second, 0); // it ends at once: the first launcher keeps its agents
    await waitFor(() => runs(logDir, 'lead').length === 1 && runs(logDir, 'w1').length === 1);
    assert.equal(started(api, 'Lead').length, 1);
    const pids = JSON.parse(readFileSync(join(ctx.home, '.scrutifai', 'teams', team.id, 'pids.json'), 'utf8'))
      .filter((p: any) => p.label !== 'launcher').map((p: any) => p.pid);
    assert.equal(pids.length, 2); // still the first launcher's two agents, in the file `stop` reads
    team.stopped_at = new Date().toISOString();
    assert.equal(await first, 0);
    await waitFor(() => pids.every((p: number) => !isAlive(p)));
  } finally { ctx.cleanup(); await api.close(); }
});

test('agentsLine says how many agents came back, and which did not', () => {
  assert.equal(agentsLine({ resumed: ['Lead', 'W1'], fresh: ['W2'], failed: [] }), 'Started 3 agents again.');
  assert.equal(agentsLine({ resumed: ['Lead'], fresh: [], failed: [] }), 'Started 1 agent again.');
  assert.equal(agentsLine({ resumed: ['Lead'], fresh: [], failed: ['W1', 'W2'] }), 'Started 1 of 3 agents again. Not started: W1, W2. The chat says why.');
  assert.equal(agentsLine({ resumed: [], fresh: [], failed: [], running: ['Lead'] }), 'The agents of this team are already running on this PC.');
});

test('team --continue <id> is the command for it', async () => {
  const { api, ctx } = await setup();
  try {
    const { team, logDir } = await stoppedTeam(api, ctx);
    const done = main(['team', '--continue', team.id], ctx);
    await waitFor(() => runs(logDir, 'lead').length === 2);
    assert.ok(ctx.lines.some((l) => /Programs installed outside the home folder are not kept/.test(l)));
    team.stopped_at = new Date().toISOString();
    assert.equal(await done, 0);
  } finally { ctx.cleanup(); await api.close(); }
});

test('continue_team: the app asks this PC, the helper starts the agents again and answers with how many', async () => {
  const api = await startMockApi();
  const ctx = tempCtx({ env: { SCRUTIFAI_FAKE_HARNESS: 'claude,codex,gemini,opencode', SCRUTIFAI_FAKE_AGENT_MS: '60000' } });
  savePlace(ctx, 'local', { api: api.url, web: api.url, token: MOCK_TOKEN });
  const ac = new AbortController();
  const helper = runHelper(ctx, { api: api.url, token: MOCK_LOCAL_TOKEN, signal: ac.signal, pollMs: 10, deps: { teamPollMs: 20 } });
  try {
    const id = askHelper(api, 'start_team', { task: 'Compare', members: MIXED.slice(0, 2) });
    await waitFor(() => api.state.local.reports.get(id)?.done);
    await waitFor(() => started(api, 'Lead').length > 0 && started(api, 'W1').length > 0);
    const team = [...api.state.teams.values()][0];
    const logDir = join(ctx.home, '.scrutifai', 'teams', team.id, 'logs');
    await waitFor(() => runs(logDir, 'lead').length === 1);
    appendFileSync(join(logDir, 'lead.jsonl'), '{"type":"system","subtype":"init","session_id":"sess-lead"}\n');
    const pidFile = join(ctx.home, '.scrutifai', 'teams', team.id, 'pids.json');
    const old = JSON.parse(readFileSync(pidFile, 'utf8')).map((p: any) => p.pid);
    // the owner presses Stop team, then Start again on the page: the page starts the computers, then asks this PC
    team.stopped_at = new Date().toISOString();
    for (const m of team.members) m.status = 'done';
    await waitFor(() => old.every((p: number) => !isAlive(p)));
    team.stopped_at = null;
    for (const m of team.members) { m.status = 'starting'; m.agent = { state: 'none', detail: null }; }
    const again = askHelper(api, 'continue_team', { team_id: team.id });
    const done = await waitFor(() => api.state.local.reports.get(again)?.done);
    assert.deepEqual(done, { ok: true, message: 'Started 2 agents again.', result: { resumed: ['Lead'], fresh: ['W1'], failed: [] } });
    assert.equal(api.requests.filter((r) => r.path.endsWith('/start-again')).length, 0); // the page did that
    await waitFor(() => runs(logDir, 'lead').length === 2);
    assert.deepEqual(runs(logDir, 'lead')[1].args.slice(-2), ['--resume', 'sess-lead']);
    assert.equal(api.state.local.minted, 1); // the agents' kept token, not a new one

    const none = askHelper(api, 'continue_team', { team_id: '00000000-0000-4000-8000-00000000abcd' });
    const refused = await waitFor(() => api.state.local.reports.get(none)?.done);
    assert.equal(refused.ok, false);
    assert.match(refused.message, /did not start this team's agents/);
    const bad = askHelper(api, 'continue_team', { team_id: '../x' });
    assert.equal((await waitFor(() => api.state.local.reports.get(bad)?.done)).ok, false);
  } finally { ac.abort(); await helper; ctx.cleanup(); await api.close(); }
});

test('forget_team: a deleted team\'s private folder leaves this PC, and never while its agents run', async () => {
  const api = await startMockApi();
  const ctx = tempCtx({ env: { SCRUTIFAI_FAKE_HARNESS: 'claude,codex,gemini,opencode', SCRUTIFAI_FAKE_AGENT_MS: '60000' } });
  savePlace(ctx, 'local', { api: api.url, web: api.url, token: MOCK_TOKEN });
  const ac = new AbortController();
  const helper = runHelper(ctx, { api: api.url, token: MOCK_LOCAL_TOKEN, signal: ac.signal, pollMs: 10, deps: { teamPollMs: 20 } });
  const said = async (id: string) => waitFor(() => api.state.local.reports.get(id)?.done);
  try {
    const id = askHelper(api, 'start_team', { task: 'Compare', members: MIXED.slice(0, 2) });
    await said(id);
    await waitFor(() => started(api, 'Lead').length > 0 && started(api, 'W1').length > 0);
    const team = [...api.state.teams.values()][0];
    const priv = join(ctx.home, '.scrutifai', 'teams', team.id);
    const own = join(ctx.home, 'scrutifai-teams', `team-${team.id}`);
    const old = JSON.parse(readFileSync(join(priv, 'pids.json'), 'utf8')).map((p: any) => p.pid);
    assert.ok(old.length > 0);

    // the agents still run: nothing is removed
    await assert.rejects(forgetTeam(ctx, team.id, { waitMs: 60 }), new RegExp(STILL_RUNNING));
    assert.ok(existsSync(join(priv, 'pids.json')));

    // the owner stops the team and deletes it on the page: the page then asks this PC
    team.stopped_at = new Date().toISOString();
    for (const m of team.members) m.status = 'done';
    await waitFor(() => old.every((p: number) => !isAlive(p)));
    assert.deepEqual(await said(askHelper(api, 'forget_team', { team_id: team.id })), { ok: true, message: FORGOT });
    assert.equal(existsSync(priv), false);
    assert.ok(existsSync(own)); // the folder the agents worked in is the owner's: it stays

    // asked again, or for a team this PC never knew: nothing to do, and it says so
    assert.deepEqual(await said(askHelper(api, 'forget_team', { team_id: team.id })), { ok: true, message: NOTHING_KEPT });
    // never a path: only a team id is taken
    const bad = await said(askHelper(api, 'forget_team', { team_id: '..' }));
    assert.equal(bad.ok, false);
    assert.ok(existsSync(join(ctx.home, '.scrutifai')));
  } finally { ac.abort(); await helper; ctx.cleanup(); await api.close(); }
});
