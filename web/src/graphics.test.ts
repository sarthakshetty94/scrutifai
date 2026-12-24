import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import type { PcRequest } from './localAgents.ts'
import {
  LINES,
  NOTES,
  PC_LINES,
  SET_KIND,
  STATUS_KIND,
  askGraphics,
  canSwitch,
  modeFor,
  noteLine,
  setGraphics,
  stateLine,
  statusOf,
  wantedOn,
  type GraphicsStatus,
} from './graphics.ts'

// The graphics card switch of the Programs page (components/GraphicsSwitch.tsx): what it asks the user's own PC and
// what it reads back and says. The PC's side is cli/src/helper_graphics.ts with cli/src/graphics.ts. The PC here is a
// stand-in: nothing in these tests touches Docker.

const read = (p: string) => readFileSync(new URL(p, import.meta.url), 'utf-8').replace(/\r\n/g, '\n')
const noSleep = async () => {}
const PAGE = read('./components/GraphicsSwitch.tsx')
const PROGRAMS = read('./pages/Programs.tsx')
const CLI = read('../../cli/src/graphics.ts')

const st = (more: Partial<GraphicsStatus> = {}): GraphicsStatus => ({ mode: 'auto', possible: true, why: '', on: true, pending: false, ...more })
const answer = (s: GraphicsStatus) => ({ available: true, ...s })

type Answer = Partial<PcRequest> | Error
/** A stand-in for the server and the PC behind it: `pc` answers each request by its kind and payload. */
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
  const posts = () => calls.filter((c) => c.method === 'POST').map((c) => c.body)
  return { api, calls, posts }
}

test('the two kinds are the PC\'s own, and the page is on the Programs page', () => {
  assert.equal(STATUS_KIND, 'graphics_status')
  assert.equal(SET_KIND, 'graphics_set')
  const helper = read('../../cli/src/helper_graphics.ts')
  assert.ok(helper.includes(`export const GRAPHICS_STATUS = '${STATUS_KIND}'`))
  assert.ok(helper.includes(`export const GRAPHICS_SET = '${SET_KIND}'`))
  assert.match(PROGRAMS, /import GraphicsSwitch from '\.\.\/components\/GraphicsSwitch'/)
  assert.match(PROGRAMS, /<GraphicsSwitch \/>/)
})

test('statusOf reads the PC\'s answer, and gives no switch for a PC without one or an answer that is not a state', () => {
  assert.deepEqual(statusOf({ available: true, mode: 'auto', possible: true, why: '', on: true, pending: false }), st())
  assert.deepEqual(statusOf({ available: true, mode: 'off', possible: false, why: 'card', on: false, pending: false, extra: 'x' }),
    st({ mode: 'off', possible: false, why: 'card', on: false }))
  // a check that got no answer, and a reason the page does not know
  assert.deepEqual(statusOf({ available: true, mode: 'on', possible: null, why: 'new-reason', on: false, pending: true }),
    st({ mode: 'on', possible: null, why: '', on: false, pending: true }))
  for (const bad of [null, 'on', [], {}, { available: false }, { available: true }, { available: true, mode: 'maybe', on: true, pending: false },
    { available: true, mode: 'auto', on: 'yes', pending: false }, { available: true, mode: 'auto', on: true }]) {
    assert.equal(statusOf(bad), null, JSON.stringify(bad))
  }
})

test('the switch: its position is what the setting asks for, on sends auto and off sends off', () => {
  assert.equal(wantedOn(st()), true)
  assert.equal(wantedOn(st({ on: false })), false)
  assert.equal(wantedOn(st({ on: false, pending: true })), true, 'turned on, waiting for the next start')
  assert.equal(wantedOn(st({ mode: 'off', on: true, pending: true })), false, 'turned off, waiting for the next start')
  assert.equal(modeFor(true), 'auto')
  assert.equal(modeFor(false), 'off')
})

test('the switch cannot be moved only when it is off and this PC cannot do it', () => {
  assert.equal(canSwitch(st({ on: false, possible: false, why: 'system' })), false)
  assert.equal(canSwitch(st({ mode: 'off', on: false, possible: false, why: 'card' })), false)
  assert.equal(canSwitch(st()), true)
  assert.equal(canSwitch(st({ mode: 'off', on: false })), true)
  assert.equal(canSwitch(st({ on: false, possible: null, why: 'unknown' })), true, 'not known: the PC checks again when it is moved')
  // turned on by hand on a PC that did not pass: it can still be turned off
  assert.equal(canSwitch(st({ mode: 'on', possible: false, why: 'card' })), true)
})

