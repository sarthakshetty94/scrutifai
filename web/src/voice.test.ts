import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { joinSpoken, voiceLang, voiceProblem } from './voice.ts'

test('voice typing listens in the tried languages only', () => {
  assert.equal(voiceLang('tr', 'en-GB'), 'tr-TR')
  assert.equal(voiceLang('en', undefined), 'en-GB')
  assert.equal(voiceLang('en', 'tr-TR'), 'en-GB')
  assert.equal(voiceLang('so', 'so-SO'), null)
  assert.equal(voiceLang('ar-SD', 'ar'), null)
  assert.equal(voiceLang('ur', 'ur-PK'), null)
})

test("English is heard in the browser's own kind of English", () => {
  assert.equal(voiceLang('en', 'en-US'), 'en-US')
  assert.equal(voiceLang('en', 'en'), 'en-GB')
})

test('spoken words go after what was in the box', () => {
  assert.equal(joinSpoken('', ' make a poster '), 'make a poster')
  assert.equal(joinSpoken('Hello', 'make a poster'), 'Hello make a poster')
  assert.equal(joinSpoken('Hello\n', 'make a poster'), 'Hello\nmake a poster')
  assert.equal(joinSpoken('Hello', '  '), 'Hello')
})

test('silence and our own stop are not shown as problems', () => {
  assert.equal(voiceProblem('no-speech'), null)
  assert.equal(voiceProblem('aborted'), null)
  assert.equal(voiceProblem('not-allowed'), 'blocked')
  assert.equal(voiceProblem('service-not-allowed'), 'blocked')
  assert.equal(voiceProblem('network'), 'failed')
  assert.equal(voiceProblem('audio-capture'), 'failed')
})

// Every string voice typing added. A missing translation shows English.
const NEW_STRINGS = [
  'Speak instead of typing',
  'Stop listening',
  'Listening... Your browser sends your voice to its maker to turn it into text.',
  'The microphone is blocked. Allow it in your browser settings.',
  'Voice typing is not working right now. Please type instead.',
]
const LOCALES = ['ar-PS', 'ar-SD', 'so', 'tr', 'ur']

for (const lang of LOCALES) {
  test(`${lang} translates every voice typing string`, () => {
    const dict = JSON.parse(readFileSync(new URL(`./locales/${lang}.json`, import.meta.url), 'utf-8')) as Record<string, string>
    assert.deepEqual(NEW_STRINGS.filter((k) => !dict[k]?.trim()), [])
  })
}
