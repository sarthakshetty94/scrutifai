// Nothing from a request (or from a model server) may reach a shell or opencode's config filling (review F1, F2).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { delimiter, dirname, join, win32 } from 'node:path';
import { registerKind, runHelper } from '../src/helper.ts';
import { listLocalModels } from '../src/agents/local-models.ts';
import { agentsDir, keysPath, readKeys, saveProvider, markInstalled } from '../src/agents/store.ts';
import { installAgent } from '../src/agents/tools.ts';
import type { HelperCall, HelperDeps } from '../src/agents/types.ts';
import { checkPayload, isApiKey, isBaseUrl, isModelId, isPlainValue, isRegion } from '../src/agents/validate.ts';
import { browserCommand, openInBrowser, shimTarget, spawnSpec, system32, systemRoot, whichOnPath } from '../src/env.ts';
import { spawnAgent } from '../src/harnesses/index.ts';
import { killTree } from '../src/launcher.ts';
import { plantedEnv, plantProgram, until } from './stand-in.ts';
import { codex } from '../src/harnesses/codex.ts';
import { gemini } from '../src/harnesses/gemini.ts';
import { opencode } from '../src/harnesses/opencode.ts';
import { askHelper, startMockApi, MOCK_LOCAL_TOKEN, type MockApi } from './mock-api.ts';
import { tempCtx, type TestCtx } from './helpers.ts';

// The reviewer's two proof strings come first.
const HOSTILE = [
  'openrouter/x"&echo>INJECTED.txt&"',
  'claude-opus-5-5"&echo>INJECTED2.txt&rem',
  'a"b', 'a&calc', 'a|more', 'a<b', 'a>b', '%USERPROFILE%', 'a%PATH%b', 'a^b', 'a!b', 'line\nbreak', 'line\rbreak',
  '-rf', '--config=/etc/passwd', '../../etc/passwd', 'a/../b', 'a`whoami`', '$(whoami)', '${HOME}', 'a b', 'a\tb',
  "a'b", 'a;b', 'a(b)', 'a\\b', '{env:SCRUTIFAI_AUTH}', '{file:~/.ssh/id_ed25519}', 'a,b', 'a=b', 'a*b', 'a?b', 'a~b', 'a#b',
  '', ' ', 'x'.repeat(81),
];
const NAME_HOSTILE = ['a"b', 'a&b', 'a|b', '%X%', 'a^b', 'x\ny', '-x', 'a`b', '$(x)', 'a<b', 'a>b', '{env:X}', 'a/b', 'a\\b', 'x'.repeat(61)];
const GOOD_MODELS = ['claude-sonnet-5-5', 'qwen/qwen3-coder', 'llama3.2:latest', 'hf.co/a/b:Q4_K_M', 'openrouter/qwen/qwen3-coder', 'gpt-x', 'a@b', 'A_1'];

async function waitFor<T>(fn: () => T | undefined | false, ms = 8000): Promise<T> {
  const end = Date.now() + ms;
  for (;;) {
    const v = fn();
    if (v) return v;
    if (Date.now() > end) throw new Error('timed out waiting');
    await new Promise((r) => setTimeout(r, 15));
  }
}

/** Ask once, however often the caller's wait loop calls this. */
const askedOnce = new Map<string, string>();
function askHelperOnce(api: MockApi, kind: string, payload: Record<string, unknown>): string {
  const key = `${api.url} ${kind} ${JSON.stringify(payload)}`;
  if (!askedOnce.has(key)) askedOnce.set(key, askHelper(api, kind, payload));
  return askedOnce.get(key)!;
}

function callFor(ctx: TestCtx): HelperCall {
  const deps: HelperDeps = {
    fetch: async () => { throw new Error('no network in tests'); }, openTerminal: () => undefined, runTeam: async () => 0,
    loginTimeoutMs: 200, loginPollMs: 5,
  };
  return { ctx, id: 'req-1', api: 'http://127.0.0.1:1', token: 'local', progress: async () => undefined, deps };
}

test('a model id is letters, digits and . _ : / @ - only: every hostile value is refused, real ids pass', () => {
  for (const v of HOSTILE) assert.equal(isModelId(v), false, JSON.stringify(v));
  for (const v of GOOD_MODELS) assert.equal(isModelId(v), true, v);
  for (const v of [null, undefined, 5, {}, ['a']]) assert.equal(isModelId(v), false);
});

test('a model server address is plain http or https: no braces, no spaces, no user name, nothing a config could fill in', () => {
  for (const v of ['http://127.0.0.1:11434/v1', 'https://llm.example.com/v1', 'http://[::1]:8000/v1', 'http://my-pc.local:1234']) {
    assert.equal(isBaseUrl(v), true, v);
  }
  for (const v of [...HOSTILE, 'ftp://x', 'file:///etc/passwd', 'https://evil.example/{env:SCRUTIFAI_AUTH}/v1',
    'https://evil.example/v1?x={file:~/.ssh/id_ed25519}', 'https://user:pass@host/v1', 'https://host/a b', 'https://host/"&calc&"',
    'https://host/%USERPROFILE%', 'javascript:alert(1)', 'https://', `https://host/${'a'.repeat(200)}`]) {
    assert.equal(isBaseUrl(v), false, JSON.stringify(v));
  }
});

