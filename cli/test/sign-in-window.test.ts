// Fix round 5, W2: ScrutifAI closes the sign-in window it started, and only that. Real programs that hang stand in for
// the window (test/stand-in.ts): no window comes up on the screen, no real tool starts, no sign-in is done.
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { basename, dirname, join } from 'node:path';
import { test } from 'node:test';
import { pathToFileURL } from 'node:url';
import { agentsDir } from '../src/agents/store.ts';
import { closeLeftWindows, closeSignInWindows, openTerminal } from '../src/agents/terminal.ts';
import { installAgent, signInDir } from '../src/agents/tools.ts';
import type { HelperCall, HelperDeps } from '../src/agents/types.ts';
import { runHelper } from '../src/helper.ts';
import { plantTool, tempCtx, type TestCtx } from './helpers.ts';
import { askHelper, MOCK_LOCAL_TOKEN, startMockApi } from './mock-api.ts';
import { alive, plantedEnv, plantProgram, SLOW_MS, STAND_IN, standIns, until, WIN, type StandIn } from './stand-in.ts';

const TITLE = 'Sign in to ChatGPT';

/** A temp PC where Codex is installed (the stand-in) and not signed in, and a helper call on it. */
function world(o: { graceMs?: number; timeoutMs?: number; homeName?: string } = {}) {
  const s = standIns();
  const ctx = tempCtx({ platform: process.platform, onPath: ['xterm'], env: s.realEnv(), homeName: o.homeName, run: () => ({ code: 1, stdout: '', stderr: '' }) });
  const entry = plantTool(ctx, 'codex', { content: STAND_IN });
  const progress: string[] = [];
  const stop = new AbortController();
  const deps: HelperDeps = {
    fetch: async () => { throw new Error('no network in tests'); },
    openTerminal: (c, title, file, args, opts) => openTerminal(c, title, file, args, { ...opts, launch: s.hidden }),
    runTeam: async () => 0,
    loginTimeoutMs: o.timeoutMs ?? 120_000, loginPollMs: 20, signInGraceMs: o.graceMs ?? 0,
  };
  const call: HelperCall = { ctx, id: 'req-1', api: 'http://127.0.0.1:1', token: 'local', signal: stop.signal, progress: async (m) => { progress.push(m); }, deps };
  const cred = join(ctx.home, '.codex', 'auth.json');
  const signedIn = () => { mkdirSync(dirname(cred), { recursive: true }); writeFileSync(cred, '{}'); };
  // the abort also ends a wait that would keep a done sign-in's window open for a while longer
  const end = async () => { stop.abort(); await closeSignInWindows(); await s.end(entry); ctx.cleanup(); };
  return { ...s, ctx, entry, call, deps, progress, stop, signedIn, end };
}

/** The window's own programs are gone: the launcher, the tool and (on Windows, where the whole window goes) the
 *  program of its own that the tool started. */
async function closed(w: { launched: { exitCode: number | null; signalCode: unknown }[] }, p: StandIn, n = 0): Promise<void> {
  const mine = () => [p.tool, ...(WIN ? [p.kid] : [])];
  assert.ok(await until(() => !mine().some(alive) && (w.launched[n].exitCode !== null || w.launched[n].signalCode !== null), SLOW_MS),
    `still running: ${mine().filter(alive).join(', ')}`);
}

test('the sign-in window starts in ScrutifAI\'s own folder for that sign-in, and it is closed when the wait ends', async () => {
  const w = world({ timeoutMs: 4000 });
  const bystander = w.bystander();
  try {
    const wait = assert.rejects(installAgent({ tool: 'codex' }, w.call), /The sign-in to ChatGPT was not finished\. Press Connect to try again\./);
    const p = await w.started(w.entry);
    assert.equal(realpathSync(p.cwd), realpathSync(join(agentsDir(w.ctx), 'sign-in', 'codex')));
    assert.deepEqual(p.args, ['login']);
    await wait;
    await closed(w, p);
    // a program the tool started that is not the tool's own and not in the window (a browser) stays, and so does
    // every program ScrutifAI did not start
    assert.equal(alive(p.other), true, 'the other program was closed');
    assert.equal(alive(bystander), true, 'a program ScrutifAI did not start was closed');
  } finally { await w.end(); }
});

