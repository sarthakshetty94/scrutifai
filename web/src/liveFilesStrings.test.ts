import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'

// Every string that adding files to a live run added. A missing translation shows English.
const NEW_STRINGS = [
  'Add files',
  'Drop files to give them to the agent',
  'Added to the run: {names}',
  'The run has ended. The files are saved in Files.',
  'You added: {names}',
]
const LOCALES = ['ar-PS', 'ar-SD', 'so', 'tr', 'ur']

for (const lang of LOCALES) {
  test(`${lang} translates every live-run file string`, () => {
    const dict = JSON.parse(readFileSync(new URL(`./locales/${lang}.json`, import.meta.url), 'utf-8')) as Record<string, string>
    const missing = NEW_STRINGS.filter((k) => !dict[k]?.trim())
    assert.deepEqual(missing, [])
  })
}