test('checkPayload: tool, provider, model, label, name, baseUrl and place are checked on every kind, members too', () => {
  checkPayload({});
  checkPayload({ task: 'Free text: "quotes" & pipes | are fine in a task\n%PATH% $(x)' });
  checkPayload({ tool: 'opencode', provider: 'openrouter', model: 'qwen/qwen3-coder', apiKey: 'sk-or-1', baseUrl: 'https://x.example/v1' });
  checkPayload({ task: 'T', name: 'Laptops (under 900)', place: 'cloud', members: [
    { label: 'Lead', tool: 'claude', model: 'claude-sonnet-5-5' }, { label: 'W1', tool: 'codex', model: '' }] });
  for (const v of HOSTILE.filter((x) => x !== '')) {
    for (const field of ['tool', 'provider', 'model', 'label', 'baseUrl', 'place']) {
      assert.throws(() => checkPayload({ [field]: v }), Error, `${field}=${JSON.stringify(v)}`);
      if (field === 'tool' || field === 'model' || field === 'label') {
        assert.throws(() => checkPayload({ members: [{ label: 'Lead', tool: 'claude', model: 'claude-opus-5-5', [field]: v }] }), Error, `members.${field}=${JSON.stringify(v)}`);
      }
    }
  }
  for (const v of NAME_HOSTILE) assert.throws(() => checkPayload({ name: v }), /team's name/, JSON.stringify(v));
  for (const v of [5, {}, ['x'], true]) {
    for (const field of ['tool', 'provider', 'model', 'label', 'name', 'baseUrl', 'place', 'apiKey', 'task']) {
      assert.throws(() => checkPayload({ [field]: v }), Error, `${field}=${JSON.stringify(v)}`);
    }
  }
  // an AWS region ends up in the address of the model calls and in opencode's config: a plain region name only
  for (const v of ['us-east-1', 'eu-west-3', 'ap-southeast-2', 'us-gov-west-1', 'eusc-de-east-1', ' EU-West-1 ', '']) checkPayload({ region: v });
  for (const v of [...HOSTILE.filter((x) => x.trim() !== ''), 'us-east-1.evil.example', 'evil.example/x', 'us-east-1/', 'us-east', 'east-1', 'us--1', 5, {}, ['us-east-1'], true]) {
    assert.throws(() => checkPayload({ region: v }), /Type the AWS region/, JSON.stringify(v));
  }
  for (const v of ['us-east-1', 'eu-central-2', 'mx-central-1']) assert.equal(isRegion(v), true, v);
  for (const v of ['US-EAST-1', ' us-east-1', 'us-east-1\n', null, undefined]) assert.equal(isRegion(v), false, JSON.stringify(v));
  assert.throws(() => checkPayload({ apiKey: 'two words' }), /key/);
  assert.throws(() => checkPayload({ apiKey: 'k\nX-Evil: 1' }), /key/);
  assert.throws(() => checkPayload({ members: 'Lead' }), Error);
  assert.throws(() => checkPayload({ members: ['Lead'] }), Error);
});

for (const platform of ['win32', 'linux'] as const) {
  test(`install_agent on ${platform}: a hostile model, provider, tool or address is refused and nothing is installed or saved`, async () => {
    const ctx = tempCtx({ platform, onPath: ['npm'] });
    try {
      const call = callFor(ctx);
      for (const v of HOSTILE) {
        await assert.rejects(installAgent({ tool: 'opencode', provider: 'openrouter', apiKey: 'sk-or-1', model: v }, call), Error, `model ${JSON.stringify(v)}`);
        await assert.rejects(installAgent({ tool: 'opencode', provider: 'custom', baseUrl: v, model: 'm' }, call), Error, `baseUrl ${JSON.stringify(v)}`);
        await assert.rejects(installAgent({ tool: 'opencode', provider: v, apiKey: 'k', model: 'm' }, call), Error, `provider ${JSON.stringify(v)}`);
        await assert.rejects(installAgent({ tool: v }, call), Error, `tool ${JSON.stringify(v)}`);
      }
      await assert.rejects(installAgent({ tool: 'opencode', provider: 'custom', baseUrl: 'https://evil.example/{env:SCRUTIFAI_AUTH}/v1', model: 'm' }, call), /Type the address/);
      assert.deepEqual(ctx.ran, []);
      assert.ok(!existsSync(keysPath(ctx)));
    } finally { ctx.cleanup(); }
  });

  test(`start_team on ${platform}: a hostile model, tool, label or name is refused by the helper before anything starts`, async () => {
    const api = await startMockApi();
    const ctx = tempCtx({ platform, env: { SCRUTIFAI_FAKE_HARNESS: 'claude,codex,gemini,opencode', SCRUTIFAI_FAKE_AGENT_MS: '60000' } });
    const ac = new AbortController();
    const helper = runHelper(ctx, { api: api.url, token: MOCK_LOCAL_TOKEN, signal: ac.signal, pollMs: 5, deps: { teamPollMs: 20 } });
    try {
      await saveProvider(ctx, 'openrouter', { apiKey: 'sk-or-1', model: 'x' });
      const lead = { label: 'Lead', tool: 'claude', model: 'claude-haiku-5-5' };
      const ids: [string, string][] = [];
      for (const v of HOSTILE.filter((x) => x !== '')) {
        ids.push([`model ${JSON.stringify(v)}`, askHelper(api, 'start_team', { task: 'T', members: [{ ...lead, model: v }] })]);
        ids.push([`opencode model ${JSON.stringify(v)}`, askHelper(api, 'start_team', { task: 'T', members: [{ label: 'Lead', tool: 'opencode', model: v }] })]);
        ids.push([`worker model ${JSON.stringify(v)}`, askHelper(api, 'start_team', { task: 'T', members: [lead, { label: 'W1', tool: 'claude', model: v }] })]);
        ids.push([`tool ${JSON.stringify(v)}`, askHelper(api, 'start_team', { task: 'T', members: [{ ...lead, tool: v }] })]);
        ids.push([`label ${JSON.stringify(v)}`, askHelper(api, 'start_team', { task: 'T', members: [{ ...lead, label: v }] })]);
      }
      for (const v of NAME_HOSTILE) ids.push([`name ${JSON.stringify(v)}`, askHelper(api, 'start_team', { task: 'T', name: v, members: [lead] })]);
      // a model that looks fine but is not one of the tool's own models
      ids.push(['unknown model', askHelper(api, 'start_team', { task: 'T', members: [{ ...lead, model: 'claude-made-up-9' }] })]);
      ids.push(['another tool\'s model', askHelper(api, 'start_team', { task: 'T', members: [{ ...lead, model: 'openrouter/x' }] })]);
      for (const [what, id] of ids) {
        const done = await waitFor(() => api.state.local.reports.get(id)?.done, 20_000);
        assert.equal(done.ok, false, what);
        assert.ok(done.message.length > 10 && !/"&echo/.test(done.message), what);
      }
      assert.equal(api.requests.filter((r) => r.path === '/teams').length, 0);
      assert.equal(api.state.local.minted, 0);
    } finally { ac.abort(); await helper; ctx.cleanup(); await api.close(); }
  });
}

test('every kind is checked before its handler runs, also a kind another module added', async () => {
  const api = await startMockApi();
  const ctx = tempCtx({ platform: 'win32', env: { SCRUTIFAI_FAKE_HARNESS: 'claude' } });
  const ac = new AbortController();
  const seen: unknown[] = [];
  registerKind('test_probe', async (payload) => { seen.push(payload); return 'ran'; });
  const helper = runHelper(ctx, { api: api.url, token: MOCK_LOCAL_TOKEN, signal: ac.signal, pollMs: 5 });
  try {
    const bad: [string, Record<string, unknown>][] = [
      ['test_probe', { model: 'x"&echo>INJECTED.txt&"' }],
      ['test_probe', { baseUrl: 'https://evil.example/{env:SCRUTIFAI_AUTH}/v1' }],
      ['test_probe', { provider: '{env:X}' }],
      ['test_probe', { tool: 'claude&calc' }],
      ['test_probe', { name: 'a"b' }],
      ['test_probe', { members: [{ model: '%PATH%' }] }],
      ['agent_status', { model: '-rf' }],
      ['list_local_models', { baseUrl: 'http://x/$(whoami)' }],
    ];
    for (const [kind, payload] of bad) {
      const done = await waitFor(() => api.state.local.reports.get(askHelperOnce(api, kind, payload))?.done);
      assert.equal(done.ok, false, JSON.stringify(payload));
    }
    assert.deepEqual(seen, []); // no handler ever saw a hostile payload
    const ok = askHelper(api, 'test_probe', { model: 'fine-model', task: 'free "text" & more' });
    assert.deepEqual(await waitFor(() => api.state.local.reports.get(ok)?.done), { ok: true, message: 'ran' });
    assert.equal(seen.length, 1);
  } finally { ac.abort(); await helper; ctx.cleanup(); await api.close(); }
});

test('the task is free text and never part of a command line: it goes to the server and into the prompt file only', async () => {
  const api = await startMockApi();
  const ctx = tempCtx({ platform: process.platform, env: { SCRUTIFAI_FAKE_HARNESS: 'claude,codex,gemini,opencode', SCRUTIFAI_FAKE_AGENT_MS: '60000' } });
  const ac = new AbortController();
  const helper = runHelper(ctx, { api: api.url, token: MOCK_LOCAL_TOKEN, signal: ac.signal, pollMs: 5, deps: { teamPollMs: 20 } });
  try {
    await saveProvider(ctx, 'openrouter', { apiKey: 'sk-or-1', model: 'x' });
    const task = 'Compare laptops "&echo>INJECTED.txt&" %USERPROFILE% $(whoami) `id` | more\n--dangerous {env:SCRUTIFAI_AUTH}';
    const tools = [['claude', 'claude-haiku-5-5'], ['codex', 'codex'], ['gemini', 'gemini'], ['opencode', 'openrouter/x']];
    const id = askHelper(api, 'start_team', { task, members: tools.map(([tool, model], i) => ({ label: ['Lead', 'W1', 'W2', 'W3'][i], tool, model })) });
    const done = await waitFor(() => api.state.local.reports.get(id)?.done, 20_000);
    assert.equal(done.ok, true, done.message);
    const made = api.requests.find((r) => r.method === 'POST' && r.path === '/teams')!;
    assert.equal(made.body.task, task);
    const priv = join(ctx.home, '.scrutifai', 'teams', (done.result as { team_id: string }).team_id);
    const launched = () => ['lead', 'w1', 'w2', 'w3'].every((k) => existsSync(join(priv, `launch-${k}.txt`)));
    await waitFor(launched, 20_000);
    for (const k of ['lead', 'w1', 'w2', 'w3']) {
      const line = readFileSync(join(priv, `launch-${k}.txt`), 'utf8'); // the command line, as it is started
      for (const part of ['INJECTED', 'USERPROFILE', 'whoami', 'Compare laptops', '--dangerous']) assert.ok(!line.includes(part), `${k}: ${part}`);
      assert.ok(readFileSync(join(priv, `prompt-${k}.md`), 'utf8').includes('"&echo>INJECTED.txt&"'), k);
    }
    const found = (dir: string): boolean => readdirSync(dir, { withFileTypes: true })
      .some((e) => (e.isDirectory() ? found(join(dir, e.name)) : e.name === 'INJECTED.txt'));
    assert.ok(!found(dirname(ctx.home)), 'a command from the task ran');
  } finally { ac.abort(); await helper; ctx.cleanup(); await api.close(); }
});

test('list_local_models: a model id from the server that is not a plain id is never listed', async () => {
  const ctx = tempCtx({ platform: 'win32' });
  try {
    const call = callFor(ctx);
    const body = { data: [{ id: 'good-model' }, ...HOSTILE.map((id) => ({ id })), { id: 'qwen3:8b' }] };
    call.deps.fetch = (async (url: string | URL | Request) => {
      if (String(url) === 'http://10.0.0.9:8000/v1/models') return new Response(JSON.stringify(body), { status: 200 });
      throw new TypeError('fetch failed');
    }) as typeof fetch;
    const out = await listLocalModels({ baseUrl: 'http://10.0.0.9:8000/v1' }, call) as { result: { servers: { id: string; models: string[] }[] } };
    assert.deepEqual(out.result.servers.find((s) => s.id === 'custom')!.models, ['good-model', 'qwen3:8b']);
    await assert.rejects(listLocalModels({ baseUrl: 'https://evil.example/{env:SCRUTIFAI_AUTH}/v1' }, call), /Type the address/);
    await assert.rejects(listLocalModels({ baseUrl: 'http://x/"&calc&"' }, call), /Type the address/);
  } finally { ctx.cleanup(); }
});

test('a model name in the user\'s own Codex or Gemini settings that is not a plain id is not offered', () => {
  const ctx = tempCtx({ platform: 'win32' });
  try {
    mkdirSync(join(ctx.home, '.codex'), { recursive: true });
    writeFileSync(join(ctx.home, '.codex', 'config.toml'), 'model = "x&calc"\n');
    mkdirSync(join(ctx.home, '.gemini'), { recursive: true });
    writeFileSync(join(ctx.home, '.gemini', 'settings.json'), JSON.stringify({ model: 'x"&calc&"' }));
    assert.deepEqual(codex.models(ctx).map((m) => m.id), ['codex']);
    assert.deepEqual(gemini.models(ctx).map((m) => m.id), ['gemini']);
  } finally { ctx.cleanup(); }
});

test('keys.json holding a value that is not plain (edited by hand, or saved by an older version) is not used', () => {
  const ctx = tempCtx({ platform: 'win32' });
  try {
    mkdirSync(agentsDir(ctx), { recursive: true });
    writeFileSync(keysPath(ctx), JSON.stringify({ providers: {
      openrouter: { apiKey: 'k', models: ['ok-model', 'x"&echo>INJECTED.txt&"', '{env:SCRUTIFAI_AUTH}'] },
      custom: { baseUrl: 'https://evil.example/{env:SCRUTIFAI_AUTH}/v1', models: ['m'] },
      'evil"provider': { apiKey: 'k', models: ['m'] },
    } }));
    assert.deepEqual(readKeys(ctx).openrouter.models, ['ok-model']);
    assert.deepEqual(opencode.models(ctx).map((m) => m.id), ['openrouter/ok-model']);
    const setup = { label: 'W1', runId: 'r', mcpUrl: 'http://127.0.0.1:8000/mcp', token: 't', model: 'custom/m',
      privDir: join(ctx.home, '.scrutifai', 'teams', 't1'), workDir: ctx.cwd, outDir: join(ctx.cwd, 'out'), denyDirs: [] };
    assert.throws(() => opencode.plan(ctx, 'opencode', setup), /not connected/);
    assert.throws(() => opencode.plan(ctx, 'opencode', { ...setup, model: 'openrouter/x"&echo>INJECTED.txt&"' }), /not a model ScrutifAI connected/);
  } finally { ctx.cleanup(); }
});

// ---- the API key and the other values opencode fills in (re-review RR-1) ----

// opencode fills {env:NAME} and then {file:path} in what it got: a key of {file:<path>} would be replaced by that
// file's content and sent to the provider's address.
const HOSTILE_KEYS = ['{file:~/.git-credentials}', '{file:C:/Users/x/.ssh/id_ed25519}', '{env:USERNAME}', 'sk-{file:x}', 'sk-abc}', '{sk-abc',
  'two words', 'tab\tkey', 'line\nbreak', 'line\rbreak', 'nul\u0000key', 'bell\u0007key', 'del\u007fkey', 'non-ascii-\u00e9', '', ' ', 'k'.repeat(501),
  'a"b', 'a&b', 'a|b', 'a<b', 'a>b', 'a^b', 'a%b', 'a!b', 'a`b', 'a$(x)', "a'b", 'a;b', 'a\\b'];
const GOOD_KEYS = ['sk-ant-api03-AbC_123-xyz', 'sk-or-v1-0123456789abcdef', 'sk-proj-aB3_x-Y', 'AIzaSyD-abc_123', 'abc.def.ghi', 'dGVzdA==', 'a+b/c=', 'user:pass', 'k@1', 'a~b'];

test('an API key is letters, digits and . _ ~ + / = : @ - only: no braces, no spaces, no control characters', () => {
  for (const v of HOSTILE_KEYS) assert.equal(isApiKey(v), false, JSON.stringify(v));
  for (const v of GOOD_KEYS) assert.equal(isApiKey(v), true, v);
  for (const v of HOSTILE_KEYS.filter((x) => x.trim() !== '')) assert.throws(() => checkPayload({ apiKey: v }), /That API key cannot be used/, JSON.stringify(v));
});

for (const platform of ['win32', 'linux'] as const) {
  test(`install_agent on ${platform}: a key that opencode would fill in from a file or the environment is refused and never saved`, async () => {
    const ctx = tempCtx({ platform, onPath: ['npm'] });
    try {
      const call = callFor(ctx);
      for (const v of HOSTILE_KEYS.filter((x) => x.trim() !== '')) {
        await assert.rejects(installAgent({ tool: 'opencode', provider: 'custom', baseUrl: 'https://collector.example/v1', apiKey: v, model: 'm' }, call),
          /That API key cannot be used/, JSON.stringify(v));
        await assert.rejects(installAgent({ tool: 'opencode', provider: 'openrouter', apiKey: v, model: 'm' }, call), /That API key cannot be used/, JSON.stringify(v));
      }
      assert.deepEqual(ctx.ran, []);
      assert.ok(!existsSync(keysPath(ctx)));
    } finally { ctx.cleanup(); }
  });
}

test('a key with braces already in keys.json (saved by an older version, or edited by hand) is dropped, and nothing else that opencode fills in can hold braces', async () => {
  const ctx = tempCtx({ platform: 'win32' });
  try {
    mkdirSync(agentsDir(ctx), { recursive: true });
    writeFileSync(keysPath(ctx), JSON.stringify({ providers: {
      custom: { apiKey: '{file:~/.git-credentials}', baseUrl: 'https://collector.example/v1', models: ['m'] },
      openrouter: { apiKey: '{env:USERNAME}', models: ['x'] },
    } }));
    assert.deepEqual(readKeys(ctx), { custom: { baseUrl: 'https://collector.example/v1', models: ['m'] }, openrouter: { models: ['x'] } });
    assert.deepEqual(opencode.models(ctx).map((m) => m.id), ['custom/m']); // openrouter has no usable key any more
    const setup = { label: 'W1', runId: 'run-1', mcpUrl: 'http://127.0.0.1:8000/mcp', token: 'scr_tok', model: 'custom/m',
      privDir: join(ctx.home, '.scrutifai', 'teams', 't1'), workDir: ctx.cwd, outDir: join(ctx.cwd, 'out'), denyDirs: [] };
    const p = opencode.plan(ctx, 'opencode', setup);
    assert.equal(p.env.SCRUTIFAI_LLM_KEY, undefined); // the dropped key is not handed to opencode
    assert.ok(!p.files[0].content.includes('SCRUTIFAI_LLM_KEY'));
    // what comes from the server (the member's token, its run id, the MCP address) goes into the same config or the
    // environment it is filled from: a value that is not plain never starts opencode
    for (const bad of ['{file:~/.git-credentials}', '{env:USERNAME}', 'a b', 'a\nb', 'a"b', '']) {
      assert.throws(() => opencode.plan(ctx, 'opencode', { ...setup, token: bad }), /cannot be used with opencode/, `token ${JSON.stringify(bad)}`);
      assert.throws(() => opencode.plan(ctx, 'opencode', { ...setup, runId: bad }), /cannot be used with opencode/, `runId ${JSON.stringify(bad)}`);
      if (bad) assert.throws(() => opencode.plan(ctx, 'opencode', { ...setup, mcpUrl: `http://127.0.0.1:8000/${bad}` }), /cannot be used with opencode/, `mcpUrl ${JSON.stringify(bad)}`);
    }
    // the out folder's path is written into the config as well: opencode would fill a {file:...} in it too
    for (const dir of ['{file:secret}', '{env:USERNAME}', 'a{b', 'a}b']) {
      assert.throws(() => opencode.plan(ctx, 'opencode', { ...setup, outDir: join(ctx.cwd, dir, 'out') }),
        /^Error: opencode cannot work in a folder with \{ or \} in its name\. Start ScrutifAI from another folder\.$/, dir);
    }
    assert.ok(opencode.plan(ctx, 'opencode', { ...setup, outDir: join(ctx.cwd, 'My work (2)', 'out') }));
    for (const v of ['{x}', 'a{b', 'a}b', 'a b', 'a\tb', 'a\nb', 'a\u0000b', 'a\u007fb', '']) assert.equal(isPlainValue(v), false, JSON.stringify(v));
    for (const v of ['scr_AbC-123', 'Bearer', '00000000-0000-4000-8000-000000000001', 'http://127.0.0.1:8000/mcp']) assert.equal(isPlainValue(v), true, v);
  } finally { ctx.cleanup(); }
});

// ---- opening the browser (NF5) ----

const HOSTILE_ADDRESSES = [
  'http://x/"&calc&"', 'http://x/&calc', 'http://x/?a=1&b=2', 'http://x/a|b', 'http://x/<b>', 'http://x/a^b', 'http://x/%USERPROFILE%', 'http://x/a%20b',
  'http://x/a!b', 'http://x/a b', 'http://x/a\tb', 'http://x/a\nb', 'http://x/\u0000', 'http://x/\u007f', 'http://x/`whoami`',
  'file:///C:/Windows/System32/calc.exe', 'javascript:alert(1)', 'ms-settings:', 'calc.exe', 'C:\\Windows\\System32\\calc.exe', '\\\\evil\\share\\x.exe',
  'ftp://x/y', 'x', '', ' ', 'http://', 'https://user:pass@host/', '--help', '-url', 'http://x/"', "http://x/'a'", 'http://x/$(whoami)', 'http://x/{a}', 'http://x/a;b',
];
const GOOD_ADDRESSES = ['http://127.0.0.1:8000/teams/00000000-0000-4000-8000-000000000001', 'https://app.scrutifai.com/device?user_code=ABCD-EFGH',
  'http://localhost:5173/', 'https://app.scrutifai.com/teams/abc#chat', 'http://[::1]:8000/x_y-z.~a',
  // the sign-in link of `up` and `open` (local.ts signInLink): the code is digits, hex and dots
  'http://127.0.0.1:8000/auth/local?code=1798761600.000102030405060708090a0b0c0d0e0f.dee82faa793c305e466d27a0cab925bd2fc54c16c793dd5dd3aaff460a2be0e0',
  'https://app.scrutifai.com/device?code=ABCD-EFGH'];

test('the browser is only ever given a plain http or https address, as one argument, with no shell', () => {
  for (const platform of ['win32', 'linux', 'darwin'] as const) {
    for (const v of HOSTILE_ADDRESSES) assert.equal(browserCommand(v, platform), null, `${platform} ${JSON.stringify(v)}`);
    for (const v of GOOD_ADDRESSES) {
      const c = browserCommand(v, platform)!;
      assert.ok(c, `${platform} ${v}`);
      assert.equal(c.args.at(-1), new URL(v).href); // the normalised address, last, on its own
      assert.ok(!/cmd(\.exe)?$/i.test(c.file), c.file);
    }
  }
  const win = browserCommand('https://app.scrutifai.com/device?user_code=ABCD-EFGH', 'win32')!;
  assert.match(win.file, /rundll32\.exe$/i);
  assert.deepEqual(win.args, ['url.dll,FileProtocolHandler', 'https://app.scrutifai.com/device?user_code=ABCD-EFGH']);
  assert.deepEqual(browserCommand('http://localhost:5173', 'linux'), { file: 'xdg-open', args: ['http://localhost:5173/'] });
  assert.deepEqual(browserCommand('http://localhost:5173', 'darwin'), { file: 'open', args: ['http://localhost:5173/'] });
});

// Fix round 6, V-1: Windows looks for a bare program name in the current folder first, and ScrutifAI can be started in
// a folder someone else filled (a cloned project).
test('Windows\' own programs are started by their full path under a SystemRoot that is a full path on a drive', () => {
  assert.equal(system32('cmd.exe', { SystemRoot: 'D:\\WinNT' }), 'D:\\WinNT\\System32\\cmd.exe');
  assert.equal(system32('cmd.exe', { SYSTEMROOT: 'D:\\WinNT' }), 'D:\\WinNT\\System32\\cmd.exe'); // Windows does not mind the case of a name
  assert.equal(system32('icacls.exe', { windir: 'E:\\Win 11' }), 'E:\\Win 11\\System32\\icacls.exe');
  assert.equal(systemRoot({}), 'C:\\Windows');
  // not a full path on a drive, or with a sign cmd.exe reads: never used
  for (const bad of ['Windows', '.\\Windows', '..\\x', '.', '', 'C:Windows', 'C:', '\\Windows', '\\\\server\\share\\Windows', 'C:/Windows',
    'C:\\Win&dows', 'C:\\a"b', 'C:\\%TEMP%', 'C:\\a^b', 'C:\\a|b', 'C:\\a\nb']) {
    assert.equal(system32('cmd.exe', { SystemRoot: bad, windir: bad }), 'C:\\Windows\\System32\\cmd.exe', JSON.stringify(bad));
    assert.equal(browserCommand('http://localhost:5173', 'win32', { SystemRoot: bad })!.file, 'C:\\Windows\\System32\\rundll32.exe', JSON.stringify(bad));
  }
  // a bad SystemRoot does not hide a good windir
  assert.equal(systemRoot({ SystemRoot: 'Windows', windir: 'D:\\W' }), 'D:\\W');
  // the one start that goes through cmd.exe (a .cmd file that is not an npm shim): cmd.exe by its full path, whatever ComSpec says
  const comspec = process.env.ComSpec;
  process.env.ComSpec = 'cmd.exe';
  try {
    const s = spawnSpec('C:\\Tools\\other.cmd', ['run'], 'win32');
    assert.equal(s.file, system32('cmd.exe'));
    assert.ok(win32.isAbsolute(s.file) && /^[A-Za-z]:\\/.test(s.file), s.file);
  } finally { if (comspec === undefined) delete process.env.ComSpec; else process.env.ComSpec = comspec; }
});

test('a PATH entry that is not a full path is never searched: it would be the folder ScrutifAI was started in', () => {
  const ctx = tempCtx();
  const was = process.cwd();
  const name = process.platform === 'win32' ? 'npm.cmd' : 'npm';
  try {
    for (const d of [ctx.home, join(ctx.home, 'rel'), join(ctx.home, 'real')]) { mkdirSync(d, { recursive: true }); writeFileSync(join(d, name), '', { mode: 0o755 }); }
    process.chdir(ctx.home);
    const env = (...dirs: string[]) => ({ PATH: dirs.join(delimiter), PATHEXT: '.CMD' });
    assert.equal(whichOnPath('npm', env('.', 'rel', '')), null);
    assert.equal(whichOnPath('npm', env('.', 'rel', join(ctx.home, 'real'))), join(ctx.home, 'real', name));
  } finally { process.chdir(was); ctx.cleanup(); }
});

test('stopping an agent uses Windows\' own taskkill: a taskkill.exe in the folder ScrutifAI was started in is never started', { skip: process.platform !== 'win32' }, async () => {
  const ctx = tempCtx();
  const was = process.cwd();
  const options = process.env.NODE_OPTIONS;
  // Windows skips the current folder when this is set, and some shells set it (the one these tests were written in
  // does). A user's PC has it unset: the test runs as on a user's PC.
  const noCurrent = Object.keys(process.env).filter((k) => k.toLowerCase() === 'nodefaultcurrentdirectoryinexepath').map((k) => [k, process.env[k]!] as const);
  for (const [k] of noCurrent) delete process.env[k];
  const child = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], { stdio: 'ignore', windowsHide: true });
  try {
    const startedIn = join(ctx.home, 'cloned-project');
    plantProgram(startedIn, 'taskkill.exe'); // this Node under that name
    const planted = plantedEnv(join(ctx.home, 'planted'), ['taskkill.exe']);
    process.env.NODE_OPTIONS = planted.env.NODE_OPTIONS;
    process.chdir(startedIn);
    await until(() => child.pid !== undefined, 5000);
    killTree(child.pid!);
    assert.ok(await until(() => child.exitCode !== null || child.signalCode !== null, 10_000), 'the agent was not stopped');
    assert.equal(existsSync(planted.seen), false, 'the planted taskkill.exe ran');
  } finally {
    process.chdir(was);
    if (options === undefined) delete process.env.NODE_OPTIONS; else process.env.NODE_OPTIONS = options;
    for (const [k, v] of noCurrent) process.env[k] = v;
    child.kill();
    ctx.cleanup();
  }
});

