import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'

// Every string the simple job page's continue screens added. A missing translation shows English.
const NEW_STRINGS = [
  "This week's usage has run out. Upgrade to continue now, or it will save and stop.",
  'See plans',
  'Saving your work before the job ends.',
  'Saving this job so the AI can pick up where it left off…',
  'Keep going',
]
const LOCALES = ['ar-PS', 'ar-SD', 'so', 'tr', 'ur']

for (const lang of LOCALES) {
  test(`${lang} translates every simple-job continue string`, () => {
    const dict = JSON.parse(readFileSync(new URL(`./locales/${lang}.json`, import.meta.url), 'utf-8')) as Record<string, string>
    const missing = NEW_STRINGS.filter((k) => !dict[k]?.trim())
    assert.deepEqual(missing, [])
  })
}
