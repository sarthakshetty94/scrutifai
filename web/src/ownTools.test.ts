import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { TOOLS, toolsFor } from './connect.ts'
import type { PcRequest } from './localAgents.ts'
import {
  ADD_KIND,
  ADDED_ROW,
  NOT_ADDED,
  STATUS_KIND,
  TOO_MANY,
  UNKNOWN_TOOL,
  addPayload,
  addTool,
  askTools,
  foundFirst,
  notAddedLine,
  onThisPc,
  ownToolsOf,
  tabFor,
  type OwnTool,
} from './ownTools.ts'

// Contract C5 (Open Edition Work/briefs/T6-easy-start.md): the two requests the box sends to the user's own PC and the
// answers it reads. The PC here is a stand-in: nothing in these tests touches a real tool.

const read = (p: string) => readFileSync(new URL(p, import.meta.url), 'utf-8')
const noSleep = async () => {}

// What `connect_status` answers: every tool the PC's command knows, in its own order (cli/src/connect/targets.ts).
const PC_TOOLS: OwnTool[] = [
  { id: 'claude-code', name: 'Claude Code', found: true },
  { id: 'claude-desktop', name: 'Claude Desktop', found: false },
  { id: 'codex', name: 'Codex', found: true },
  { id: 'gemini', name: 'Gemini CLI', found: false },
  { id: 'cursor', name: 'Cursor', found: false },
  { id: 'vscode', name: 'VS Code', found: true },
  { id: 'windsurf', name: 'Windsurf', found: false },
  { id: 'opencode', name: 'opencode', found: true },
]

type Answer = Partial<PcRequest> | Error
/** A stand-in for the server and the PC behind it. `pc` answers a request by its kind and payload. */
function fakePc(pc: (kind: string, payload: Record<string, unknown>) => Answer[], post: { fail?: Error } = {}) {
  const calls: { method: string; path: string; body?: unknown }[] = []
  let answers: Answer[] = []
  let kind = ''
  let i = 0
  const api = async <T>(method: string, path: string, body?: unknown): Promise<T> => {
    calls.push({ method, path, body })
    if (method === 'POST') {
      if (post.fail) throw post.fail
      const b = body as { kind: string; payload: Record<string, unknown> }
      kind = b.kind
      answers = pc(b.kind, b.payload)
      i = 0
      return { id: 'r1' } as T
    }
    const a = answers[Math.min(i++, answers.length - 1)]
    if (a instanceof Error) throw a
    return { id: 'r1', kind, status: 'queued', message: '', result: null, ...a } as T
  }
  return { api, calls }
}

/** The helper of the contract: the list for `connect_status`, and for `connect_tool` the two message texts. */
function helper(works: (id: string) => boolean) {
  return (kind: string, payload: Record<string, unknown>): Answer[] => {
    if (kind === 'connect_status') return [{ status: 'running' }, { status: 'done', message: '', result: { tools: PC_TOOLS } }]
    if (kind !== 'connect_tool') return [{ status: 'failed', message: 'This version of ScrutifAI on your PC cannot do that. Update ScrutifAI and try again.' }]
    const tool = PC_TOOLS.find((x) => x.id === payload.target)
    if (!tool) return [{ status: 'failed', message: 'ScrutifAI does not know that tool.' }]
    const ok = works(tool.id)
    const result = { id: tool.id, name: tool.name, ok, manual: !ok, changed: ok }
    return ok
      ? [{ status: 'running' }, { status: 'done', message: `ScrutifAI is added to ${tool.name}.`, result }]
      : [{ status: 'failed', message: `ScrutifAI could not add itself to ${tool.name} on this PC. Set it up by hand below.`, result }]
  }
}

test('the two kinds and the payload are the contract\'s: connect_status with {}, connect_tool with { target }', () => {
  assert.equal(STATUS_KIND, 'connect_status')
  assert.equal(ADD_KIND, 'connect_tool')
  assert.deepEqual(addPayload('codex'), { target: 'codex' })
  // `tool` is kept for the four agent tools (cli/src/agents/validate.ts checkPayload): the field here is `target`
  assert.equal('tool' in addPayload('codex'), false)
})

