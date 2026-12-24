import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import {
  DELETE_ROW_CONFIRM, STRINGS, deleteTeam, earlierRecordings, heldLine, keptAll, leftLine, refusalOf, rowLeft, rowLine, shownEnded, startAgain, totalLine, whyLine,
  type ApiFn, type KeptState,
} from './teamContinue.ts'

const KEPT: KeptState = { kept: true, bytes: 3 * 1024 * 1024, can_start: true, why: null }

test('a team that keeps files says how much disk it holds', () => {
  assert.deepEqual(heldLine(KEPT), { key: 'This team keeps {size} on disk until you delete it.', vars: { size: '3 MB' } })
  assert.deepEqual(rowLine(KEPT), { key: '{size} kept on disk', vars: { size: '3 MB' } })
})

test('no disk line when nothing is kept or the size is not known', () => {
  assert.equal(heldLine({ ...KEPT, kept: false, bytes: null }), null)
  assert.equal(heldLine({ ...KEPT, bytes: null }), null)
  assert.equal(rowLine(null), null)
})

test('each refusal has its own plain line', () => {
  assert.equal(whyLine({ why: 'not_kept' })?.key, 'This team cannot be started again. It was made before teams kept their computers. Its saved files are below.')
  assert.deepEqual(whyLine({ why: 'no_room', needed: 3, free: 1 }), {
    key: 'Not enough computers are available. Needed: {needed}. Available: {free}. Stop another team, then try again.',
    vars: { needed: 3, free: 1 },
  })
  assert.deepEqual(whyLine({ why: 'files_missing', labels: ['W1', 'W2'] }), {
    key: 'This team cannot be started again. The kept files of {labels} are gone from the disk.',
    vars: { labels: 'W1, W2' },
  })
  assert.equal(whyLine({ why: 'host_away' })?.key, 'ScrutifAI cannot reach its computers. Check that Docker is running, then try again.')
  // Bigger than this PC runs at once: the Start a team form's own sentence.
  assert.deepEqual(whyLine({ why: 'pc_full', needed: 4, pc: 3 }), {
    key: 'This team needs {n} computers. This PC can run {max} at once.',
    vars: { n: 4, max: 3 },
  })
  assert.equal(whyLine({ why: 'something new' })?.key, 'Could not start the team again. Try again.')
  assert.equal(whyLine({ why: null }), null)
})

test('a running team has no line: the page shows it live', () => {
  assert.equal(whyLine({ why: 'running' }), null)
})

test('a refused start again is read from the error the server sent', () => {
  const none = { needed: undefined, free: undefined, labels: undefined, pc: undefined, kept_days: undefined, free_gb: undefined, min_gb: undefined }
  assert.deepEqual(refusalOf({ status: 409, body: { code: 'no_room', message: 'x', needed: 3, free: 2 } }), { ...none, why: 'no_room', needed: 3, free: 2 })
  assert.deepEqual(refusalOf({ status: 409, body: { code: 'pc_full', message: 'x', needed: 4, free: null, pc: 3 } }), { ...none, why: 'pc_full', needed: 4, free: null, pc: 3 })
  assert.deepEqual(refusalOf({ status: 409, body: { code: 'disk_low', message: 'x', free_gb: 3.2, min_gb: 5 } }), { ...none, why: 'disk_low', free_gb: 3.2, min_gb: 5 })
  assert.deepEqual(refusalOf({ status: 409, body: { code: 'not_kept', message: 'x', kept_days: 14 } }), { ...none, why: 'not_kept', kept_days: 14 })
  assert.deepEqual(refusalOf(new Error('network')), { ...none, why: 'other' })
})

function fakeApi(answers: Record<string, unknown>, calls: string[]): ApiFn {
  return (async (method: string, path: string, body?: unknown) => {
    calls.push(`${method} ${path}${body ? ` ${JSON.stringify(body)}` : ''}`)
    const a = answers[`${method} ${path}`]
    if (a instanceof Error) throw a
    return a
  }) as ApiFn
}

test('start again starts the computers, then asks this PC to start the agents', async () => {
  const calls: string[] = []
  const api = fakeApi(
    {
      'POST /teams/t1/start-again': { id: 't1', members: [] },
      'POST /local/requests': { id: 'r1' },
      'GET /local/requests/r1': { id: 'r1', kind: 'continue_team', status: 'done', message: 'Started 3 agents again.', result: null },
    },
    calls,
  )
  const seen: string[] = []
  const out = await startAgain(api, 't1', { thisPc: true, onStep: (s) => seen.push(s), sleep: async () => undefined })
  assert.deepEqual(calls, ['POST /teams/t1/start-again', 'POST /local/requests {"kind":"continue_team","payload":{"team_id":"t1"}}', 'GET /local/requests/r1'])
  assert.deepEqual(seen, ['computers', 'agents'])
  assert.deepEqual(out, { ok: true, agents: 'Started 3 agents again.' })
})