test('the sentence next to the switch, word for word, in each state', () => {
  assert.equal(stateLine(st()), 'Graphics card computers are on. A team can give a worker a computer that uses the graphics card of this PC.')
  assert.equal(stateLine(st({ mode: 'off', on: false })), 'Graphics card computers are off.')
  assert.equal(stateLine(st({ on: false, possible: null, why: 'unknown' })), 'Graphics card computers are off.')
  assert.equal(stateLine(st({ on: false, possible: false, why: 'system' })), 'Graphics card computers are not possible on this PC.')
  assert.equal(stateLine(st({ mode: 'off', on: false, possible: false, why: 'card' })), 'Graphics card computers are not possible on this PC.')
  assert.equal(stateLine(st({ on: false, pending: true })), 'Graphics card computers turn on the next time ScrutifAI starts.')
  assert.equal(stateLine(st({ mode: 'off', on: true, pending: true })), 'Graphics card computers turn off the next time ScrutifAI starts.')
})

test('the second sentence: why it is not possible, that the check got no answer, or that it is on though the check did not pass', () => {
  assert.equal(noteLine(st()), '')
  assert.equal(noteLine(st({ mode: 'off', on: false })), '')
  assert.equal(noteLine(st({ on: false, possible: false, why: 'system' })), 'They need Windows with Docker Desktop set to use WSL 2.')
  assert.equal(noteLine(st({ on: false, possible: false, why: 'card' })),
    'Docker on this PC could not give a computer a graphics card. It works with an NVIDIA card and a current driver.')
  assert.equal(noteLine(st({ on: false, possible: false, why: '' })), '')
  assert.equal(noteLine(st({ on: false, possible: null, why: 'unknown' })),
    'Docker did not answer when ScrutifAI checked the graphics card. Start ScrutifAI again to check once more.')
  assert.equal(noteLine(st({ mode: 'off', on: false, possible: null, why: 'unknown' })), '', 'turned off by the owner: nothing to explain')
  assert.equal(noteLine(st({ mode: 'on', possible: false, why: 'card' })),
    'This PC did not pass the graphics card check, so a graphics card computer may not work.')
  assert.equal(noteLine(st({ on: false, pending: true })), '')
})

test('askGraphics: one status request, and the state it gives back', async () => {
  const pc = fakePc(() => [{ status: 'running' }, { status: 'done', result: answer(st({ mode: 'off', on: false })) }])
  const r = await askGraphics(pc.api, { sleep: noSleep })
  assert.deepEqual(r, { status: st({ mode: 'off', on: false }), line: '', failed: false })
  assert.deepEqual(pc.posts(), [{ kind: 'graphics_status', payload: {} }])
})

test('askGraphics: a PC with no install, a PC that does not answer and a server that refuses give no switch', async () => {
  const none = await askGraphics(fakePc(() => [{ status: 'done', result: { available: false } }]).api, { sleep: noSleep })
  assert.deepEqual(none, { status: null, line: '', failed: false })
  const closed = await askGraphics(fakePc(() => [{ status: 'failed', message: 'ScrutifAI\'s window on this PC is not open.' }]).api, { sleep: noSleep })
  assert.deepEqual(closed, { status: null, line: 'ScrutifAI\'s window on this PC is not open.', failed: true })
  const refused = await askGraphics(fakePc(() => [], { fail: new Error('Not Found') }).api, { sleep: noSleep })
  assert.deepEqual(refused, { status: null, line: 'Not Found', failed: true })
})

test('setGraphics: sends the one word, and gives back the state and no line when the change was made', async () => {
  const pc = fakePc((_kind, payload) => [{ status: 'running' }, { status: 'done', message: '', result: answer(st({ mode: payload.mode as 'off', on: false })) }])
  const r = await setGraphics(pc.api, 'off', { sleep: noSleep })
  assert.deepEqual(r, { status: st({ mode: 'off', on: false }), line: '', failed: false })
  assert.deepEqual(pc.posts(), [{ kind: 'graphics_set', payload: { mode: 'off' } }])
})