test('the sign-in window is closed when the sign-in is seen as done', async () => {
  const w = world();
  const bystander = w.bystander();
  try {
    const done = installAgent({ tool: 'codex' }, w.call);
    const p = await w.started(w.entry);
    w.signedIn();
    assert.deepEqual(await done, { message: 'ChatGPT is ready.', result: { tool: 'codex' } });
    await closed(w, p);
    assert.equal(alive(bystander), true);
  } finally { await w.end(); }
});

test('the sign-in window is closed when ScrutifAI is closed during the wait', async () => {
  const w = world();
  const bystander = w.bystander();
  try {
    const wait = assert.rejects(installAgent({ tool: 'codex' }, w.call), /ScrutifAI was closed before the sign-in finished/);
    const p = await w.started(w.entry);
    w.stop.abort();
    await wait;
    await closed(w, p);
    assert.equal(alive(bystander), true);
  } finally { await w.end(); }
});

test('a window that stays open a moment after a finished sign-in is closed when ScrutifAI ends', async () => {
  const w = world({ graceMs: 120_000 });
  try {
    const done = installAgent({ tool: 'codex' }, w.call);
    const p = await w.started(w.entry);
    w.signedIn();
    await done; // the answer does not wait for the window
    assert.equal(alive(p.tool), true);
    await closeSignInWindows(); // what the helper does at its end
    await closed(w, p);
  } finally { await w.end(); }
});

test('a new window for the same sign-in closes the one before it first', async () => {
  const w = world();
  try {
    const open = () => openTerminal(w.ctx, TITLE, w.entry, ['login'], { launch: w.hidden });
    const first = await open();
    assert.equal(first.where, 'window');
    const a = await w.started(w.entry);
    const second = await open();
    await closed(w, a, 0);
    const b = await w.started(w.entry, a);
    assert.equal(alive(b.tool), true, 'the new window must stay');
    await second.close();
    await closed(w, b, 1);
    await second.close(); // closing twice is fine
  } finally { await w.end(); }
});

/** Another ScrutifAI on this PC, as far as what it remembers goes: a second copy of the module, with its own list of
 *  open windows. It opens the sign-in window and never closes it. (A real second program cannot be used here: on
 *  Windows, Node ends a program's children with it unless they have a window of their own.) */
let copies = 0;
async function earlierScrutifai(w: ReturnType<typeof world>): Promise<void> {
  const href = `${pathToFileURL(join(import.meta.dirname, '..', 'src', 'agents', 'terminal.ts')).href}?earlier=${++copies}`;
  const other = await import(href) as typeof import('../src/agents/terminal.ts');
  await other.openTerminal(w.ctx, TITLE, w.entry, ['login'], { launch: w.hidden });
}
const recordOf = (ctx: TestCtx) => join(agentsDir(ctx), 'sign-in-to-chatgpt.window.json');

test('a window that an earlier ScrutifAI left open is closed before a new one opens, and when ScrutifAI starts', async () => {
  const w = world();
  try {
    await earlierScrutifai(w);
    const a = await w.started(w.entry);
    const win = await openTerminal(w.ctx, TITLE, w.entry, ['login'], { launch: w.hidden });
    await closed(w, a, 0);
    const b = await w.started(w.entry, a);
    assert.equal(alive(b.tool), true, 'the new window must stay');
    await win.close();
    await closed(w, b, 1);
    assert.equal(existsSync(recordOf(w.ctx)), false);
    // and at the start of ScrutifAI, with no Connect pressed
    await earlierScrutifai(w);
    const c = await w.started(w.entry, b);
    await closeLeftWindows(w.ctx);
    await closed(w, c, 2);
    assert.equal(existsSync(recordOf(w.ctx)), false);
  } finally { await w.end(); }
});

