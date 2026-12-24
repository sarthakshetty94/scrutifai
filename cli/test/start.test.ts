// `npx scrutifai start`, the name people read for `up`, and `npx scrutifai` with no command, which asks where
// ScrutifAI should run when there is someone to ask and nothing on this PC says it yet (src/index.ts).
// Nothing here touches this PC's Docker or the real ~/.scrutifai.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { main, WHERE_QUESTION, whyNoQuestion } from '../src/index.ts';
import { loadConfig, saveConfig, saveLocalPlace, savePlace } from '../src/config.ts';
import { startMockApi, MOCK_TOKEN } from './mock-api.ts';
import { tempCtx, type TestCtx } from './helpers.ts';

const text = (ctx: TestCtx) => ctx.lines.join('\n');
const NO_DOCKER = /Docker is not installed on this PC/;

/** Answers for the questions, in order. `asked` holds every question that was put. */
function answers(ctx: TestCtx, ...given: (string | null)[]): string[] {
  const asked: string[] = [];
  ctx.ask = async (q) => { asked.push(q); return given.length ? given.shift()! : null; };
  return asked;
}

// -- start ------------------------------------------------------------------------------------------------------

test('start is the command that starts ScrutifAI on this PC: it is in the help with the options of up, and up is named only as its older name', async () => {
  const ctx = tempCtx();
  try {
    assert.equal(await main(['--help'], ctx), 0);
    const help = text(ctx);
    assert.match(help, /^  start +Start ScrutifAI on this PC/m);
    for (const option of ['--port', '--slots', '--apps', '--graphics-card', '--certs', '--browser', '--no-shortcut', '--wait-on-error', '--host-app']) assert.ok(help.includes(option), option);
    // `up` is not a line of its own any more: one sentence says it still works
    assert.doesNotMatch(help, /^  up\b/m);
    assert.match(help, /"up" is the older name of "start" and still works/);
  } finally { ctx.cleanup(); }
});

test('start and up are the same command: the same checks of the options, and the same start', async () => {
  for (const name of ['start', 'up']) {
    const ctx = tempCtx({ platform: 'linux' }); // no Docker on this PC
    try {
      assert.equal(await main([name, '--port', 'eighty'], ctx), 1, name);
      assert.match(text(ctx), /--port is a number from 1 to 65535/);
      assert.equal(await main([name, '--slots', '0'], ctx), 1, name);
      assert.match(text(ctx), /--slots is a whole number, 1 or more/);
      ctx.lines.length = 0;
      let waits = 0;
      assert.equal(await main([name, '--wait-on-error'], ctx, { waitForEnter: async () => { waits += 1; } }), 1, name);
      assert.match(text(ctx), NO_DOCKER);
      assert.equal(waits, 1);
      // whichever name was typed, the line names the one people read
      assert.ok(ctx.lines.includes('Then run this again: npx scrutifai start'), text(ctx));
    } finally { ctx.cleanup(); }
  }
});

test('no line of the tool names the old command: every sentence says npx scrutifai start', () => {
  const src = (dir: string): string[] => readdirSync(dir, { withFileTypes: true }).flatMap((d) => (d.isDirectory() ? src(join(dir, d.name)) : d.name.endsWith('.ts') ? [join(dir, d.name)] : []));
  for (const file of src(join(import.meta.dirname, '..', 'src'))) {
    assert.doesNotMatch(readFileSync(file, 'utf8'), /npx scrutifai up\b/, file);
  }
});

// -- no command ---------------------------------------------------------------------------------------------------

