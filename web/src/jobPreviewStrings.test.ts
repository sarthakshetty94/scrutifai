import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'

// Every string the pictures on My jobs added. A missing translation would show English to that language's users.
const NEW_STRINGS = ['Live', 'No files', 'more files', '1 file', '{n} files']
const LOCALES = ['ar-PS', 'ar-SD', 'so', 'tr', 'ur']

for (const lang of LOCALES) {
  test(`${lang} translates every My jobs picture string`, () => {
    const dict = JSON.parse(readFileSync(new URL(`./locales/${lang}.json`, import.meta.url), 'utf-8')) as Record<string, string>
    const missing = NEW_STRINGS.filter((k) => !dict[k]?.trim())
    assert.deepEqual(missing, [])
  })
}

test('My jobs picture translations keep the {n} placeholder', () => {
  for (const lang of LOCALES) {
    const dict = JSON.parse(readFileSync(new URL(`./locales/${lang}.json`, import.meta.url), 'utf-8')) as Record<string, string>
    assert.ok(dict['{n} files']?.includes('{n}'), lang)
  }
})
