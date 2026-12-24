import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { main } from '../src/index.ts';
import { loadConfig, saveConfig } from '../src/config.ts';
import { startMockApi, MOCK_TOKEN } from './mock-api.ts';
import { tempCtx } from './helpers.ts';

test('--help lists every command', async () => {
  const ctx = tempCtx();
  try {
    assert.equal(await main(['--help'], ctx), 0);
    const out = ctx.lines.join('\n');
    for (const c of ['login', 'logout', 'connect', 'team', 'worker', 'status', 'stop']) assert.match(out, new RegExp(`\\b${c}\\b`));
  } finally { ctx.cleanup(); }
});

test('an unknown command fails with help', async () => {
  const ctx = tempCtx();
  try {
    assert.equal(await main(['frobnicate'], ctx), 2);
    assert.ok(ctx.lines.some((l) => /unknown command/.test(l)));
  } finally { ctx.cleanup(); }
});

test('no arguments: signs in (device flow) when needed, then connects the tools found', async () => {
  const api = await startMockApi();
  const ctx = tempCtx({ env: { SCRUTIFAI_API: api.url } });
  api.state.pendingPolls = 0;
  mkdirSync(join(ctx.home, '.cursor'), { recursive: true });
  try {
    assert.equal(await main([], ctx), 0);
    assert.equal(loadConfig(ctx).token, MOCK_TOKEN);
    assert.ok(ctx.lines.some((l) => /^  Cursor +added$/.test(l)), ctx.lines.join('\n'));
    assert.ok(readFileSync(join(ctx.home, '.cursor', 'mcp.json'), 'utf8').includes(MOCK_TOKEN));
    // the file's path is in the full lines only
    assert.ok(!ctx.lines.some((l) => l.includes('.cursor')));
  } finally { ctx.cleanup(); await api.close(); }
});

test('connect --dry-run with no sign-in does not start sign-in', async () => {
  const ctx = tempCtx({ env: { SCRUTIFAI_API: 'http://127.0.0.1:9' } });
  mkdirSync(join(ctx.home, '.cursor'), { recursive: true });
  try {
    assert.equal(await main(['connect', '--dry-run', '--tool', 'cursor'], ctx), 0);
    assert.ok(ctx.lines.some((l) => /Sign in first/.test(l)));
  } finally { ctx.cleanup(); }
});

test('status: signed in, live teams with their watch links', async () => {
  const api = await startMockApi();
  const ctx = tempCtx({ env: { SCRUTIFAI_API: api.url } });
  saveConfig(ctx, { api: api.url, web: 'http://web.test', token: MOCK_TOKEN });
  try {
    await fetch(`${api.url}/teams`, { method: 'POST', headers: { authorization: `Bearer ${MOCK_TOKEN}`, 'content-type': 'application/json' },
      body: JSON.stringify({ name: 'Grants', workers: 0 }) });
    assert.equal(await main(['status'], ctx), 0);
    const out = ctx.lines.join('\n');
    assert.match(out, /Signed in/);
    assert.match(out, /Grants.*http:\/\/web\.test\/teams\//);
    assert.ok(!out.includes(MOCK_TOKEN));
  } finally { ctx.cleanup(); await api.close(); }
});

test('logout removes the token', async () => {
  const ctx = tempCtx();
  saveConfig(ctx, { api: 'http://a', web: 'http://w', token: 'scr_x' });
  try {
    assert.equal(await main(['logout'], ctx), 0);
    assert.equal(loadConfig(ctx).token, undefined);
  } finally { ctx.cleanup(); }
});

test('team without a task fails plainly', async () => {
  const ctx = tempCtx({ env: { SCRUTIFAI_FAKE_HARNESS: '1' } });
  saveConfig(ctx, { api: 'http://127.0.0.1:9', web: 'http://w', token: 'scr_x' });
  try {
    assert.equal(await main(['team'], ctx), 1);
    assert.ok(ctx.lines.some((l) => /give the task/.test(l)));
  } finally { ctx.cleanup(); }
});

test('the package carries what connect installs: the integrations (skills, plugin, Gemini extension) and the team prompts', async () => {
  const { execFileSync } = await import('node:child_process');
  const { fileURLToPath } = await import('node:url');
  const cli = fileURLToPath(new URL('..', import.meta.url));
  // npm test copies the assets first (scripts/copy-assets.mjs); --ignore-scripts skips the build, which this does not need
  const out = execFileSync('npm', ['pack', '--dry-run', '--json', '--ignore-scripts'], { cwd: cli, encoding: 'utf8', shell: true });
  const files = (JSON.parse(out)[0].files as { path: string }[]).map((f) => f.path.replace(/\\/g, '/'));
  for (const f of [
    'integrations/claude-code-plugin/.mcp.json',
    'integrations/claude-code-plugin/.claude-plugin/plugin.json',
    'integrations/claude-code-plugin/skills/scrutifai-computers/SKILL.md',
    'integrations/claude-code-plugin/skills/scrutifai-team/SKILL.md',
    'integrations/codex/scrutifai/SKILL.md',
    'integrations/gemini/gemini-extension.json',
    'integrations/gemini/GEMINI.md',
    'prompts/lead.md',
    'prompts/worker.md',
  ]) assert.ok(files.includes(f), f);
});

// Fix round 8, H-4 and H-7: the package says the Node version its code needs, and a test that hangs fails the test
// command after a time limit (a launcher test that hung kept the whole run open for 8 minutes).
test('the package: the Node version the code needs, and a test command with a time limit', () => {
  const root = join(import.meta.dirname, '..');
  const pkg = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8'));
  // AbortSignal.any (agents/tools.ts) came with Node 20.3. Nothing else in src is newer than Node 20.0.
  assert.equal(pkg.engines.node, '>=20.3');
  const src = (dir: string): string[] => readdirSync(dir, { withFileTypes: true }).flatMap((d) => (d.isDirectory() ? src(join(dir, d.name)) : d.name.endsWith('.ts') ? [join(dir, d.name)] : []));
  const text = src(join(root, 'src')).map((f) => readFileSync(f, 'utf8')).join('\n');
  // newer than what `engines` promises: each of these would need a higher number there
  for (const api of ['import.meta.dirname', 'import.meta.filename', 'Promise.withResolvers', 'Array.fromAsync', 'Object.groupBy', 'styleText', 'globSync(', 'loadEnvFile', 'getBuiltinModule', 'Symbol.dispose', 'Symbol.asyncDispose']) {
    assert.ok(!text.includes(api), `${api} needs a newer Node than ${pkg.engines.node}`);
  }
  const limit = /--test-timeout=(\d+)/.exec(pkg.scripts.test);
  assert.ok(limit, 'the test command has no time limit');
  assert.ok(Number(limit[1]) >= 120_000 && Number(limit[1]) <= 300_000, 'room for the slowest real test, and an end for one that hangs');
  assert.match(pkg.scripts.test, /--test-force-exit/);
});