test('the two message texts of the contract', () => {
  assert.equal(NOT_ADDED, 'ScrutifAI could not add itself to {name} on this PC. Set it up by hand below.')
  assert.equal(UNKNOWN_TOOL, 'ScrutifAI does not know that tool.')
  // the PC's sentence when the user has as many sign-ins as they may have (cli/src/helper_connect.ts TOO_MANY)
  assert.equal(TOO_MANY, 'You have too many sign-ins for your tools. Revoke one in the list below, then try again.')
  assert.equal(ADDED_ROW, 'Added. Open {name} and type: Use ScrutifAI to …')
})

test('ownToolsOf reads the PC\'s list, keeps its order and drops anything that is not a tool', () => {
  assert.deepEqual(ownToolsOf({ tools: PC_TOOLS }), PC_TOOLS)
  assert.deepEqual(ownToolsOf({ tools: [null, 5, { id: 'x' }, { id: 'codex', name: 'Codex' }, { id: 'codex', name: 'Codex', found: 'yes' }, PC_TOOLS[2]] }), [PC_TOOLS[2]])
  assert.deepEqual(ownToolsOf({ tools: 'no' }), [])
  assert.deepEqual(ownToolsOf(null), [])
  assert.deepEqual(ownToolsOf(undefined), [])
  // one row per tool, and an id that is not a plain id never becomes a request
  assert.deepEqual(ownToolsOf({ tools: [PC_TOOLS[0], PC_TOOLS[0]] }), [PC_TOOLS[0]])
  assert.deepEqual(ownToolsOf({ tools: [{ id: '../x', name: 'X', found: true }, { id: '', name: 'X', found: true }, { id: 'codex', name: '', found: true }] }), [])
})

test('foundFirst: the tools this PC has come first, each group in the PC\'s order', () => {
  assert.deepEqual(foundFirst(PC_TOOLS).map((x) => x.id), ['claude-code', 'codex', 'vscode', 'opencode', 'claude-desktop', 'gemini', 'cursor', 'windsurf'])
  assert.deepEqual(foundFirst([]), [])
  assert.equal(foundFirst(PC_TOOLS).length, PC_TOOLS.length)
})

test('askTools sends connect_status with an empty payload and gives the list, found ones first', async () => {
  const pc = fakePc(helper(() => true))
  const seen: string[] = []
  const end = await askTools(pc.api, { sleep: noSleep, onUpdate: (r) => seen.push(r.status) })
  assert.deepEqual(pc.calls[0], { method: 'POST', path: '/local/requests', body: { kind: 'connect_status', payload: {} } })
  assert.deepEqual(end.tools?.map((x) => x.id), ['claude-code', 'codex', 'vscode', 'opencode', 'claude-desktop', 'gemini', 'cursor', 'windsurf'])
  assert.deepEqual([end.line, end.failed], ['', false])
  assert.deepEqual(seen, ['running', 'done'])
})

test('askTools: when the PC does not answer, the box says what the agents box says', async () => {
  const notOpen = "ScrutifAI's window on this PC is not open. Start ScrutifAI again, keep its window open, then try again."
  const closed = await askTools(fakePc(() => [{ status: 'queued' }, { status: 'failed', message: notOpen }]).api, { sleep: noSleep })
  assert.deepEqual(closed, { tools: null, line: notOpen, failed: true })
  // an older ScrutifAI on the PC does not know the request: its own words are shown
  const old = await askTools(fakePc(() => [{ status: 'failed', message: 'This version of ScrutifAI on your PC cannot do that. Update ScrutifAI and try again.' }]).api, { sleep: noSleep })
  assert.equal(old.line, 'This version of ScrutifAI on your PC cannot do that. Update ScrutifAI and try again.')
  // a failure with no words
  assert.deepEqual(await askTools(fakePc(() => [{ status: 'failed' }]).api, { sleep: noSleep }), { tools: null, line: 'That did not work. Try again.', failed: true })
  // the server does not take the request
  assert.deepEqual(await askTools(fakePc(() => [], { fail: new Error('Not Found') }).api, { sleep: noSleep }), { tools: null, line: 'Not Found', failed: true })
  // an answer with no tool in it is not shown as an empty list
  assert.deepEqual(await askTools(fakePc(() => [{ status: 'done', result: { tools: [] } }]).api, { sleep: noSleep }), { tools: null, line: 'That did not work. Try again.', failed: true })
})