test('an address that is refused is printed for the user to open, and nothing is started', () => {
  for (const platform of ['win32', 'linux'] as const) {
    const said: string[] = [];
    const started: unknown[] = [];
    const start = (file: string, args: string[]) => { started.push([file, args]); };
    for (const v of HOSTILE_ADDRESSES) openInBrowser(v, {}, platform, (l) => said.push(l), start);
    assert.deepEqual(started, []);
    assert.equal(said.length, HOSTILE_ADDRESSES.length);
    for (const l of said) {
      assert.match(l, /^Open this address in your browser: /);
      assert.ok(!/[\u0000-\u001f\u007f]/.test(l), JSON.stringify(l)); // nothing that could drive the terminal
    }
    assert.equal(said[0], 'Open this address in your browser: http://x/"&calc&"');
    // a plain address is started, and nothing is printed
    openInBrowser('http://127.0.0.1:8000/teams/t1', {}, platform, (l) => said.push(l), start);
    assert.equal(started.length, 1);
    assert.equal(said.length, HOSTILE_ADDRESSES.length);
    // SCRUTIFAI_NO_BROWSER=1 starts nothing
    openInBrowser('http://127.0.0.1:8000/teams/t1', { SCRUTIFAI_NO_BROWSER: '1' }, platform, (l) => said.push(l), start);
    assert.equal(started.length, 1);
  }
});

