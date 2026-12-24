// `connect` with two places: one MCP entry each, "scrutifai" for this PC and "scrutifai-cloud" for ScrutifAI's servers.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { placeServers, runConnect } from '../src/connect/index.ts';
import { CLOUD_SERVER, SERVER } from '../src/connect/targets.ts';
import { savePlace } from '../src/config.ts';
import { main } from '../src/index.ts';
import { claude } from '../src/harnesses/claude.ts';
import { codex } from '../src/harnesses/codex.ts';
import type { MemberSetup } from '../src/harnesses/index.ts';
import { tempCtx, type TestCtx } from './helpers.ts';

const L_URL = 'http://localhost:8080/mcp';
const C_URL = 'https://cloud.test/mcp';
const L_TOKEN = 'scr_local_secret_1234567890';
const C_TOKEN = 'scr_cloud_secret_0987654321';

function put(path: string, text: string) { mkdirSync(dirname(path), { recursive: true }); writeFileSync(path, text); }
const read = (p: string) => readFileSync(p, 'utf8');
const json = (p: string) => JSON.parse(read(p));
function integrations(ctx: TestCtx): string {
  const root = join(ctx.home, '..', 'pkg-integrations');
  put(join(root, 'claude-code-plugin', 'skills', 'scrutifai-computers', 'SKILL.md'), '---\nname: scrutifai-computers\n---\n');
  put(join(root, 'codex', 'scrutifai', 'SKILL.md'), '---\nname: scrutifai\n---\n');
  put(join(root, 'gemini', 'gemini-extension.json'), '{"name":"scrutifai","mcpServers":{"scrutifai":{"url":"https://app.scrutifai.com/mcp","type":"http"}}}');
  put(join(root, 'gemini', 'GEMINI.md'), '# ScrutifAI\n');
  return root;
}
const two = (ctx: TestCtx, extra: object = {}) => ({
  servers: [{ name: SERVER, url: L_URL, token: L_TOKEN, place: 'local' as const }, { name: CLOUD_SERVER, url: C_URL, token: C_TOKEN, place: 'cloud' as const }],
  integrationsDir: integrations(ctx), dryRun: false, withToken: false, ...extra,
});

test('the two entry names', () => {
  assert.equal(SERVER, 'scrutifai');
  assert.equal(CLOUD_SERVER, 'scrutifai-cloud');
});

test('Cursor: both entries in one file, other servers kept, the backup is the file as it was', async () => {
  const ctx = tempCtx();
  const p = join(ctx.home, '.cursor', 'mcp.json');
  const old = JSON.stringify({ mcpServers: { other: { command: 'x' } } });
  put(p, old);
  try {
    await runConnect(ctx, two(ctx));
    assert.deepEqual(json(p).mcpServers, {
      other: { command: 'x' },
      scrutifai: { url: L_URL, headers: { Authorization: `Bearer ${L_TOKEN}` } },
      'scrutifai-cloud': { url: C_URL, headers: { Authorization: `Bearer ${C_TOKEN}` } },
    });
    assert.equal(read(p + '.scrutifai-bak'), old);
    assert.equal(ctx.lines.filter((l) => l.includes('updated') && l.includes('mcp.json')).length, 1, 'the file is written once');
  } finally { ctx.cleanup(); }
});

test('Claude Code: one mcp add for each entry, the skills copied once', async () => {
  const ctx = tempCtx({ onPath: ['claude'] });
  try {
    await runConnect(ctx, two(ctx));
    const adds = ctx.ran.filter((x) => x.args.includes('add')).map((x) => x.args);
    assert.deepEqual(adds, [
      ['mcp', 'add', '--transport', 'http', '--scope', 'user', 'scrutifai', L_URL],
      ['mcp', 'add', '--transport', 'http', '--scope', 'user', 'scrutifai-cloud', C_URL],
    ]);
    assert.deepEqual(ctx.ran.filter((x) => x.args.includes('remove')).map((x) => x.args[2]), ['scrutifai', 'scrutifai-cloud']);
    assert.equal(ctx.lines.filter((l) => l.includes('added skill scrutifai-computers')).length, 1);
    assert.ok(ctx.lines.some((l) => l.includes('pick scrutifai-cloud')));
  } finally { ctx.cleanup(); }
});

