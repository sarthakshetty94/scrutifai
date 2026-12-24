// `scrutifai connect` as a person sees it (E3): one line a tool, then what to do next, then the app opens. --details
// and --dry-run keep the full lines. Temp homes and stand-in commands only: no real tool's settings are touched and no
// real browser is started.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { savePlace } from '../src/config.ts';
import { runConnect } from '../src/connect/index.ts';
import { FIRST_ASK, main } from '../src/index.ts';
import { signInCode } from '../src/local.ts';
import { tempCtx, type TestCtx } from './helpers.ts';

const DEAD = 'http://127.0.0.1:9'; // nothing listens there
const C_TOKEN = 'scr_cloud_secret_0987654321';
const L_TOKEN = 'scr_local_secret_1234567890';
const has = (ctx: TestCtx, ...folder: string[]) => mkdirSync(join(ctx.home, ...folder), { recursive: true });
const text = (ctx: TestCtx) => ctx.lines.join('\n');
const WHAT_NOW = (first: string, web: string) => ['What now:', `  1. ${first}`,
  '  2. Type: Use ScrutifAI to make a spreadsheet of the 10 largest countries.', `  3. Watch the computers work: ${web}`];
const ONE_OF = 'Open one of these tools. If it was open already, close it and open it again.';

test('the words a new user types first', () => {
  assert.equal(FIRST_ASK, 'Use ScrutifAI to make a spreadsheet of the 10 largest countries.');
});