test('askTools: a page that was left says nothing', async () => {
  const gone = { aborted: false }
  const end = await askTools(fakePc(() => [{ status: 'queued' }]).api, { signal: gone, sleep: async () => { gone.aborted = true } })
  assert.deepEqual(end, { tools: null, line: '', failed: false })
})

test('addTool sends connect_tool with the tool\'s id as target, and a done answer makes the row Added', async () => {
  const pc = fakePc(helper(() => true))
  const lines: string[] = []
  const row = await addTool(pc.api, PC_TOOLS[2], { sleep: noSleep, onUpdate: (r) => lines.push(r.status) })
  assert.deepEqual(pc.calls[0], { method: 'POST', path: '/local/requests', body: { kind: 'connect_tool', payload: { target: 'codex' } } })
  assert.deepEqual(row, { step: 'added' })
  assert.deepEqual(lines, ['running', 'done'])
})

test('addTool: a failed answer shows the PC\'s message and asks for the by-hand part', async () => {
  const row = await addTool(fakePc(helper(() => false)).api, PC_TOOLS[7], { sleep: noSleep })
  // the contract's sentence is known, so it is shown in the reader's language with the tool's name put in
  assert.deepEqual(row, { step: 'failed', line: { text: NOT_ADDED, vars: { name: 'opencode' } }, byHand: true })
  // a tool the PC does not know
  const unknown = await addTool(fakePc(helper(() => true)).api, { id: 'emacs', name: 'Emacs', found: true }, { sleep: noSleep })
  assert.deepEqual(unknown, { step: 'failed', line: { text: UNKNOWN_TOOL }, byHand: true })
})

test('addTool: a request the server does not take fails in the row, and the by-hand part stays as it is', async () => {
  const row = await addTool(fakePc(() => [], { fail: new Error('Not Found') }).api, PC_TOOLS[0], { sleep: noSleep })
  assert.deepEqual(row, { step: 'failed', line: { text: 'Not Found' }, byHand: false })
  const blank = await addTool(fakePc(() => [], { fail: new Error('') }).api, PC_TOOLS[0], { sleep: noSleep })
  assert.deepEqual(blank, { step: 'failed', line: { text: 'That did not work. Try again.' }, byHand: false })
})

test('addTool: a page that was left changes no row', async () => {
  const gone = { aborted: false }
  assert.equal(await addTool(fakePc(() => [{ status: 'running' }]).api, PC_TOOLS[0], { signal: gone, sleep: async () => { gone.aborted = true } }), null)
})

test('notAddedLine: the PC\'s own words, the contract\'s sentence when there are none', () => {
  const r = (message: string): PcRequest => ({ id: 'r', kind: 'connect_tool', status: 'failed', message, result: null })
  assert.deepEqual(notAddedLine(r('ScrutifAI could not add itself to Codex on this PC. Set it up by hand below.'), 'Codex'), { text: NOT_ADDED, vars: { name: 'Codex' } })
  assert.deepEqual(notAddedLine(r(''), 'Codex'), { text: NOT_ADDED, vars: { name: 'Codex' } })
  assert.deepEqual(notAddedLine(r("ScrutifAI's window on this PC is not open."), 'Codex'), { text: "ScrutifAI's window on this PC is not open." })
  // a fixed sentence with no name in it is its own key, so it is shown in the reader's language
  assert.deepEqual(notAddedLine(r(TOO_MANY), 'Codex'), { text: TOO_MANY })
  // the sentence for another tool is not this tool's sentence: it is shown as it came
  assert.deepEqual(notAddedLine(r('ScrutifAI could not add itself to Cursor on this PC. Set it up by hand below.'), 'Codex'), {
    text: 'ScrutifAI could not add itself to Cursor on this PC. Set it up by hand below.',
  })
})

test('nothing the box reads or shows holds a token', async () => {
  // the PC's answer has no token in it (the contract), and the box keeps only the row's state
  const pc = fakePc(helper(() => true))
  const row = await addTool(pc.api, PC_TOOLS[0], { sleep: noSleep })
  assert.doesNotMatch(JSON.stringify([row, pc.calls.map((c) => c.body)]), /scr_|Bearer|token/i)
  const box = read('./components/o1/OwnTools.tsx')
  assert.ok(!/localStorage|sessionStorage/.test(box))
  assert.ok(!/\.result\b/.test(box), 'the box shows nothing from the answer but the list and the row state')
})