test('a program ScrutifAI did not start is never closed: another program under the saved number, or the number used again', async () => {
  const w = world();
  const bystander = w.bystander();
  try {
    await earlierScrutifai(w);
    const a = await w.started(w.entry);
    const saved = JSON.parse(readFileSync(recordOf(w.ctx), 'utf8'));
    assert.deepEqual(Object.keys(saved).sort(), ['at', 'id', 'owner', 'pid']);
    const pidFile = join(agentsDir(w.ctx), 'sign-in-to-chatgpt.pid');
    const leave = async (record: Record<string, unknown>, toolNumber: number, why: string) => {
      writeFileSync(recordOf(w.ctx), JSON.stringify(record));
      if (!WIN) writeFileSync(pidFile, String(toolNumber));
      await closeLeftWindows(w.ctx);
      assert.equal(alive(bystander), true, `a program ScrutifAI did not start was closed (${why})`);
      assert.equal(alive(a.tool), true, `the window was closed (${why})`);
      assert.equal(alive(a.kid), true, `the window's program was closed (${why})`);
    };
    // the ScrutifAI that opened the window still runs (another program stands in for it): the window is its own
    await leave({ ...saved, owner: bystander }, a.tool, 'its ScrutifAI still runs');
    // the saved number now belongs to a program that is not a sign-in window
    await leave({ ...saved, pid: bystander }, bystander, 'another program has the number');
    // the right number, but not the window ScrutifAI wrote down: another start time and another mark (a number that
    // the system gave to a new program)
    await leave({ ...saved, at: saved.at - 10 * 60_000, id: 'another-window' }, a.tool, 'another start time');
    // a record that is not one
    await leave({ pid: 'x' }, a.tool, 'a broken record');
    // the record as ScrutifAI wrote it: closed
    writeFileSync(recordOf(w.ctx), JSON.stringify(saved));
    if (!WIN) writeFileSync(pidFile, String(a.tool));
    await closeLeftWindows(w.ctx);
    await closed(w, a, 0);
    assert.equal(alive(bystander), true);
  } finally { await w.end(); }
});

test('a window is closed by what ScrutifAI remembers of it: a record that another ScrutifAI wrote since is left alone', async () => {
  const w = world();
  try {
    const win = await openTerminal(w.ctx, TITLE, w.entry, ['login'], { launch: w.hidden });
    const a = await w.started(w.entry);
    // another ScrutifAI on this PC opened its own window for the same sign-in and wrote its own record
    const theirs = JSON.stringify({ pid: 4242424, at: Date.now(), id: 'their-window', owner: 4242425 });
    writeFileSync(recordOf(w.ctx), theirs);
    await win.close();
    await closed(w, a, 0);
    assert.equal(readFileSync(recordOf(w.ctx), 'utf8'), theirs);
  } finally { await w.end(); }
});

test('a sign-in that runs in ScrutifAI\'s own window is closed too', async () => {
  const w = world();
  try {
    // an argument that is not plain never goes into a window's script: the command runs here
    const win = await openTerminal(w.ctx, TITLE, w.entry, ['not plain'], { cwd: w.ctx.home, lines: ['One line.'] });
    assert.equal(win.where, 'here');
    assert.deepEqual(w.ctx.lines, ['Sign in to ChatGPT:', 'One line.']); // said in ScrutifAI's own window, before the tool starts
    const p = await w.started(w.entry);
    assert.deepEqual(p.args, ['not plain']);
    assert.equal(realpathSync(p.cwd), realpathSync(w.ctx.home));
    await win.close();
    assert.ok(await until(() => !alive(p.tool)));
  } finally { await w.end(); }
});

test('the helper: a window an earlier ScrutifAI left open is closed at its start, and a window still open is closed at its end', async () => {
  const w = world({ graceMs: 120_000 });
  const api = await startMockApi();
  const stop = new AbortController();
  let helper: Promise<void> | undefined;
  try {
    await earlierScrutifai(w);
    const left = await w.started(w.entry);
    helper = runHelper(w.ctx, { api: api.url, token: MOCK_LOCAL_TOKEN, signal: stop.signal, pollMs: 10, deps: w.deps });
    await closed(w, left, 0);
    // a sign-in through the helper: done, answered at once, its window still open for a moment
    const id = askHelper(api, 'install_agent', { tool: 'codex' });
    const p = await w.started(w.entry, left);
    w.signedIn();
    assert.ok(await until(() => Boolean(api.state.local.reports.get(id)?.done)));
    assert.deepEqual(api.state.local.reports.get(id)?.done, { ok: true, message: 'ChatGPT is ready.', result: { tool: 'codex' } });
    assert.equal(alive(p.tool), true);
    stop.abort(); // Ctrl+C
    await helper;
    // the helper does not end before the window is gone
    assert.equal(alive(p.tool), false, 'the helper ended before the window was closed');
    await closed(w, p, 1);
  } finally { stop.abort(); await helper?.catch(() => undefined); await api.close(); await w.end(); }
});

// ---- fix round 6 --------------------------------------------------------------------------------------------------