test('Claude Code with --with-token: each entry gets its own token, neither is printed', async () => {
  const ctx = tempCtx({ onPath: ['claude'] });
  try {
    await runConnect(ctx, two(ctx, { withToken: true }));
    const adds = ctx.ran.filter((x) => x.args.includes('add')).map((x) => x.args.slice(-1)[0]);
    assert.deepEqual(adds, [`Authorization: Bearer ${L_TOKEN}`, `Authorization: Bearer ${C_TOKEN}`]);
    const out = ctx.lines.join('\n');
    assert.ok(!out.includes(L_TOKEN) && !out.includes(C_TOKEN));
  } finally { ctx.cleanup(); }
});

test('Codex: a table for each entry; other tables kept', async () => {
  const ctx = tempCtx();
  const p = join(ctx.home, '.codex', 'config.toml');
  put(p, 'model = "o3"\n\n[mcp_servers.scrutifai]\nurl = "https://old.example/mcp"\n');
  try {
    await runConnect(ctx, two(ctx));
    assert.equal(read(p), `model = "o3"\n\n[mcp_servers.scrutifai]\nurl = "${L_URL}"\n\n[mcp_servers.scrutifai-cloud]\nurl = "${C_URL}"\n`);
    assert.equal(read(p + '.scrutifai-bak'), 'model = "o3"\n\n[mcp_servers.scrutifai]\nurl = "https://old.example/mcp"\n');
    assert.ok(ctx.lines.some((l) => l.includes('codex mcp login scrutifai-cloud')));
  } finally { ctx.cleanup(); }
});

test('Gemini CLI: both entries in settings.json; the extension copy names this PC and is offered once', async () => {
  const ctx = tempCtx();
  const p = join(ctx.home, '.gemini', 'settings.json');
  put(p, JSON.stringify({ theme: 'x' }));
  try {
    await runConnect(ctx, two(ctx));
    const s = json(p);
    assert.equal(s.theme, 'x');
    assert.deepEqual(s.mcpServers, {
      scrutifai: { httpUrl: L_URL, headers: { Authorization: `Bearer ${L_TOKEN}` } },
      'scrutifai-cloud': { httpUrl: C_URL, headers: { Authorization: `Bearer ${C_TOKEN}` } },
    });
    const staged = join(ctx.home, '.scrutifai', 'gemini-extension', 'gemini-extension.json');
    assert.deepEqual(json(staged).mcpServers.scrutifai, { url: L_URL, type: 'http' });
    assert.equal(ctx.lines.filter((l) => l.includes('gemini extensions install')).length, 1);
  } finally { ctx.cleanup(); }
});

test('Claude Desktop and Windsurf: both entries', async () => {
  const ctx = tempCtx();
  const desktop = join(ctx.appData, 'Claude', 'claude_desktop_config.json');
  put(desktop, '{}');
  const windsurf = join(ctx.home, '.codeium', 'windsurf', 'mcp_config.json');
  mkdirSync(dirname(windsurf), { recursive: true });
  try {
    await runConnect(ctx, two(ctx));
    assert.deepEqual(Object.keys(json(desktop).mcpServers), ['scrutifai', 'scrutifai-cloud']);
    assert.equal(json(desktop).mcpServers['scrutifai-cloud'].args[2], C_URL);
    assert.deepEqual(json(desktop).mcpServers['scrutifai-cloud'].env, { AUTH_HEADER: `Bearer ${C_TOKEN}` });
    assert.deepEqual(json(windsurf).mcpServers, {
      scrutifai: { serverUrl: L_URL, headers: { Authorization: `Bearer ${L_TOKEN}` } },
      'scrutifai-cloud': { serverUrl: C_URL, headers: { Authorization: `Bearer ${C_TOKEN}` } },
    });
  } finally { ctx.cleanup(); }
});

