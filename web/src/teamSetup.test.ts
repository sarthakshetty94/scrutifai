import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { SETUP_STRINGS, english, formError, formFrom, formSize, formText, isDeep, setupBody, setupPill, startedLine, type Msg } from './teamSetup.ts'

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

// ---- the experimental third level (ScrutifAI on your own PC): group Leads per sub-Lead, workers per group Lead ----

const deep = { sub_leads: 3, workers_each: 3, lead_workers: 3, gpu: false, group_leads: 3, group_workers: 3, models: null, auto_start: true }
const limits = { pc: 20, plain: 16, deep: 20 }

test('third level: size, text and body count the group Leads and their workers', () => {
  assert.equal(formSize(deep), 52)
  assert.equal(formText(deep), '52 computers: the Lead, 3 sub-Leads, 9 group Leads, 39 workers')
  const small = { ...deep, sub_leads: 1, workers_each: 0, lead_workers: 0, group_leads: 1, group_workers: 2 }
  assert.equal(formSize(small), 5)
  assert.equal(formText(small), '5 computers: the Lead, 1 sub-Lead, 1 group Lead, 2 workers')
  assert.deepEqual(setupBody(small).layout, { sub_leads: 1, workers_each: 0, lead_workers: 0, gpu: false, group_leads: 1, group_workers: 2 })
  // no group Leads: the body is the ordinary one, so the server stores the team as it always did
  assert.deepEqual(setupBody({ ...small, group_leads: 0, group_workers: 0 }).layout, { sub_leads: 1, workers_each: 0, lead_workers: 0, gpu: false })
  assert.equal(isDeep(small), true)
  assert.equal(isDeep({ ...small, group_leads: 0 }), false)
  assert.equal(isDeep(layout), false)
})

test('third level: the form starts from a saved bigger team', () => {
  const saved = { sub_leads: 2, workers_each: 1, lead_workers: 0, gpu: false, group_leads: 2, group_workers: 3 }
  const f = formFrom({ ...base, members: [lead], layout: saved, setup: { auto_start: true, models: null } })
  assert.deepEqual(f, { ...saved, models: null, auto_start: true })
  assert.equal(formSize(f), 21)
  assert.equal(en(startedLine({ ...base, members: [lead], layout: saved, setup: { auto_start: true, models: null } })), '1 of 21 computers started. The rest start by themselves when their Lead proposes them.')
})

test('third level: errors name the PC when it is the limit, and the group rules', () => {
  const f = { ...deep, sub_leads: 2, workers_each: 0, lead_workers: 0, group_leads: 2, group_workers: 3 } // 19
  assert.equal(en(formError(f, 52, limits)), null)
  assert.equal(en(formError({ ...f, sub_leads: 3 }, 52, limits)), 'This team needs 28 computers. This PC can run 20 at once.')
  assert.equal(en(formError({ ...f, sub_leads: 0 }, 52, limits)), 'Group Leads need at least 1 sub-Lead.')
  assert.equal(en(formError({ ...f, group_leads: 0 }, 52, limits)), 'Workers per group Lead needs at least 1 group Lead.')
  // a team without the choice is held to the ordinary size, whatever the open team's own number says
  const plain = { sub_leads: 3, workers_each: 3, lead_workers: 3, gpu: false, models: null, auto_start: true } // 16
  assert.equal(en(formError(plain, 16, limits)), null)
  assert.equal(en(formError(plain, 16, { pc: 10, plain: 10, deep: 10 })), 'This team needs 16 computers. This PC can run 10 at once.')
  assert.equal(en(formError({ ...plain, group_leads: 1, group_workers: 0 }, 16, { pc: null, plain: 16, deep: 18 })), 'This needs 19 computers. Your limit is 18.')
  // no limits in the feed (ScrutifAI's servers): the feed's own number, as before
  assert.equal(en(formError(plain, 13)), 'This needs 16 computers. Your limit is 13.')
})

test('third level: the panel shows the choice only when the feed says this is your own PC', () => {
  const panel = readFileSync(new URL('./components/team/SetupPanel.tsx', import.meta.url), 'utf8')
  assert.match(panel, /\{feed\.limits && \(/)
  assert.match(panel, /t\('Bigger team \(experimental\)'\)/)
  assert.match(panel, /t\('Every member is an AI agent that uses your own AI subscription\. A team of this size is not tested yet\.'\)/)
  assert.match(panel, /formError\(form, feed\.seats\?\.max, feed\.limits\)/)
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
