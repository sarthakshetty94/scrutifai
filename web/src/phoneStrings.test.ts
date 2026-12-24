import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'

// Every string the phone layout added (tabs, More, the New Run strip). A missing translation shows English.
const NEW_STRINGS = ['Home', 'More', 'Main', 'Custom', 'the agent chooses', 'Theme', 'Show the settings', 'Explore', 'My work', 'Ideas', 'Account', 'Templates', 'Runs you published as templates, with their status.']
const LOCALES = ['ar-PS', 'ar-SD', 'so', 'tr', 'ur']

for (const lang of LOCALES) {
  test(`${lang} translates every phone layout string`, () => {
    const dict = JSON.parse(readFileSync(new URL(`./locales/${lang}.json`, import.meta.url), 'utf-8')) as Record<string, string>
    const missing = NEW_STRINGS.filter((k) => !dict[k]?.trim())
    assert.deepEqual(missing, [])
  })
}