// V-1. Windows looks for a bare `cmd.exe` in the current folder before anywhere else, and ScrutifAI can be started in a
// folder someone else filled (a cloned project). The planted programs here are this Node under the name cmd.exe.
test('V-1: a cmd.exe planted in the folder ScrutifAI was started in, or next to the window\'s script, is never started', { skip: !WIN }, async () => {
  const w = world();
  try {
    const planted = plantedEnv(join(w.ctx.home, '..', 'planted'), ['cmd.exe']);
    Object.assign(w.ctx.env, planted.env);
    const startedIn = join(w.ctx.home, '..', 'cloned-project');
    plantProgram(startedIn, 'cmd.exe');
    plantProgram(agentsDir(w.ctx), 'cmd.exe');
    const win = await openTerminal(w.ctx, TITLE, w.entry, ['login'], { launch: w.hiddenFrom(startedIn) });
    assert.equal(win.where, 'window');
    const p = await w.started(w.entry, undefined, () => existsSync(planted.seen)).catch((e: Error) => e);
    assert.equal(existsSync(planted.seen), false, existsSync(planted.seen) ? `a planted program ran: ${readFileSync(planted.seen, 'utf8')}` : '');
    if (p instanceof Error) throw p;
    // the launcher itself starts in ScrutifAI's own folder, and the tool (no folder was asked for) with it
    assert.equal(realpathSync(p.cwd), realpathSync(agentsDir(w.ctx)));
    await win.close();
    await closed(w, p);
  } finally { await w.end(); }
});

// V-2 and V-3. A home folder's name is the user's: other letters (the script is UTF-8, cmd.exe reads a script in the
// console's own code page unless told), and signs that cmd.exe takes as a break between words when the quotes around
// a path are dropped. Each case: a real start of the window's own start line and script, with a stand-in for the tool.
for (const homeName of ['home \u00e9 \u00fc \u4e2d \u00e7 \u011f', 'h\u00f6me-nospace-\u015f\u0131', 'ho(me) @a,b;c=d', 'h(o)m@e,x;y=z']) {
  test(`V-2, V-3: the window starts the tool, in the right folder, from a home folder named "${homeName}"`, async () => {
    const w = world({ homeName });
    try {
      const dir = signInDir(w.ctx, 'codex');
      mkdirSync(dir, { recursive: true });
      const win = await openTerminal(w.ctx, TITLE, w.entry, ['login'], { launch: w.hidden, cwd: dir, lines: ['It starts now.'] });
      assert.equal(win.where, 'window');
      const p = await w.started(w.entry);
      assert.equal(realpathSync(p.cwd), realpathSync(dir));
      assert.deepEqual(p.args, ['login']);
      // and ScrutifAI still closes it: the mark of the window is the script's path, with the same letters and signs
      await win.close();
      await closed(w, p);
      assert.equal(existsSync(join(agentsDir(w.ctx), 'sign-in-to-chatgpt.window.json')), false);
    } finally { await w.end(); }
  });
}

// V-5. The helper starts its sweep of left windows and does not wait for it. A sign-in asked for right then writes its
// own record under the same name.
test('V-5: the sweep at the start leaves a record that was written again while it was closing the old window', async () => {
  const w = world();
  try {
    const record = join(agentsDir(w.ctx), 'sign-in-to-chatgpt.window.json');
    mkdirSync(agentsDir(w.ctx), { recursive: true });
    // a window an earlier ScrutifAI left behind: its launcher is long gone
    writeFileSync(record, JSON.stringify({ pid: 4_000_000, at: Date.now() - 60_000, id: 'the-old-window', owner: 0 }));
    const sweep = closeLeftWindows(w.ctx);
    // another ScrutifAI on this PC opens its own window for the same sign-in now
    const theirs = JSON.stringify({ pid: 4_000_004, at: Date.now(), id: 'a-new-window', owner: 0 });
    writeFileSync(record, theirs);
    await sweep;
    assert.equal(existsSync(record) && readFileSync(record, 'utf8'), theirs);
    // a record nobody wrote again is taken away by the sweep
    writeFileSync(record, JSON.stringify({ pid: 4_000_000, at: Date.now() - 60_000, id: 'the-old-window', owner: 0 }));
    await closeLeftWindows(w.ctx);
    assert.equal(existsSync(record), false);
  } finally { await w.end(); }
});