test('onThisPc: the open edition, signed in, at an address on this PC', () => {
  assert.equal(onThisPc(true, true, 'http://127.0.0.1:8642'), true)
  assert.equal(onThisPc(true, true, 'http://localhost:5183'), true)
  assert.equal(onThisPc(true, true, 'http://[::1]:8642'), true)
  assert.equal(onThisPc(true, false, 'http://127.0.0.1:8642'), false) // signed out: the PC takes no request
  assert.equal(onThisPc(true, true, 'https://scrutifai.example.org'), false) // an open install on a server
  assert.equal(onThisPc(true, true, 'http://192.168.1.5:8642'), false)
  assert.equal(onThisPc(false, true, 'http://localhost:5183'), false) // a hosted build on a developer's PC
  assert.equal(onThisPc(false, true, 'https://app.scrutifai.com'), false)
})

test('tabFor: the by-hand tab of a tool, one to one with the PC\'s ids', () => {
  for (const id of ['claude-code', 'claude-desktop', 'codex', 'gemini', 'cursor', 'vscode', 'windsurf', 'opencode']) assert.equal(tabFor(id, TOOLS), id)
  // on the user's own PC the Claude Desktop tab is not offered (it is claude.ai's set-up): the tab for any tool is
  const local = toolsFor('http://127.0.0.1:8642/mcp', true)
  assert.equal(tabFor('claude-desktop', local), 'any')
  assert.equal(tabFor('codex', local), 'codex')
  assert.equal(tabFor('emacs', local), 'any')
  assert.equal(tabFor('codex', []), null)
})