test('away from the PC it only starts the computers', async () => {
  const calls: string[] = []
  const out = await startAgain(fakeApi({ 'POST /teams/t1/start-again': { id: 't1' } }, calls), 't1', { thisPc: false })
  assert.deepEqual(calls, ['POST /teams/t1/start-again'])
  assert.deepEqual(out, { ok: true, agents: null })
})

test('a refused start asks nothing of the PC and says why', async () => {
  const calls: string[] = []
  const err = Object.assign(new Error('x'), { status: 409, body: { code: 'no_room', needed: 3, free: 0 } })
  const out = await startAgain(fakeApi({ 'POST /teams/t1/start-again': err }, calls), 't1', { thisPc: true })
  assert.deepEqual(calls, ['POST /teams/t1/start-again'])
  assert.deepEqual(out, { ok: false, refusal: { why: 'no_room', needed: 3, free: 0, labels: undefined, pc: undefined, kept_days: undefined, free_gb: undefined, min_gb: undefined } })
})

test('the team is started even when the PC cannot start its agents', async () => {
  const calls: string[] = []
  const api = fakeApi({ 'POST /teams/t1/start-again': { id: 't1' }, 'POST /local/requests': new Error('no helper') }, calls)
  const out = await startAgain(api, 't1', { thisPc: true })
  assert.deepEqual(out, { ok: true, agents: 'The computers are back. Start your agents yourself: this PC could not start them.' })
})

test('the kept state of every stopped team is read once, and a failed read is empty', async () => {
  const calls: string[] = []
  assert.deepEqual(await keptAll(fakeApi({ 'GET /kept-teams': { teams: { t1: KEPT } } }, calls)), { t1: KEPT })
  assert.deepEqual(await keptAll(fakeApi({ 'GET /kept-teams': new Error('404') }, calls)), {})
})

test('the earlier recordings are read from the server, and none is not an error', async () => {
  const calls: string[] = []
  const one = { label: 'Lead', n: 1, size: 8, ts: null, url: '/teams/t1/recordings/Lead/1?sig=x' }
  assert.deepEqual(await earlierRecordings(fakeApi({ 'GET /teams/t1/recordings': { recordings: [one] } }, calls), 't1'), [one])
  assert.deepEqual(calls, ['GET /teams/t1/recordings'])
  assert.deepEqual(await earlierRecordings(fakeApi({ 'GET /teams/t1/recordings': new Error('404') }, calls), 't1'), [])
})

// -- round 2: kept files do not pile up --

test('a stopped team says how long its files are kept', () => {
  assert.deepEqual(leftLine({ ...KEPT, days_left: 12 }), {
    key: 'Its files are kept for {n} more days. After that the team cannot be started again.',
    vars: { n: 12 },
  })
  assert.deepEqual(leftLine({ ...KEPT, days_left: 1 }), { key: 'Its files are kept for 1 more day. After that the team cannot be started again.' })
  assert.deepEqual(rowLeft({ ...KEPT, days_left: 12 }), { key: '{n} days left', vars: { n: 12 } })
  assert.deepEqual(rowLeft({ ...KEPT, days_left: 1 }), { key: '1 day left' })
  // Kept until the team is deleted (SCRUTIFAI_KEEP_DAYS=0), or nothing kept: no such line.
  for (const k of [KEPT, { ...KEPT, days_left: null }, { ...KEPT, kept: false, days_left: 3 }, null, undefined]) {
    assert.equal(leftLine(k), null)
    assert.equal(rowLeft(k), null)
  }
})

test('the disk line says "until you delete it" only when the files do not end by themselves', () => {
  assert.equal(heldLine(KEPT)?.key, 'This team keeps {size} on disk until you delete it.')
  assert.deepEqual(heldLine({ ...KEPT, days_left: 12 }), { key: 'This team keeps {size} on disk.', vars: { size: '3 MB' } })
})