test('no command, a new PC, someone to ask: one question with two choices, and "1" takes the start route', async () => {
  const ctx = tempCtx({ platform: 'linux' }); // no Docker: the start route stops at its first check
  const asked = answers(ctx, '1');
  try {
    assert.equal(whyNoQuestion(ctx, false), null);
    assert.equal(await main([], ctx), 1);
    assert.deepEqual(asked, [WHERE_QUESTION]);
    assert.match(WHERE_QUESTION, /^Where should ScrutifAI run\?\n  1\. On this PC\b.*\n  2\. On ScrutifAI's servers\b.*\nType 1 or 2, then press Enter: $/);
    assert.ok(ctx.lines.includes('To start ScrutifAI on this PC another time, run: npx scrutifai start'), text(ctx));
    assert.match(text(ctx), NO_DOCKER); // the first check of `start`
    assert.equal(loadConfig(ctx).token, undefined); // nobody was signed in anywhere
    assert.deepEqual(ctx.opened, []);
  } finally { ctx.cleanup(); }
});

test('no command, a new PC, someone to ask: "2" signs in to ScrutifAI\'s servers and connects the tools, as before', async () => {
  const api = await startMockApi();
  const ctx = tempCtx();
  // the servers' address of this test, with no sign-in saved
  savePlace(ctx, 'cloud', { api: api.url, web: api.url });
  api.state.pendingPolls = 0;
  mkdirSync(join(ctx.home, '.cursor'), { recursive: true });
  const asked = answers(ctx, '2');
  try {
    assert.equal(whyNoQuestion(ctx, false), null);
    assert.equal(await main([], ctx), 0);
    assert.deepEqual(asked, [WHERE_QUESTION]);
    assert.ok(ctx.lines.includes("To use ScrutifAI's servers another time, run: npx scrutifai connect"), text(ctx));
    assert.equal(loadConfig(ctx).token, MOCK_TOKEN);
    assert.ok(ctx.lines.some((l) => /^  Cursor +added$/.test(l)), text(ctx));
    assert.doesNotMatch(text(ctx), NO_DOCKER);
  } finally { ctx.cleanup(); await api.close(); }
});

test('no command: the words of a choice count too, and an answer that is neither is asked again', async () => {
  const ctx = tempCtx({ platform: 'linux' });
  const asked = answers(ctx, '', 'both', 'On this PC');
  try {
    assert.equal(await main([], ctx), 1);
    assert.equal(asked.length, 3);
    assert.equal(ctx.lines.filter((l) => l === 'Type 1 for this PC, or 2 for ScrutifAI\'s servers.').length, 2);
    assert.match(text(ctx), NO_DOCKER);
  } finally { ctx.cleanup(); }
});

test('no command: three answers that are no choice change nothing, and the two commands are named', async () => {
  const ctx = tempCtx({ platform: 'linux' });
  const asked = answers(ctx, 'x', 'y', 'z');
  try {
    assert.equal(await main([], ctx), 1);
    assert.equal(asked.length, 3);
    assert.equal(ctx.lines[ctx.lines.length - 1], 'Nothing was chosen. For this PC, run: npx scrutifai start   For ScrutifAI\'s servers, run: npx scrutifai connect');
    assert.doesNotMatch(text(ctx), NO_DOCKER);
    assert.deepEqual(ctx.opened, []);
    assert.deepEqual(ctx.ran, []);
  } finally { ctx.cleanup(); }
});

test('no command, Ctrl+C at the question: nothing is started and nobody is signed in', async () => {
  const ctx = tempCtx({ platform: 'linux' });
  const ac = new AbortController();
  const asked: string[] = [];
  ctx.ask = async (q) => { asked.push(q); ac.abort(); return null; }; // what the terminal's question gives on Ctrl+C
  try {
    assert.equal(await main([], ctx, { signal: ac.signal }), 0);
    assert.equal(asked.length, 1);
    assert.deepEqual(ctx.lines, ['Stopped. Nothing was changed.']);
    assert.deepEqual(ctx.opened, []);
  } finally { ctx.cleanup(); }
});

test('no command where nobody can be asked (not a terminal): no question, it signs in and connects as before', async () => {
  const api = await startMockApi();
  api.state.pendingPolls = 0;
  // 1. a Ctx with nobody to ask at all, 2. a terminal's question that answers null because input or output is no terminal
  for (const how of ['no ask', 'ask gives null'] as const) {
    const ctx = tempCtx();
    savePlace(ctx, 'cloud', { api: api.url, web: api.url });
    mkdirSync(join(ctx.home, '.cursor'), { recursive: true });
    const asked = how === 'ask gives null' ? answers(ctx, null) : [];
    try {
      assert.equal(await main([], ctx), 0, how);
      assert.equal(loadConfig(ctx).token, MOCK_TOKEN, how);
      assert.ok(ctx.lines.some((l) => /^  Cursor +added$/.test(l)), text(ctx));
      // the question is one text handed to the terminal: with no terminal none of it is printed
      assert.ok(!text(ctx).includes('Where should ScrutifAI run?'), how);
      assert.ok(asked.length <= 1);
    } finally { ctx.cleanup(); }
  }
  await api.close();
});

test('no command on a PC where ScrutifAI has run: no question, the tools are connected to this PC with no sign-in. A settings file alone asks again', async () => {
  // 1. only the install's settings file is there (a start that did not finish), 2. this PC's address is saved (start got as far as running)
  for (const how of ['settings file', 'saved place', 'both'] as const) {
    const ctx = tempCtx({ env: { SCRUTIFAI_NO_BROWSER: '1' } });
    if (how !== 'saved place') {
      mkdirSync(join(ctx.home, '.scrutifai', 'local'), { recursive: true });
      writeFileSync(join(ctx.home, '.scrutifai', 'local', '.env'), 'SCRUTIFAI_PORT=8642\nSCRUTIFAI_LOCAL_TOKEN=' + 'a'.repeat(64) + '\n');
    }
    if (how !== 'settings file') saveLocalPlace(ctx, { api: 'http://127.0.0.1:9', web: 'http://127.0.0.1:9' });
    mkdirSync(join(ctx.home, '.cursor'), { recursive: true });
    ctx.ask = async () => { throw new Error(`asked although ScrutifAI is set up on this PC (${how})`); };
    try {
      // Only the settings file: a first start that did not get as far as running. Nothing says yet where ScrutifAI
      // should run, so the person is asked again and is not sent to the servers' sign-in.
      if (how === 'settings file') { assert.equal(whyNoQuestion(ctx, false), null, how); continue; }
      assert.equal(whyNoQuestion(ctx, false), 'this-pc', how);
      assert.equal(await main([], ctx), 0, text(ctx));
      // connect for this PC: no sign-in to the servers was started
      assert.ok(ctx.lines.includes('Adding ScrutifAI to the AI tools on this PC:'), text(ctx));
      assert.equal(loadConfig(ctx, 'cloud').token, undefined);
    } finally { ctx.cleanup(); }
  }
});

test('no command with a sign-in saved: no question, the tools are connected to ScrutifAI\'s servers', async () => {
  const ctx = tempCtx({ env: { SCRUTIFAI_NO_BROWSER: '1' } });
  saveConfig(ctx, { api: 'http://127.0.0.1:9', web: 'http://127.0.0.1:9', token: 'scr_saved' });
  mkdirSync(join(ctx.home, '.cursor'), { recursive: true });
  ctx.ask = async () => { throw new Error('asked although a sign-in is saved'); };
  try {
    assert.equal(whyNoQuestion(ctx, false), 'signed-in');
    assert.equal(await main([], ctx), 0, text(ctx));
    assert.ok(ctx.lines.some((l) => /^  Cursor +added$/.test(l)), text(ctx));
  } finally { ctx.cleanup(); }
});

test('no command with an option, or with a place or an address named for this one run: no question', async () => {
  const ctx = tempCtx();
  ctx.ask = async () => { throw new Error('asked although an option says what is wanted'); };
  mkdirSync(join(ctx.home, '.cursor'), { recursive: true });
  try {
    assert.equal(whyNoQuestion(ctx, true), 'option');
    // the dry run of connect, as before: it changes nothing and signs nobody in
    assert.equal(await main(['--dry-run', '--tool', 'cursor'], ctx), 0);
    assert.ok(ctx.lines.some((l) => /Sign in first/.test(l)), text(ctx));
    for (const name of ['SCRUTIFAI_PLACE', 'SCRUTIFAI_API', 'SCRUTIFAI_WEB']) {
      assert.equal(whyNoQuestion({ ...ctx, env: { [name]: name === 'SCRUTIFAI_PLACE' ? 'cloud' : 'http://127.0.0.1:9' } }, false), 'named', name);
    }
  } finally { ctx.cleanup(); }
});

test('connect is as it was: on a new PC it asks nothing and signs in to ScrutifAI\'s servers', async () => {
  const api = await startMockApi();
  const ctx = tempCtx();
  savePlace(ctx, 'cloud', { api: api.url, web: api.url });
  api.state.pendingPolls = 0;
  mkdirSync(join(ctx.home, '.cursor'), { recursive: true });
  ctx.ask = async () => { throw new Error('connect asked a question'); };
  try {
    assert.equal(await main(['connect'], ctx), 0);
    assert.equal(loadConfig(ctx).token, MOCK_TOKEN);
  } finally { ctx.cleanup(); await api.close(); }
});