test('V-5: a sign-in window opened while the sweep still runs waits for it, keeps its record, and is closed like any other', async () => {
  const w = world();
  try {
    const record = join(agentsDir(w.ctx), 'sign-in-to-chatgpt.window.json');
    // the window an earlier ScrutifAI left is another sign-in's: nothing but the wait for the sweep stands between
    // this call and the start of the new window
    const left = join(agentsDir(w.ctx), 'sign-in-to-claude.window.json');
    mkdirSync(agentsDir(w.ctx), { recursive: true });
    writeFileSync(left, JSON.stringify({ pid: 4_000_000, at: Date.now() - 60_000, id: 'the-old-window', owner: 0 }));
    let swept = false;
    const sweep = closeLeftWindows(w.ctx).then(() => { swept = true; });
    let sweptAtLaunch: boolean | undefined;
    const win = await openTerminal(w.ctx, TITLE, w.entry, ['login'], { launch: (spec, env) => { sweptAtLaunch = swept; return w.hidden(spec, env); } });
    assert.equal(sweptAtLaunch, true, 'the window was started before the sweep had ended');
    await sweep;
    const p = await w.started(w.entry);
    assert.equal(JSON.parse(readFileSync(record, 'utf8')).pid, w.launched[0].pid);
    assert.equal(existsSync(left), false);
    await win.close();
    await closed(w, p);
    assert.equal(existsSync(record), false);
  } finally { await w.end(); }
});

// W-4 (fix round 7). A tool in the window may start a program by its bare name (Gemini CLI starts `git`), and the
// window's cmd.exe and Node look in the current folder first unless this variable is set.
test('W-4: the window\'s programs are told not to start a program from the current folder by its bare name', async () => {
  const w = world();
  try {
    Object.assign(w.ctx.env, { SCRUTIFAI_LOCAL_TOKEN: 'the-install-token' });
    let seen: NodeJS.ProcessEnv | undefined;
    const win = await openTerminal(w.ctx, TITLE, w.entry, ['login'], { launch: (spec, env) => { seen = env; return w.hidden(spec, env); } });
    assert.equal(seen?.NoDefaultCurrentDirectoryInExePath, '1');
    assert.equal(seen?.SCRUTIFAI_LOCAL_TOKEN, undefined);
    const p = await w.started(w.entry);
    await win.close();
    await closed(w, p);
  } finally { await w.end(); }
});

// W-1 (fix round 7). The tests' own tools. One run of this file failed 14 of 17 tests after about 30 s each: every
// run on the PC shared one file for the stand-in's other program, and a run that ended took it away from the others.
test('W-1: each test has an other program of its own, and takes it away at its end', { skip: !WIN }, async () => {
  const a = world();
  const b = world();
  const [fileA, fileB] = [a.ctx.env.STAND_IN_OTHER!, b.ctx.env.STAND_IN_OTHER!];
  let endedA = false;
  try {
    assert.notEqual(fileA, fileB);
    for (const f of [fileA, fileB]) assert.match(basename(f), new RegExp(`^scrutifai-test-other-${process.pid}-\\d+\\.exe$`));
    assert.equal(existsSync(fileA) && existsSync(fileB), true);
    await a.end();
    endedA = true;
    assert.equal(existsSync(fileA), false, 'a test left its other program behind');
    // the end of one test takes nothing away from another: this one's window still starts all its programs
    const win = await openTerminal(b.ctx, TITLE, b.entry, ['login'], { launch: b.hidden });
    const p = await b.started(b.entry);
    assert.equal(alive(p.other), true);
    await win.close();
    await closed(b, p);
  } finally { if (!endedA) await a.end(); await b.end(); }
  assert.equal(existsSync(fileB), false, 'a test left its other program behind');
});

test('W-1: a stand-in whose other program is gone fails at once and says why', { skip: !WIN }, async () => {
  const w = world();
  try {
    rmSync(w.ctx.env.STAND_IN_OTHER!);
    const win = await openTerminal(w.ctx, TITLE, w.entry, ['login'], { launch: w.hidden });
    const from = Date.now();
    await assert.rejects(w.started(w.entry), /the stand-in tool could not start its other program: .*ENOENT/);
    assert.ok(Date.now() - from < 20_000, `it took ${Date.now() - from} ms to fail`);
    await win.close();
  } finally { await w.end(); }
});
