import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'

// The strings the wallet History rows use. A missing translation would show English.
const NEW_STRINGS = [
  'Sign-up credit',
  'Storage',
  'Adjustment by ScrutifAI',
  'Run',
  'Free credit',
  'Paid credit',
  'Earned credit',
  '{count} charges for the computer and the AI model',
  'Nothing yet.',
]
const LOCALES = ['ar-PS', 'ar-SD', 'so', 'tr', 'ur']

for (const lang of LOCALES) {
  test(`${lang} translates the wallet history and keeps its placeholder`, () => {
    const dict = JSON.parse(readFileSync(new URL(`./locales/${lang}.json`, import.meta.url), 'utf-8')) as Record<string, string>
    assert.deepEqual(NEW_STRINGS.filter((k) => !dict[k]?.trim()), [])
    assert.ok(dict['{count} charges for the computer and the AI model'].includes('{count}'))
  })
}