test('a team whose files ended by themselves says for how long they were kept', () => {
  assert.deepEqual(whyLine({ why: 'not_kept', kept_days: 14 }), {
    key: 'This team cannot be started again. Its files were kept for {n} days after it stopped. Its saved files are below.',
    vars: { n: 14 },
  })
  assert.deepEqual(whyLine({ why: 'not_kept', kept_days: 1 }), {
    key: 'This team cannot be started again. Its files were kept for 1 day after it stopped. Its saved files are below.',
  })
  // A team from before teams kept their computers reads as before.
  assert.equal(whyLine({ why: 'not_kept', kept_days: null })?.key, 'This team cannot be started again. It was made before teams kept their computers. Its saved files are below.')
})

test('a nearly full disk has its own line with the free space', () => {
  assert.deepEqual(whyLine({ why: 'disk_low', free_gb: 3.2, min_gb: 5 }), {
    key: 'Not enough free disk space to start the computers. Free: {free} GB. Needed: {min} GB. Delete stopped teams you do not need, then try again.',
    vars: { free: 3.2, min: 5 },
  })
})

test('Home says how much disk the stopped teams keep in all', () => {
  const MB = 1024 * 1024
  const all = {
    a: { ...KEPT, bytes: 1024 * MB },
    b: { ...KEPT, bytes: 512 * MB },
    c: { kept: false, bytes: null, can_start: false, why: 'not_kept' }, // nothing kept
    d: { ...KEPT, bytes: null }, // kept, size not known
  }
  assert.deepEqual(totalLine(all), { key: 'Stopped teams keep {size} on this PC.', vars: { size: '1.5 GB' } })
  assert.equal(totalLine({ c: all.c }), null)
  assert.equal(totalLine({ d: all.d }), null)
  assert.equal(totalLine({}), null)
})

test('a stopped team that still keeps files is always on the list, past the six newest', () => {
  const rows = Array.from({ length: 9 }, (_, i) => ({ id: `t${i}` }))
  assert.deepEqual(shownEnded(rows, {}).map((r) => r.id), ['t0', 't1', 't2', 't3', 't4', 't5'])
  const kept = { t7: KEPT, t8: { kept: false, bytes: null, can_start: false, why: 'not_kept' } }
  assert.deepEqual(shownEnded(rows, kept).map((r) => r.id), ['t0', 't1', 't2', 't3', 't4', 't5', 't7'])
})

test('deleting a team removes it on the server, then tells this PC to forget it', async () => {
  const calls: string[] = []
  const api = fakeApi({ 'DELETE /teams/t1': { deleted: true }, 'POST /local/requests': { id: 'r1' } }, calls)
  assert.deepEqual(await deleteTeam(api, 't1', true), { ok: true })
  // The PC is asked and not waited for: the page moves on.
  assert.deepEqual(calls, ['DELETE /teams/t1', 'POST /local/requests {"kind":"forget_team","payload":{"team_id":"t1"}}'])
})

test('away from the PC, and when the PC cannot be asked, the delete still counts', async () => {
  const calls: string[] = []
  assert.deepEqual(await deleteTeam(fakeApi({ 'DELETE /teams/t1': {} }, calls), 't1', false), { ok: true })
  assert.deepEqual(calls, ['DELETE /teams/t1'])
  const noPc = fakeApi({ 'DELETE /teams/t1': {}, 'POST /local/requests': new Error('503') }, [])
  assert.deepEqual(await deleteTeam(noPc, 't1', true), { ok: true })
})

test('a delete the server refuses says why and asks the PC nothing', async () => {
  const calls: string[] = []
  const running = Object.assign(new Error('409'), { status: 409, body: { code: 'running', message: 'The team is running.' } })
  assert.deepEqual(await deleteTeam(fakeApi({ 'DELETE /teams/t1': running }, calls), 't1', true), { ok: false, line: 'Stop the team before you delete it.' })
  assert.deepEqual(await deleteTeam(fakeApi({ 'DELETE /teams/t1': new Error('network') }, calls), 't1', true), { ok: false, line: 'Could not delete the team. Try again.' })
  assert.deepEqual(calls, ['DELETE /teams/t1', 'DELETE /teams/t1'])
})

test('one confirm sentence for a delete, on the row and on the team page', () => {
  // the team page's Delete team asks with the row's sentence: kept files, chat, recordings, saved files
  assert.equal(STRINGS.filter((s) => /^Delete (this|the) team/.test(s)).length, 1)
  assert.ok(STRINGS.includes(DELETE_ROW_CONFIRM))
  assert.match(DELETE_ROW_CONFIRM, /kept files, its chat, its recordings and its saved files/)
  const page = readFileSync(new URL('./components/team/StartAgain.tsx', import.meta.url), 'utf-8')
  assert.match(page, /window\.confirm\(t\(DELETE_ROW_CONFIRM, \{ name \}\)\)/)
})