test('VS Code: one --add-mcp for each entry', async () => {
  const ctx = tempCtx({ onPath: ['code'] });
  // as VS Code does: each entry goes into the user's mcp.json. This one loses the second entry.
  const file = join(ctx.appData, 'Code', 'User', 'mcp.json');
  const run = ctx.run;
  ctx.run = async (f, args, o) => {
    const { name, ...entry } = JSON.parse(args[1]);
    if (name === 'scrutifai') { mkdirSync(join(ctx.appData, 'Code', 'User'), { recursive: true }); writeFileSync(file, JSON.stringify({ servers: { [name]: entry } })); }
    return run(f, args, o);
  };
  try {
    const r = await runConnect(ctx, two(ctx, { tool: 'vscode', verifyWaitMs: 0 }));
    assert.deepEqual(r, [{ id: 'vscode', name: 'VS Code', ok: true, manual: true, changed: true }]);
    const text = ctx.lines.join('\n');
    assert.match(text, /add the scrutifai server to your VS Code profile/);
    assert.match(text, /do this yourself: VS Code did not save the scrutifai-cloud server\./);
    assert.deepEqual(ctx.ran.map((r) => JSON.parse(r.args[1])), [
      { name: 'scrutifai', type: 'http', url: L_URL }, { name: 'scrutifai-cloud', type: 'http', url: C_URL },
    ]);
  } finally { ctx.cleanup(); }
});