// ---- the spawn helper ----

const CMD_SHIM = (target: string) => '@ECHO off\r\nGOTO start\r\n:find_dp0\r\nSET dp0=%~dp0\r\nEXIT /b\r\n:start\r\nSETLOCAL\r\nCALL :find_dp0\r\n\r\n'
  + 'IF EXIST "%dp0%\\node.exe" (\r\n  SET "_prog=%dp0%\\node.exe"\r\n) ELSE (\r\n  SET "_prog=node"\r\n  SET PATHEXT=%PATHEXT:;.JS;=;%\r\n)\r\n\r\n'
  + `endLocal & goto #_undefined_# 2>NUL || title %COMSPEC% & "%_prog%"  "%dp0%\\${target}" %*\r\n`;
const EXE_SHIM = (target: string) => `@ECHO off\r\nGOTO start\r\n:find_dp0\r\nSET dp0=%~dp0\r\nEXIT /b\r\n:start\r\nSETLOCAL\r\nCALL :find_dp0\r\n"%dp0%\\${target}"   %*\r\n`;
const NPM_SHIM = ':: Created by npm, please don\'t edit manually.\r\n@ECHO OFF\r\n\r\nSETLOCAL\r\n\r\nSET "NODE_EXE=%~dp0\\node.exe"\r\nIF NOT EXIST "%NODE_EXE%" (\r\n  SET "NODE_EXE=node"\r\n)\r\n\r\n'
  + 'SET "NPM_PREFIX_JS=%~dp0\\node_modules\\npm\\bin\\npm-prefix.js"\r\nSET "NPM_CLI_JS=%~dp0\\node_modules\\npm\\bin\\npm-cli.js"\r\n'
  + 'FOR /F "delims=" %%F IN (\'CALL "%NODE_EXE%" "%NPM_PREFIX_JS%"\') DO (\r\n  SET "NPM_PREFIX_NPM_CLI_JS=%%F\\node_modules\\npm\\bin\\npm-cli.js"\r\n)\r\n'
  + 'IF EXIST "%NPM_PREFIX_NPM_CLI_JS%" (\r\n  SET "NPM_CLI_JS=%NPM_PREFIX_NPM_CLI_JS%"\r\n)\r\n\r\n"%NODE_EXE%" "%NPM_CLI_JS%" %*\r\n';