test('setGraphics while computers run: the PC\'s line says the change waits, and the state shows it as waiting, not as an error', async () => {
  const waits = st({ mode: 'off', on: true, pending: true })
  const pc = fakePc(() => [{ status: 'done', message: PC_LINES[4], result: answer(waits) }])
  const r = await setGraphics(pc.api, 'off', { sleep: noSleep })
  assert.deepEqual(r, { status: waits, line: 'Computers are running, so the change is made the next time ScrutifAI starts. The running computers are not touched.', failed: false })
  assert.equal(stateLine(r!.status!), 'Graphics card computers turn off the next time ScrutifAI starts.')
  assert.equal(wantedOn(r!.status!), false)
})

test('setGraphics that fails: the PC\'s sentence as an error, with the state it sent; a server that refuses; a page that was left', async () => {
  const kept = st({ mode: 'off', on: true, pending: true })
  const failed = await setGraphics(fakePc(() => [{ status: 'failed', message: PC_LINES[6], result: answer(kept) }]).api, 'off', { sleep: noSleep })
  assert.deepEqual(failed, { status: kept, line: PC_LINES[6], failed: true })
  const silent = await setGraphics(fakePc(() => [{ status: 'failed', message: '' }]).api, 'off', { sleep: noSleep })
  assert.deepEqual(silent, { status: null, line: 'That did not work. Try again.', failed: true })
  const refused = await setGraphics(fakePc(() => [], { fail: new Error('') }).api, 'auto', { sleep: noSleep })
  assert.deepEqual(refused, { status: null, line: 'That did not work. Try again.', failed: true })
  const left = { aborted: false }
  const gone = await setGraphics(fakePc(() => [{ status: 'running' }]).api, 'auto', { sleep: async () => { left.aborted = true }, signal: left })
  assert.equal(gone, null)
})

// -- the words ------------------------------------------------------------------------------------------------

const LABELS = ['Graphics card', 'Graphics card computers', 'Do it now']
const OWN = [...LABELS, ...Object.values(LINES), ...Object.values(NOTES), ...PC_LINES]
const SHARED = ['Working on this PC…', 'That did not work. Try again.']
const STRINGS = [...OWN, ...SHARED]

test('the sentences the page shares with the window of ScrutifAI are the PC\'s own, word for word', () => {
  const quoted = (s: string) => CLI.includes(`'${s.replace(/'/g, "\\'")}'`)
  assert.deepEqual(Object.values(NOTES).filter((s) => !quoted(s)), [])
  assert.deepEqual(PC_LINES.filter((s) => !quoted(s)), [])
  // and the page knows every sentence the PC can answer with
  const set = /export const SET_SAY = \{([\s\S]*?)\} as const/.exec(CLI)
  assert.ok(set)
  const said = [...set[1].matchAll(/: '((?:[^'\\]|\\.)*)'/g)].map((m) => m[1].replace(/\\'/g, "'"))
  assert.equal(said.length, 7)
  assert.deepEqual(said, [...PC_LINES])
})

test('every sentence the card shows through t() is in the list, so it is translated', () => {
  const shown = [...PAGE.matchAll(/\bt\(\s*'((?:[^'\\]|\\.)*)'/g)].map((m) => m[1].replace(/\\'/g, "'"))
  assert.deepEqual(shown.sort(), [...LABELS, 'Working on this PC…'].sort())
  assert.deepEqual(shown.filter((s) => !STRINGS.includes(s)), [])
  // the state, the note and the PC's line go through t() too
  assert.match(PAGE, /\{t\(stateLine\(status\)\)\}/)
  assert.match(PAGE, /\{t\(note\)\}/)
  assert.match(PAGE, /\{t\(line\)\}/)
})

test('the words are plain: graphics card, never GPU, and none of the words a person should not need', () => {
  for (const s of OWN) assert.doesNotMatch(s, /\bGPU\b|image|container|helper|npx|MCP|CLI|config|\.env|[—;]/i, s)
})

for (const lang of ['ar-PS', 'ar-SD', 'so', 'tr', 'ur']) {
  test(`${lang} translates every sentence of the graphics card card and keeps the names`, () => {
    const dict = JSON.parse(read(`./locales/${lang}.json`)) as Record<string, string>
    assert.deepEqual(STRINGS.filter((k) => !dict[k]?.trim()), [])
    for (const k of OWN) {
      for (const name of ['ScrutifAI', 'Docker Desktop', 'Docker', 'WSL 2', 'NVIDIA', 'Windows']) if (k.includes(name)) assert.ok(dict[k].includes(name), `${lang}: ${k}`)
      assert.notEqual(dict[k], k, `${lang}: ${k} is translated`)
      assert.doesNotMatch(dict[k], /\bGPU\b|npx|MCP/i, `${lang}: ${k}`)
    }
  })
}