test('opencode: the printed block names both entries', async () => {
  const ctx = tempCtx();
  mkdirSync(join(ctx.home, '.config', 'opencode'), { recursive: true });
  try {
    await runConnect(ctx, two(ctx));
    const out = ctx.lines.join('\n');
    assert.match(out, /"scrutifai": \{\s+"type": "remote",\s+"url": "http:\/\/localhost:8080\/mcp"/);
    assert.match(out, /"scrutifai-cloud": \{\s+"type": "remote",\s+"url": "https:\/\/cloud\.test\/mcp"/);
  } finally { ctx.cleanup(); }
});

test('--dry-run with two entries writes nothing and prints neither token', async () => {
  const ctx = tempCtx({ onPath: ['claude'] });
  const p = join(ctx.home, '.cursor', 'mcp.json');
  put(p, '{}');
  try {
    await runConnect(ctx, two(ctx, { dryRun: true, withToken: true }));
    assert.equal(read(p), '{}');
    assert.equal(ctx.ran.length, 0);
    const out = ctx.lines.join('\n');
    assert.match(out, /scrutifai-cloud/);
    assert.ok(!out.includes(L_TOKEN) && !out.includes(C_TOKEN));
  } finally { ctx.cleanup(); }
});

test('this PC has no token: a tool that needs one gets the cloud entry and a plain step for this PC', async () => {
  const ctx = tempCtx();
  const p = join(ctx.home, '.cursor', 'mcp.json');
  put(p, '{}');
  try {
    const opts = two(ctx);
    delete (opts.servers[0] as { token?: string }).token;
    const r = await runConnect(ctx, opts);
    assert.deepEqual(json(p).mcpServers, { 'scrutifai-cloud': { url: C_URL, headers: { Authorization: `Bearer ${C_TOKEN}` } } });
    assert.equal(r[0].manual, true);
    assert.ok(ctx.lines.some((l) => /needs a token/.test(l) && /this PC/.test(l)));
  } finally { ctx.cleanup(); }
});

test('no tools found: the addresses of both entries are printed', async () => {
  const ctx = tempCtx();
  try {
    await runConnect(ctx, two(ctx));
    const out = ctx.lines.join('\n');
    assert.ok(out.includes(L_URL) && out.includes(C_URL));
  } finally { ctx.cleanup(); }
});

test('placeServers: one entry for each place the user has', () => {
  const ctx = tempCtx();
  try {
    // only the servers (today's users): the one entry keeps the name scrutifai
    savePlace(ctx, 'cloud', { api: 'https://cloud.test', web: 'https://cloud.test', token: C_TOKEN });
    assert.deepEqual(placeServers(ctx), [{ name: 'scrutifai', url: C_URL, token: C_TOKEN, place: 'cloud' }]);
    // this PC and the servers. This PC's saved token goes into every tool (no second sign-in); the servers' does not
    savePlace(ctx, 'local', { api: 'http://localhost:8000', web: 'http://localhost:8080', token: L_TOKEN });
    assert.deepEqual(placeServers(ctx), [
      { name: 'scrutifai', url: L_URL, token: L_TOKEN, place: 'local', withToken: true },
      { name: 'scrutifai-cloud', url: C_URL, token: C_TOKEN, place: 'cloud' },
    ]);
    // this PC only: not signed in to the servers
    savePlace(ctx, 'cloud', { api: 'https://cloud.test', web: 'https://cloud.test' });
    assert.deepEqual(placeServers(ctx), [{ name: 'scrutifai', url: L_URL, token: L_TOKEN, place: 'local', withToken: true }]);
    // this PC before its helper saved a token: as before, the tools sign in themselves
    savePlace(ctx, 'local', { api: 'http://localhost:8000', web: 'http://localhost:8080' });
    assert.deepEqual(placeServers(ctx), [{ name: 'scrutifai', url: L_URL, place: 'local' }]);
  } finally { ctx.cleanup(); }
});

test('connect command: this PC without a token and the servers signed in: both entries, no sign-in started', async () => {
  const ctx = tempCtx({ onPath: ['claude'] });
  try {
    savePlace(ctx, 'local', { api: 'http://localhost:8000', web: 'http://localhost:8080' });
    savePlace(ctx, 'cloud', { api: 'http://127.0.0.1:9', web: 'https://cloud.test', token: C_TOKEN });
    assert.equal(await main(['connect'], ctx), 0);
    const adds = ctx.ran.filter((x) => x.args.includes('add')).map((x) => x.args.slice(-2));
    assert.deepEqual(adds, [['scrutifai', L_URL], ['scrutifai-cloud', C_URL]]);
    // no sign-in page: the one thing opened is the app of this PC, at the end
    assert.deepEqual(ctx.opened, ['http://localhost:8080']);
    assert.ok(ctx.lines.some((l) => /scrutifai-cloud/.test(l) && /ScrutifAI's servers/.test(l)), 'the last lines say which name is which');
  } finally { ctx.cleanup(); }
});

test('connect command: this PC only: one entry, no sign-in started, and a line on how to get more computers', async () => {
  const ctx = tempCtx({ onPath: ['claude'] });
  try {
    savePlace(ctx, 'local', { api: 'http://localhost:8000', web: 'http://localhost:8080' });
    savePlace(ctx, 'cloud', { api: 'http://127.0.0.1:9', web: 'https://cloud.test' });
    assert.equal(await main(['connect', '--details'], ctx), 0);
    assert.deepEqual(ctx.ran.filter((x) => x.args.includes('add')).map((x) => x.args.slice(-2)), [['scrutifai', L_URL]]);
    assert.deepEqual(ctx.opened, ['http://localhost:8080']);
    assert.ok(ctx.lines.some((l) => /more computers/i.test(l) && /scrutifai login/.test(l)));
  } finally { ctx.cleanup(); }
});

test("a team member's agent cannot use the owner's own entries, scrutifai-cloud included", () => {
  const ctx = tempCtx();
  try {
    put(join(ctx.home, '.codex', 'config.toml'), '[mcp_servers.scrutifai]\nurl = "x"\n\n[mcp_servers.scrutifai-cloud]\nurl = "y"\n');
    const m: MemberSetup = { label: 'W1', runId: 'r1', mcpUrl: L_URL, token: 't', model: 'claude-sonnet-5-5',
      privDir: join(ctx.home, '.scrutifai', 'teams', 't1'), workDir: ctx.cwd, outDir: join(ctx.cwd, 'out'), denyDirs: [] };
    const c = claude.plan(ctx, 'claude.exe', m);
    const off = c.args.slice(c.args.indexOf('--disallowedTools'));
    assert.ok(off.includes('mcp__scrutifai-cloud'));
    const x = codex.plan(ctx, 'codex.exe', m);
    assert.ok(x.args.includes('mcp_servers.scrutifai-cloud.enabled=false'));
  } finally { ctx.cleanup(); }
});

// Fix round 1, M5: one place's entry on its own, so the entry for this PC is not written again.
test('connect --place cloud writes only scrutifai-cloud, and connect --place local only scrutifai', async () => {
  const ctx = tempCtx({ onPath: ['claude'] });
  try {
    savePlace(ctx, 'local', { api: 'http://localhost:8000', web: 'http://localhost:8080' });
    savePlace(ctx, 'cloud', { api: 'http://127.0.0.1:9', web: 'https://cloud.test', token: C_TOKEN });
    assert.equal(await main(['connect', '--place', 'cloud'], ctx), 0);
    assert.deepEqual(ctx.ran.map((x) => x.args.slice(0, 2).join(' ') + ' ' + x.args.find((a) => a.startsWith('scrutifai'))),
      ['mcp remove scrutifai-cloud', 'mcp add scrutifai-cloud']);
    ctx.ran.length = 0;
    assert.equal(await main(['connect', '--place', 'local'], ctx), 0);
    assert.deepEqual(ctx.ran.map((x) => x.args.slice(0, 2).join(' ') + ' ' + x.args.find((a) => a.startsWith('scrutifai'))),
      ['mcp remove scrutifai', 'mcp add scrutifai']);
    // each opens the app of the place it was for, and no sign-in page
    assert.deepEqual(ctx.opened, ['https://cloud.test', 'http://localhost:8080']);
  } finally { ctx.cleanup(); }
});

test('connect --place local before ScrutifAI runs on this PC fails with what to run', async () => {
  const ctx = tempCtx({ onPath: ['claude'] });
  try {
    savePlace(ctx, 'cloud', { api: 'http://127.0.0.1:9', web: 'https://cloud.test', token: C_TOKEN });
    assert.equal(await main(['connect', '--place', 'local'], ctx), 1);
    assert.ok(ctx.lines.some((l) => /scrutifai start/.test(l)));
    assert.equal(ctx.ran.length, 0);
  } finally { ctx.cleanup(); }
});

test('the advice after this-PC-only connect names connect --place cloud', async () => {
  const ctx = tempCtx({ onPath: ['claude'] });
  try {
    savePlace(ctx, 'local', { api: 'http://localhost:8000', web: 'http://localhost:8080' });
    assert.equal(await main(['connect', '--details'], ctx), 0);
    assert.ok(ctx.lines.some((l) => /scrutifai login/.test(l) && /connect --place cloud/.test(l)));
  } finally { ctx.cleanup(); }
});

// Review test T4: running connect again changes nothing more.
test('a second connect with both entries leaves one of each and the same files', async () => {
  const ctx = tempCtx();
  const cursor = join(ctx.home, '.cursor', 'mcp.json');
  const codexToml = join(ctx.home, '.codex', 'config.toml');
  put(cursor, '{}');
  put(codexToml, 'model = "o3"\n');
  try {
    await runConnect(ctx, two(ctx));
    const first = { cursor: read(cursor), codex: read(codexToml) };
    await runConnect(ctx, two(ctx));
    assert.equal(read(cursor), first.cursor);
    assert.equal(read(codexToml), first.codex);
    assert.equal((first.codex.match(/\[mcp_servers\.scrutifai\]/g) ?? []).length, 1);
    assert.equal((first.codex.match(/\[mcp_servers\.scrutifai-cloud\]/g) ?? []).length, 1);
  } finally { ctx.cleanup(); }
});