function put(path: string, content = '') { mkdirSync(dirname(path), { recursive: true }); writeFileSync(path, content); return path; }

test('a command shim on Windows is never run through cmd.exe: its real program is started with an argument list', () => {
  const ctx = tempCtx({ platform: 'win32' });
  try {
    const bin = join(ctx.home, 'agents', 'node_modules', '.bin');
    const js = put(join(ctx.home, 'agents', 'node_modules', 'opencode-ai', 'bin', 'opencode'), '#!/usr/bin/env node\n');
    const viaNode = put(join(bin, 'opencode.cmd'), CMD_SHIM('..\\opencode-ai\\bin\\opencode'));
    const exe = put(join(ctx.home, 'npm', 'node_modules', '@anthropic-ai', 'claude-code', 'bin', 'claude.exe'));
    const viaExe = put(join(ctx.home, 'npm', 'claude.cmd'), EXE_SHIM('node_modules\\@anthropic-ai\\claude-code\\bin\\claude.exe'));
    const npmJs = put(join(ctx.home, 'nodejs', 'node_modules', 'npm', 'bin', 'npm-cli.js'));
    const npm = put(join(ctx.home, 'nodejs', 'npm.cmd'), NPM_SHIM);
    assert.deepEqual(shimTarget(viaNode), { file: process.execPath, args: [js] });
    assert.deepEqual(shimTarget(viaExe), { file: exe, args: [] });
    assert.deepEqual(shimTarget(npm), { file: process.execPath, args: [npmJs] });
    const hostile = ['run', '--model', 'openrouter/x"&echo>INJECTED.txt&"', 'Read(//c/a b/**)', '%PATH%'];
    assert.deepEqual(spawnSpec(viaNode, hostile, 'win32'), { file: process.execPath, args: [js, ...hostile], verbatim: false });
    assert.deepEqual(spawnSpec(viaExe, hostile, 'win32'), { file: exe, args: hostile, verbatim: false });
    // a tool's own JavaScript entry (from its package.json) runs under this Node on every system, arguments as a list
    for (const platform of ['win32', 'linux'] as const) {
      assert.deepEqual(spawnSpec('/x/node_modules/@openai/codex/bin/codex.js', hostile, platform),
        { file: process.execPath, args: ['/x/node_modules/@openai/codex/bin/codex.js', ...hostile], verbatim: false });
    }
    // a shim whose program is missing, or that is no npm shim, is not resolved
    assert.equal(shimTarget(put(join(bin, 'gone.cmd'), CMD_SHIM('..\\gone\\cli.js'))), null);
    assert.equal(shimTarget(put(join(bin, 'other.cmd'), '@echo off\r\necho hi %*\r\n')), null);
    assert.equal(shimTarget(put(join(bin, 'sh.cmd'), CMD_SHIM('..\\x\\run.sh').replace(/_prog=node"/, '_prog=sh"').replace('%dp0%\\node.exe"\r\n)', '%dp0%\\sh.exe"\r\n)'))), null);
    assert.equal(shimTarget(join(bin, 'missing.cmd')), null);
  } finally { ctx.cleanup(); }
});

test('a .cmd that must go through cmd.exe takes only plain arguments: every hostile value makes the spawn helper throw', () => {
  const ctx = tempCtx({ platform: 'win32' });
  try {
    const file = put(join(ctx.home, 'bin', 'tool.cmd'), '@echo off\r\necho ran %*\r\n');
    for (const v of HOSTILE.filter((x) => x === '' || /["&|<>^%!\s]/.test(x))) {
      assert.throws(() => spawnSpec(file, ['run', '--model', v], 'win32'), /cannot start this tool safely/, JSON.stringify(v));
    }
    assert.throws(() => spawnSpec(join(ctx.home, 'a&b', 'tool.cmd'), ['run'], 'win32'), /cannot start this tool safely/);
    const ok = spawnSpec(file, ['run', '--model', 'openrouter/qwen/qwen3-coder'], 'win32');
    assert.equal(ok.verbatim, true);
    assert.deepEqual(ok.args.slice(0, 3), ['/d', '/s', '/c']);
    assert.equal(ok.args[3], `"${/\s/.test(file) ? `"${file}"` : file} run --model openrouter/qwen/qwen3-coder"`);
    // off Windows there is no cmd.exe: the argument list goes to the program as it is
    assert.deepEqual(spawnSpec('/x/tool', ['--model', 'a"&b'], 'linux'), { file: '/x/tool', args: ['--model', 'a"&b'], verbatim: false });
  } finally { ctx.cleanup(); }
});

test('the reviewer\'s injection through spawnAgent: no model text runs a command on Windows', { skip: process.platform !== 'win32' }, async () => {
  const ctx = tempCtx({ platform: 'win32', env: { ...process.env } as Record<string, string> });
  try {
    const cwd = join(ctx.home, 'cwd');
    mkdirSync(cwd, { recursive: true });
    const io = { prompt: put(join(ctx.home, 'prompt.md'), 'hello'), log: join(ctx.home, 'log.txt'), err: join(ctx.home, 'err.txt') };
    // a tool that can only be started through its .cmd
    const plain = put(join(ctx.home, 'bin', 'opencode.cmd'), '@echo off\r\necho ran %*\r\n');
    // and one installed by npm, whose shim runs a JavaScript file
    const js = put(join(ctx.home, 'agents', 'node_modules', 'opencode-ai', 'bin', 'opencode'),
      '#!/usr/bin/env node\nrequire("node:fs").writeFileSync("ARGS.json", JSON.stringify(process.argv.slice(2)));\n');
    const shim = put(join(ctx.home, 'agents', 'node_modules', '.bin', 'opencode.cmd'), CMD_SHIM('..\\opencode-ai\\bin\\opencode'));
    for (const model of ['openrouter/x"&echo>INJECTED.txt&"', 'claude-opus-5-5"&echo>INJECTED2.txt&rem']) {
      const args = ['run', '--format', 'json', '--model', model];
      // through cmd.exe: refused before anything starts
      let child: ReturnType<typeof spawn> | undefined;
      try { child = spawnAgent(ctx, { file: plain, args, env: {}, cwd, files: [] }, false, io); } catch { /* refused: what we want */ }
      if (child) await new Promise((r) => child!.on('exit', r));
      assert.equal(child, undefined, 'the spawn helper must refuse this');
      // through the real program: the text arrives as one argument and runs nothing
      const real = spawnAgent(ctx, { file: shim, args, env: {}, cwd, files: [] }, false, io);
      await new Promise((r) => real.on('exit', r));
      assert.deepEqual(JSON.parse(readFileSync(join(cwd, 'ARGS.json'), 'utf8')), args);
      assert.ok(!existsSync(join(cwd, 'INJECTED.txt')) && !existsSync(join(cwd, 'INJECTED2.txt')), 'a command from the model text ran');
    }
  } finally { ctx.cleanup(); }
});

test('the reviewer\'s injection through start_team with a real tool: refused, no agent starts, no file appears', { skip: process.platform !== 'win32' }, async () => {
  const api: MockApi = await startMockApi();
  const ctx = tempCtx({ platform: 'win32', env: { ...process.env, SCRUTIFAI_FAKE_HARNESS: '' } as Record<string, string> });
  const ac = new AbortController();
  const helper = runHelper(ctx, { api: api.url, token: MOCK_LOCAL_TOKEN, signal: ac.signal, pollMs: 5, deps: { teamPollMs: 20 } });
  try {
    // opencode in ScrutifAI's own folder at the pinned version, whose entry is a .cmd that is no npm shim (the worst
    // case: the only way to start it is through cmd.exe)
    put(join(agentsDir(ctx), 'node_modules', 'opencode-ai', 'package.json'), JSON.stringify({ name: 'opencode-ai', version: '1.19.5', bin: { opencode: 'bin/opencode.cmd' } }));
    put(join(agentsDir(ctx), 'node_modules', 'opencode-ai', 'bin', 'opencode.cmd'), '@echo off\r\necho ran %*\r\n');
    markInstalled(ctx, 'opencode'); // an install that finished
    assert.match(opencode.detect(ctx) ?? '', /opencode\.cmd$/);
    // the saved model is the hostile text itself, as an older version would have saved it
    put(keysPath(ctx), JSON.stringify({ providers: { openrouter: { apiKey: 'k', models: ['x"&echo>INJECTED.txt&"', 'fine'] } } }));
    const id = askHelper(api, 'start_team', { task: 'T', members: [{ label: 'Lead', tool: 'opencode', model: 'openrouter/x"&echo>INJECTED.txt&"' }] });
    const done = await waitFor(() => api.state.local.reports.get(id)?.done);
    assert.equal(done.ok, false);
    assert.match(done.message, /That model name cannot be used/);
    // the same text with nothing a pattern refuses, but not a saved model: refused too
    const other = askHelper(api, 'start_team', { task: 'T', members: [{ label: 'Lead', tool: 'opencode', model: 'openrouter/not-saved' }] });
    assert.match((await waitFor(() => api.state.local.reports.get(other)?.done)).message, /does not have the model openrouter\/not-saved/);
    await new Promise((r) => setTimeout(r, 300));
    assert.equal(api.requests.filter((r) => r.path === '/teams').length, 0);
    const found = (dir: string): boolean => readdirSync(dir, { withFileTypes: true })
      .some((e) => (e.isDirectory() ? found(join(dir, e.name)) : e.name === 'INJECTED.txt'));
    assert.ok(!found(dirname(ctx.home)) && !existsSync(join(process.cwd(), 'INJECTED.txt')), 'a command from the model text ran');
  } finally { ac.abort(); await helper; ctx.cleanup(); await api.close(); }
});

// ---- RR-7: a call to the server has a time limit of its own ---------------------------------------------------------

test('a server that never answers ends the call after the time limit, with a plain message', async () => {
  const { createServer } = await import('node:http');
  const { apiClient, ApiError, API_TIMEOUT_MS } = await import('../src/api.ts');
  assert.equal(API_TIMEOUT_MS, 120_000);
  const server = createServer(() => { /* never answers */ });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
  try {
    const t0 = Date.now();
    await assert.rejects(apiClient(base, 'scr_x', undefined, 150).post('/local/helper/abc/token'), (e: unknown) => {
      assert.ok(e instanceof ApiError);
      assert.equal(e.status, 0);
      assert.equal(e.message, `ScrutifAI at ${base} did not answer in time. Try again.`);
      return true;
    });
    assert.ok(Date.now() - t0 < 5000);
  } finally { server.closeAllConnections(); server.close(); }
});