test('connect, the servers only: one line a tool, the one step left, what to do next, and nothing about files', async () => {
  const ctx = tempCtx({ onPath: ['claude'] });
  try {
    savePlace(ctx, 'cloud', { api: DEAD, web: 'https://cloud.test', token: C_TOKEN });
    has(ctx, '.codex'); has(ctx, '.cursor'); has(ctx, '.config', 'opencode');
    assert.equal(await main(['connect'], ctx), 0);
    const step = ctx.lines.find((l) => l.startsWith('opencode: '))!;
    assert.deepEqual(ctx.lines, [
      'Adding ScrutifAI to the AI tools on this PC:',
      '',
      '  Claude Code   added. It asks you to sign in the first time: type /mcp in it and pick scrutifai.',
      '  Codex         added. Then sign in once: codex mcp login scrutifai',
      '  Cursor        added',
      '  opencode      one step is left for you, see below',
      '',
      step,
      '',
      ...WHAT_NOW(ONE_OF, 'https://cloud.test'),
      '',
      'Every changed file and backup: run this again with --details',
    ]);
    // the step is the one --details prints, whole
    assert.match(step, /^opencode: Add this to .*opencode\.json/);
    assert.ok(step.includes('"type": "remote"') && step.includes('https://cloud.test/mcp') && step.includes('opencode mcp auth scrutifai'));
    // the work was done all the same
    assert.ok(readFileSync(join(ctx.home, '.cursor', 'mcp.json'), 'utf8').includes(C_TOKEN));
    assert.ok(readFileSync(join(ctx.home, '.codex', 'config.toml'), 'utf8').includes('[mcp_servers.scrutifai]'));
    assert.ok(ctx.ran.some((r) => r.args.includes('add')));
    // no path, no backup, no "not found here", and never the token
    const out = text(ctx);
    assert.ok(!ctx.lines.filter((l) => l !== step).some((l) => l.includes(ctx.home)), 'a path only inside the step for the user');
    assert.doesNotMatch(out, /\(backup:|updated |Not found here|Connecting ScrutifAI|do this yourself/);
    assert.ok(!out.includes(C_TOKEN));
    // then the servers' app, in the browser (never the window of ScrutifAI on this PC)
    assert.deepEqual(ctx.opened, ['https://cloud.test']);
    assert.deepEqual(ctx.windows, []);
  } finally { ctx.cleanup(); }
});

test('connect --details prints every step as before, and connect --dry-run keeps its form and opens nothing', async () => {
  const ctx = tempCtx({ onPath: ['claude'] });
  try {
    savePlace(ctx, 'cloud', { api: DEAD, web: 'https://cloud.test', token: C_TOKEN });
    has(ctx, '.cursor');
    writeFileSync(join(ctx.home, '.cursor', 'mcp.json'), '{}');
    assert.equal(await main(['connect', '--dry-run'], ctx), 0);
    assert.equal(ctx.lines[0], 'Changes connect would make (nothing is changed: --dry-run):');
    assert.ok(ctx.lines.some((l) => l.startsWith('  - write ')));
    assert.doesNotMatch(text(ctx), /What now|Adding ScrutifAI|Done\./);
    assert.deepEqual([ctx.opened, ctx.windows, ctx.ran], [[], [], []]);
    assert.equal(readFileSync(join(ctx.home, '.cursor', 'mcp.json'), 'utf8'), '{}');
    assert.ok(!text(ctx).includes(C_TOKEN));

    ctx.lines.length = 0;
    assert.equal(await main(['connect', '--details'], ctx), 0);
    const cursor = join(ctx.home, '.cursor', 'mcp.json');
    assert.equal(ctx.lines[0], 'Connecting ScrutifAI:');
    for (const l of ['Claude Code', '  - remove an old scrutifai entry', '  - add the scrutifai server (user scope)',
      '  - The first time, Claude Code asks you to sign in to ScrutifAI: type /mcp in Claude Code and pick scrutifai.',
      'Cursor', `  - updated ${cursor} (backup: ${cursor}.scrutifai-bak)`,
      'Done. Ask your agent to use ScrutifAI, or start a team: npx scrutifai team "what to do"']) assert.ok(ctx.lines.includes(l), l);
    assert.ok(ctx.lines.some((l) => l.startsWith('Not found here: ')));
    assert.doesNotMatch(text(ctx), /What now|Adding ScrutifAI|--details/);
    assert.ok(!text(ctx).includes(C_TOKEN));
    assert.deepEqual(ctx.opened, ['https://cloud.test']);
  } finally { ctx.cleanup(); }
});

test('connect with ScrutifAI on this PC: its entry carries this PC\'s saved token, so no tool asks for a second sign-in and no sign-in note is printed', async () => {
  const ctx = tempCtx({ onPath: ['claude'] });
  try {
    savePlace(ctx, 'local', { api: 'http://localhost:8000', web: 'http://localhost:8080', token: L_TOKEN });
    has(ctx, '.codex'); has(ctx, '.cursor');
    assert.equal(await main(['connect'], ctx), 0);
    assert.deepEqual(ctx.lines.slice(0, 5), ['Adding ScrutifAI to the AI tools on this PC:', '', '  Claude Code   added', '  Codex         added', '  Cursor        added']);
    assert.deepEqual(ctx.lines.slice(5), ['', ...WHAT_NOW(ONE_OF, 'http://localhost:8080'), '', 'Every changed file and backup: run this again with --details']);
    const add = ctx.ran.find((r) => r.args.includes('add'))!;
    assert.deepEqual(add.args.slice(-4), ['scrutifai', 'http://localhost:8080/mcp', '--header', `Authorization: Bearer ${L_TOKEN}`]);
    const toml = readFileSync(join(ctx.home, '.codex', 'config.toml'), 'utf8');
    assert.ok(toml.includes('[mcp_servers.scrutifai.http_headers]') && toml.includes(`Bearer ${L_TOKEN}`));
    assert.doesNotMatch(text(ctx), /sign in/i);
    assert.ok(!text(ctx).includes(L_TOKEN) && !text(ctx).includes(L_TOKEN.slice(0, 4) + '…'));
  } finally { ctx.cleanup(); }
});

test('connect with both places: this PC\'s entry has its token, the servers\' entry is as before (a sign-in in the tool), and one line says which name is which', async () => {
  const ctx = tempCtx({ onPath: ['claude'] });
  try {
    savePlace(ctx, 'local', { api: 'http://localhost:8000', web: 'http://localhost:8080', token: L_TOKEN });
    savePlace(ctx, 'cloud', { api: DEAD, web: 'https://cloud.test', token: C_TOKEN });
    assert.equal(await main(['connect'], ctx), 0);
    const adds = ctx.ran.filter((r) => r.args.includes('add')).map((r) => r.args.slice(6));
    assert.deepEqual(adds, [['scrutifai', 'http://localhost:8080/mcp', '--header', `Authorization: Bearer ${L_TOKEN}`], ['scrutifai-cloud', 'https://cloud.test/mcp']]);
    assert.equal(ctx.lines[2], '  Claude Code   added. It asks you to sign in the first time: type /mcp in it and pick scrutifai-cloud.');
    assert.deepEqual(ctx.lines.slice(3), ['', ...WHAT_NOW('Open Claude Code. If it was open already, close it and open it again.', 'http://localhost:8080'), '',
      'Your agent has two sets of computers: "scrutifai" is this PC and "scrutifai-cloud" is ScrutifAI\'s servers.',
      'Every changed file and backup: run this again with --details']);
    // --with-token still puts the servers' token in as well
    ctx.ran.length = 0;
    assert.equal(await main(['connect', '--with-token'], ctx), 0);
    assert.deepEqual(ctx.ran.filter((r) => r.args.includes('add')).map((r) => r.args.slice(-1)[0]), [`Authorization: Bearer ${L_TOKEN}`, `Authorization: Bearer ${C_TOKEN}`]);
    assert.ok(!text(ctx).includes(L_TOKEN) && !text(ctx).includes(C_TOKEN));
  } finally { ctx.cleanup(); }
});

test('connect when a tool\'s own command fails: the tool is named as not added with the reason below, never the token', async () => {
  const ctx = tempCtx({ onPath: ['claude'], run: (_f, args) => (args.includes('add')
    ? { code: 1, stdout: '', stderr: `claude: cannot save the header Bearer ${L_TOKEN}` } : { code: 0, stdout: '', stderr: '' }) });
  try {
    savePlace(ctx, 'local', { api: 'http://localhost:8000', web: 'http://localhost:8080', token: L_TOKEN });
    has(ctx, '.cursor');
    assert.equal(await main(['connect'], ctx), 0);
    assert.equal(ctx.lines[2], '  Claude Code   not added, see below');
    assert.equal(ctx.lines[3], '  Cursor        added');
    const why = ctx.lines.find((l) => l.startsWith('Claude Code: this did not work: '))!;
    assert.match(why, /run: claude mcp add /);
    assert.match(why, /cannot save the header/);
    assert.ok(!text(ctx).includes(L_TOKEN));
    assert.ok(ctx.lines.includes(`  1. ${ONE_OF}`));
  } finally { ctx.cleanup(); }
});

test('connect when nothing could be added by itself: the first step is the one left for the user', async () => {
  const ctx = tempCtx();
  try {
    savePlace(ctx, 'cloud', { api: DEAD, web: 'https://cloud.test', token: C_TOKEN });
    has(ctx, '.config', 'opencode');
    assert.equal(await main(['connect'], ctx), 0);
    assert.equal(ctx.lines[2], '  opencode   one step is left for you, see below');
    assert.ok(ctx.lines.includes('  1. Do what is left for you above. Then open opencode.'));
    assert.ok(ctx.lines.includes(`  2. Type: ${FIRST_ASK}`));
  } finally { ctx.cleanup(); }
});

test('connect --tool: the one tool is named in the first step', async () => {
  const ctx = tempCtx();
  try {
    savePlace(ctx, 'cloud', { api: DEAD, web: 'https://cloud.test', token: C_TOKEN });
    assert.equal(await main(['connect', '--tool', 'cursor'], ctx), 0);
    assert.deepEqual(ctx.lines, ['Adding ScrutifAI to the AI tools on this PC:', '', '  Cursor   added', '',
      ...WHAT_NOW('Open Cursor. If it was open already, close it and open it again.', 'https://cloud.test'), '',
      'Every changed file and backup: run this again with --details']);
  } finally { ctx.cleanup(); }
});

test('connect with no AI tool on this PC: says so, says the app works without one, and still opens it', async () => {
  const ctx = tempCtx();
  try {
    savePlace(ctx, 'local', { api: 'http://localhost:8000', web: 'http://localhost:8080', token: L_TOKEN });
    assert.equal(await main(['connect'], ctx), 0);
    assert.match(ctx.lines[0]!, /^No AI tools found on this computer\./);
    assert.equal(ctx.lines[ctx.lines.length - 1], 'You can use ScrutifAI without them, in its app: http://localhost:8080');
    assert.doesNotMatch(text(ctx), /What now|--details/);
    assert.deepEqual(ctx.opened, ['http://localhost:8080']);
  } finally { ctx.cleanup(); }
});

test('the short form is the command\'s: runConnect without it prints every step, as the other callers expect', async () => {
  const ctx = tempCtx();
  try {
    has(ctx, '.cursor');
    const r = await runConnect(ctx, { url: 'http://api.test/mcp', token: C_TOKEN, withToken: false, integrationsDir: join(ctx.home, 'none'), dryRun: false });
    assert.deepEqual(r, [{ id: 'cursor', name: 'Cursor', ok: true, manual: false, changed: true }]);
    assert.equal(ctx.lines[0], 'Connecting ScrutifAI:');
    ctx.lines.length = 0;
    const s = await runConnect(ctx, { url: 'http://api.test/mcp', token: C_TOKEN, withToken: false, integrationsDir: join(ctx.home, 'none'), dryRun: false, short: true });
    assert.deepEqual(s, r, 'the same answer either way');
    assert.deepEqual(ctx.lines, ['Adding ScrutifAI to the AI tools on this PC:', '', '  Cursor   added']);
    // short with --dry-run is the dry run's own form
    ctx.lines.length = 0;
    await runConnect(ctx, { url: 'http://api.test/mcp', token: C_TOKEN, withToken: false, integrationsDir: join(ctx.home, 'none'), dryRun: true, short: true });
    assert.equal(ctx.lines[0], 'Changes connect would make (nothing is changed: --dry-run):');
  } finally { ctx.cleanup(); }
});

// -- the app opens at the end ------------------------------------------------------------------------------------

const INSTALL_TOKEN = 'a'.repeat(64);
/** A stand-in for the app of this PC (only /health), and an install folder in the temp home that names its port. */
async function installOn(ctx: TestCtx, o: { healthy?: boolean; placePort?: number } = {}) {
  const server = createServer((req, res) => {
    res.writeHead(req.url === '/health' && o.healthy !== false ? 200 : 503, { 'content-type': 'application/json' });
    res.end('{}');
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  const port = (server.address() as AddressInfo).port;
  has(ctx, '.scrutifai', 'local');
  writeFileSync(join(ctx.home, '.scrutifai', 'local', '.env'), `SCRUTIFAI_PORT=${port}\nSCRUTIFAI_LOCAL_TOKEN=${INSTALL_TOKEN}\n`);
  // the place is saved under the other name of this PC: 127.0.0.1 and localhost are one PC
  const web = `http://localhost:${o.placePort ?? port}`;
  savePlace(ctx, 'local', { api: web, web, token: L_TOKEN });
  return { port, web, close: () => new Promise<void>((r) => { server.closeAllConnections(); server.close(() => r()); }) };
}
function assertSignInLink(link: string, port: number): void {
  const m = /^http:\/\/127\.0\.0\.1:(\d+)\/auth\/local\?code=(\d+)\.([0-9a-f]{32})\.[0-9a-f]{64}$/.exec(link);
  assert.ok(m, link.slice(0, 60));
  assert.equal(Number(m[1]), port);
  assert.equal(link.split('code=')[1], signInCode(INSTALL_TOKEN, Number(m[2]) - 300, m[3]!));
}

test('after a real connect, ScrutifAI on this PC opens signed in, in its own window when this PC has a program for one', async () => {
  const ctx = tempCtx({ appWindow: true });
  const app = await installOn(ctx);
  try {
    has(ctx, '.cursor');
    assert.equal(await main(['connect'], ctx), 0);
    assert.equal(ctx.windows.length, 1);
    assertSignInLink(ctx.windows[0]!, app.port);
    assert.deepEqual(ctx.opened, []);
    // the link is opened, not printed: the address in "What now" is the plain one
    assert.ok(ctx.lines.includes(`  3. Watch the computers work: ${app.web}`));
    assert.ok(!text(ctx).includes('code=') && !text(ctx).includes(INSTALL_TOKEN));
  } finally { ctx.cleanup(); await app.close(); }
});

test('after a real connect on a PC with no program for the window: the same sign-in link in the browser', async () => {
  const ctx = tempCtx();
  const app = await installOn(ctx);
  try {
    has(ctx, '.cursor');
    assert.equal(await main(['connect'], ctx), 0);
    assert.equal(ctx.opened.length, 1);
    assertSignInLink(ctx.opened[0]!, app.port);
    assert.deepEqual(ctx.windows, []);
  } finally { ctx.cleanup(); await app.close(); }
});

test('--no-open and --dry-run open nothing', async () => {
  const ctx = tempCtx({ appWindow: true });
  const app = await installOn(ctx);
  try {
    has(ctx, '.cursor');
    assert.equal(await main(['connect', '--no-open'], ctx), 0);
    assert.ok(existsSync(join(ctx.home, '.cursor', 'mcp.json')));
    assert.equal(await main(['connect', '--dry-run'], ctx), 0);
    assert.equal(await main(['connect', '--details', '--no-open'], ctx), 0);
    assert.deepEqual([ctx.opened, ctx.windows], [[], []]);
  } finally { ctx.cleanup(); await app.close(); }
});

test('the sign-in link is only for the install of this PC that answers: otherwise the place\'s plain address, in the browser', async () => {
  // the install does not answer well
  const sick = tempCtx({ appWindow: true });
  const a = await installOn(sick, { healthy: false });
  // the saved place is another ScrutifAI on this PC (another port): not this install's to sign in to
  const other = tempCtx({ appWindow: true });
  const b = await installOn(other, { placePort: 9 });
  // --place cloud: the servers' app
  const cloud = tempCtx({ appWindow: true });
  const c = await installOn(cloud);
  try {
    for (const ctx of [sick, other, cloud]) has(ctx, '.cursor');
    assert.equal(await main(['connect'], sick), 0);
    assert.deepEqual([sick.opened, sick.windows], [[a.web], []]);
    assert.equal(await main(['connect'], other), 0);
    assert.deepEqual([other.opened, other.windows], [['http://localhost:9'], []]);
    savePlace(cloud, 'cloud', { api: DEAD, web: 'https://cloud.test', token: C_TOKEN });
    assert.equal(await main(['connect', '--place', 'cloud'], cloud), 0);
    assert.deepEqual([cloud.opened, cloud.windows], [['https://cloud.test'], []]);
  } finally { sick.cleanup(); other.cleanup(); cloud.cleanup(); await a.close(); await b.close(); await c.close(); }
});
