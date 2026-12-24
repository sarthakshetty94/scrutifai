import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { GPU_STRINGS, gpuChoices, gpuOverrides } from './teamGpu.ts'

const free = { used: 0, max: 1, free: true }

test('the switch is preset to the Lead choice, and only one worker gets the one GPU', () => {
  const c = gpuChoices([{ label: 'W1', gpu: true }, { label: 'W2', gpu: true }, { label: 'W3' }], free, {})
  assert.deepEqual(c.W1, { on: true, disabled: false, note: false })
  assert.deepEqual(c.W2, { on: false, disabled: true, note: true }) // asked, but the one GPU went to W1
  assert.deepEqual(c.W3, { on: false, disabled: true, note: false })
})

test('the owner can move the GPU to another worker', () => {
  const c = gpuChoices([{ label: 'W1', gpu: true }, { label: 'W2' }], free, { W1: false, W2: true })
  assert.equal(c.W1.on, false)
  assert.equal(c.W1.note, false) // the owner turned it off: no note
  assert.equal(c.W2.on, true)
  assert.deepEqual(gpuOverrides(c), { W1: false, W2: true })
})

test('no GPU free: every switch off and disabled, the worker that asked shows the note', () => {
  for (const gpu of [{ used: 0, max: 1, free: false }, { used: 1, max: 1, free: false }, undefined]) {
    const c = gpuChoices([{ label: 'W1', gpu: true }, { label: 'W2' }], gpu, {})
    assert.deepEqual(c.W1, { on: false, disabled: true, note: true })
    assert.deepEqual(c.W2, { on: false, disabled: true, note: false })
  }
})

test('with nothing asked and a GPU free, every switch can be turned on', () => {
  const c = gpuChoices([{ label: 'W1' }, { label: 'W2' }], free, {})
  assert.equal(c.W1.disabled, false)
  assert.equal(c.W2.disabled, false)
})

test('a proposed sub-Lead has no GPU switch', () => {
  assert.deepEqual(Object.keys(gpuChoices([{ label: 'L1', role: 'lead', gpu: true }, { label: 'W1' }], free, {})), ['W1'])
})

for (const lang of ['ar-PS', 'ar-SD', 'so', 'tr', 'ur']) {
  test(`${lang} translates the GPU strings`, () => {
    const dict = JSON.parse(readFileSync(new URL(`./locales/${lang}.json`, import.meta.url), 'utf-8')) as Record<string, string>
    for (const k of GPU_STRINGS) assert.ok(dict[k]?.trim(), k)
  })
}

test('GpuSwitch passes only listed strings to t(), and shows no price', () => {
  const src = readFileSync(new URL('./components/team/GpuSwitch.tsx', import.meta.url), 'utf8')
  for (const [, k] of src.matchAll(/\bt\('((?:[^'\\]|\\.)*)'/g)) assert.ok((GPU_STRINGS as readonly string[]).includes(k), k)
  assert.match(src, /t\(GPU_NONE_FREE\)/)
  assert.doesNotMatch(src, /\b(cost|credits?|balance|price|pricing|wallet)\b|£|\$\d/i)
})
