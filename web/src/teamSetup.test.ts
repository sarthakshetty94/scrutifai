import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { SETUP_STRINGS, english, formError, formFrom, formSize, formText, setupBody, setupPill, startedLine, type Msg } from './teamSetup.ts'

const en = (m: Msg | null) => (m ? english(m) : null)

const base = { id: 't', name: 'T', created_at: null, stopped_at: null, pins: [], messages: [] }
const lead = { label: 'Lead', role: 'lead', run_id: 'r0', status: 'running' }
const layout = { sub_leads: 2, workers_each: 3, lead_workers: 0, gpu: true }

test('the form starts from the saved set-up', () => {
  const f = formFrom({ ...base, members: [lead], layout, setup: { auto_start: true, models: ['claude-opus-5-5'] } })
  assert.deepEqual(f, { sub_leads: 2, workers_each: 3, lead_workers: 0, gpu: true, models: ['claude-opus-5-5'], auto_start: true })
})

test('with no set-up the form starts as a Lead with 2 workers, auto start on, any model', () => {
  const f = formFrom({ ...base, members: [lead] })
  assert.deepEqual(f, { sub_leads: 0, workers_each: 0, lead_workers: 2, gpu: false, models: null, auto_start: true })
})

test('size and text count every computer', () => {
  const f = { sub_leads: 2, workers_each: 3, lead_workers: 0, gpu: true, models: null, auto_start: true }
  assert.equal(formSize(f), 9)
  assert.equal(formText(f), '9 computers: the Lead, 2 sub-Leads, 6 workers, 1 with a GPU')
  assert.equal(formText({ ...f, sub_leads: 0, workers_each: 0, lead_workers: 1, gpu: false }), '2 computers: the Lead, 1 worker')
})

test('errors: too big, workers each with no sub-Leads, no model picked', () => {
  const f = { sub_leads: 3, workers_each: 3, lead_workers: 0, gpu: false, models: null, auto_start: true }
  assert.equal(en(formError(f, 13)), null)
  assert.equal(en(formError(f, 9)), 'This needs 13 computers. Your limit is 9.')
  assert.equal(en(formError({ ...f, sub_leads: 0 }, 13)), 'Workers per sub-Lead needs at least 1 sub-Lead.')
  assert.equal(en(formError({ ...f, models: [] }, 13)), 'Pick at least one model, or Any connected model.')
})

test('the body puts the models inside the layout only when picked', () => {
  const f = { sub_leads: 2, workers_each: 3, lead_workers: 0, gpu: true, models: null, auto_start: false }
  assert.deepEqual(setupBody(f), { layout: layout, auto_start: false })
  assert.deepEqual(setupBody({ ...f, models: ['m1'] }), { layout: { ...layout, models: ['m1'] }, auto_start: false })
})

test('the header button, and the panel never opens by itself', () => {
  const on = { ...base, members: [lead], layout, setup: { auto_start: true, models: null } }
  assert.equal(setupPill(on), 'Auto start on')
  assert.equal(setupPill({ ...on, setup: { auto_start: false, models: null } }), 'Auto start off')
  assert.equal(setupPill({ ...base, members: [lead] }), 'Set up team')
  const panel = readFileSync(new URL('./components/team/SetupPanel.tsx', import.meta.url), 'utf8')
  assert.match(panel, /useState\(false\) \/\/ opened by its button only/)
})

test('the started line counts computers against the set-up', () => {
  const members = [lead, { label: 'L1', role: 'sublead', run_id: 'r1', status: 'starting' }]
  assert.equal(en(startedLine({ ...base, members, layout, setup: { auto_start: true, models: null } })), '2 of 9 computers started. The rest start by themselves when their Lead proposes them.')
  assert.equal(en(startedLine({ ...base, members, layout, setup: { auto_start: false, models: null } })), '2 of 9 computers started. You press Start workers for each proposal.')
  assert.equal(en(startedLine({ ...base, members })), null)
  const eleven = Array.from({ length: 11 }, (_, i) => ({ label: `M${i}`, role: 'worker', run_id: `r${i}`, status: 'running' }))
  assert.match(en(startedLine({ ...base, members: eleven, layout, setup: { auto_start: true, models: null } }))!, /^11 of 11 computers started/)
})

for (const lang of ['ar-PS', 'ar-SD', 'so', 'tr', 'ur']) {
  test(`${lang} translates the set-up strings`, () => {
    const dict = JSON.parse(readFileSync(new URL(`./locales/${lang}.json`, import.meta.url), 'utf-8')) as Record<string, string>
    for (const k of SETUP_STRINGS) assert.ok(dict[k]?.trim(), k)
  })
}

test('the Set-up panel passes only listed strings to t(), and shows no price', () => {
  const src = readFileSync(new URL('./components/team/SetupPanel.tsx', import.meta.url), 'utf8')
  for (const m of src.matchAll(/\bt\('((?:[^'\\]|\\.)*)'|\bt\("((?:[^"\\]|\\.)*)"/g)) {
    const k = m[1] ?? m[2]
    assert.ok((SETUP_STRINGS as readonly string[]).includes(k), k)
  }
  const lib = readFileSync(new URL('./teamSetup.ts', import.meta.url), 'utf8')
  for (const [, k] of lib.matchAll(/(?:key: |tr\()'((?:[^'\\]|\\.)*)'/g)) assert.ok((SETUP_STRINGS as readonly string[]).includes(k), k)
  for (const f of [src, lib]) assert.doesNotMatch(f, /\b(cost|credits?|balance|price|pricing|wallet)\b|£|\$\d/i)
})