test('every tool the PC\'s command knows has a row name the page does not make up', () => {
  // the PC's list is the source: the box shows `name` as it came
  const box = read('./components/o1/OwnTools.tsx')
  assert.match(box, /<strong>\{tool\.name\}<\/strong>/)
  assert.ok(!/toolName\(|TOOLS\b/.test(box))
  const targets = read('../../cli/src/connect/targets.ts')
  for (const tool of PC_TOOLS) assert.ok(targets.includes(`id: '${tool.id}'`) && targets.includes(`name: '${tool.name}'`), tool.id)
})

// ---- the box and the page ---------------------------------------------------------------------------------------------

test('the box asks the PC for the list, adds with one button a tool, and tells the page', () => {
  const box = read('./components/o1/OwnTools.tsx')
  assert.match(box, /askTools\(api, /)
  assert.match(box, /addTool\(api, tool, /)
  assert.match(box, /t\('Use ScrutifAI inside your own AI tool'\)/)
  assert.match(box, /t\('Optional\. For people who already work in Claude Code, Codex or another tool\.'\)/)
  assert.match(box, /t\('Not found on this PC'\)/)
  assert.match(box, /t\(ADDED_ROW, \{ name: tool\.name \}\)/)
  assert.match(box, /t\(row\.line\.text, row\.line\.vars\)/)
  // a tool that is not on this PC has no button, and one button works at a time
  assert.match(box, /tool\.found && row\?\.step !== 'added' && \(/)
  assert.match(box, /disabled=\{busy !== ''\}/)
  assert.match(box, /if \(row\.step === 'failed' && row\.byHand\) onByHand\(tool\.id\)/)
  // the box has an address of its own on the page
  assert.match(box, /<section className="pr-card" id="own-tools">/)
  assert.match(box, /if \(row\.step === 'added'\) onAdded\(\)/)
})

test('the Connect page on this PC: agents, then the box, then the by-hand part closed, then the tokens', () => {
  const page = read('./pages/Connect.tsx')
  assert.match(page, /const local = onThisPc\(OPEN_EDITION, signedIn, location\.origin\)/)
  const at = (s: string) => {
    const i = page.indexOf(s)
    assert.ok(i > 0, s)
    return i
  }
  const order = [
    at('{OPEN_EDITION && signedIn && <LocalAgents />}'),
    at('<OwnTools '),
    at('<details className="pr-byhand"'),
    at("<summary>{t('Set it up by hand')}</summary>"),
    at('{byHandCards}'),
    at('</details>'),
    at('<Tokens '),
  ]
  assert.deepEqual(order, [...order].sort((a, b) => a - b))
  // closed until asked for: a link that names a tool (Home's chips) or a tool that could not be added opens it
  assert.match(page, /useState\(\(\) => new URLSearchParams\(location\.search\)\.has\('tool'\)\)/)
  assert.match(page, /<details className="pr-byhand" open=\{byHand\} onToggle=\{\(e\) => setByHand\(e\.currentTarget\.open\)\}>/)
  assert.match(page, /const tab = tabFor\(id, tools\)\s*if \(tab\) pick\(tab\)\s*setByHand\(true\)/)
  // everywhere else the two cards are on the page as before, with no box
  assert.match(page, /\{local \? \(/)
  assert.match(page, /\) : \(\s*byHandCards\s*\)\}/)
  // a tool that was added shows in the list of connected tools at once
  assert.match(page, /onAdded=\{\(\) => setAdded\(\(n\) => n \+ 1\)\}/)
  assert.match(page, /\[signedIn, refresh\]/)
})

// ---- every sentence is shown through t() and translated ----------------------------------------------------------------

const STRINGS = [
  'Use ScrutifAI inside your own AI tool',
  'Optional. For people who already work in Claude Code, Codex or another tool.',
  'Not found on this PC',
  'Adding…',
  'Added. Open {name} and type: Use ScrutifAI to …',
  'ScrutifAI could not add itself to {name} on this PC. Set it up by hand below.',
  'ScrutifAI does not know that tool.',
  'You have too many sign-ins for your tools. Revoke one in the list below, then try again.',
  // shared with other boxes
  'Add',
  'Try again',
  'Asking this PC…',
  'That did not work. Try again.',
  'Working on this PC…',
  "Waiting for ScrutifAI's window on this PC. Keep that window open while you use ScrutifAI.",
]
const NEW = STRINGS.slice(0, 8)
const BOX = read('./components/o1/OwnTools.tsx')
const LOGIC = read('./ownTools.ts') + read('./localAgents.ts')

test('every sentence in the list is in the box or in the logic files', () => {
  const inSource = (s: string) => [BOX, LOGIC].some((src) => src.includes(`'${s.replace(/'/g, "\\'")}'`))
  assert.deepEqual(STRINGS.filter((s) => !inSource(s)), [])
})

test('every sentence the box shows through t() is in the list, so it is translated', () => {
  const shown = [...BOX.matchAll(/\bt\(\s*'((?:[^'\\]|\\.)*)'/g)].map((m) => m[1].replace(/\\'/g, "'"))
  assert.ok(shown.length >= 6)
  assert.deepEqual(shown.filter((s) => !STRINGS.includes(s)), [])
  for (const s of [ADDED_ROW, NOT_ADDED, UNKNOWN_TOOL, TOO_MANY]) assert.ok(STRINGS.includes(s), s)
  // the lines the logic makes (the wait, why there is no list) are kept in English and shown through t() too
  assert.match(BOX, /setLine\(progressLine\(u, ms\)\)/)
  assert.match(BOX, /setAdding\(progressLine\(u, ms\)\)/)
  assert.match(BOX, /\{t\(line\)\}/)
  assert.match(BOX, /\{t\(adding\)\}/)
})

test('the new sentences are plain: none of the words a person should not need', () => {
  for (const s of NEW) assert.doesNotMatch(s, /MCP|OAuth|token|CLI|config|[—;]/i, s)
})

for (const lang of ['ar-PS', 'ar-SD', 'so', 'tr', 'ur']) {
  test(`${lang} translates every sentence of the own-tools box and keeps its placeholders`, () => {
    const dict = JSON.parse(read(`./locales/${lang}.json`)) as Record<string, string>
    assert.deepEqual(STRINGS.filter((k) => !dict[k]?.trim()), [])
    assert.deepEqual(STRINGS.filter((k) => (k.match(/\{\w+\}/g) ?? []).some((v) => !dict[k].includes(v))), [])
    // names stay as they are, and so does the sentence the user types into their tool
    for (const k of STRINGS) for (const name of ['ScrutifAI', 'Claude Code', 'Codex', 'Use ScrutifAI to …']) {
      if (k.includes(name)) assert.ok(dict[k].includes(name), `${lang}: ${k}`)
    }
    for (const k of NEW) assert.doesNotMatch(dict[k], /MCP|OAuth|CLI/i, `${lang}: ${k}`)
  })
}
