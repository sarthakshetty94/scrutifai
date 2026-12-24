import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'

// Every string that continuing a session added. A missing translation shows English.
const NEW_STRINGS = [
  'Continue',
  'Continue this session',
  'What should the agent do next? (optional)',
  'Saving this session…',
  'This session could not be saved, so it cannot be continued.',
  'This session can no longer be continued.',
  'Continued from an earlier session',
  'Earlier chat',
  "This week's usage has run out. Upgrade to continue now, or it will save and stop.",
  'See plans',
  "Stopped: this week's usage ran out",
  'Saving your work before the session ends.',
  "The agent's memory could not be restored. It got a summary of the earlier chat instead.",
  'Can continue',
  "Paused: this week's usage ran out",
  'Saving your work',
]
const LOCALES = ['ar-PS', 'ar-SD', 'so', 'tr', 'ur']

for (const lang of LOCALES) {
  test(`${lang} translates every continue-session string`, () => {
    const dict = JSON.parse(readFileSync(new URL(`./locales/${lang}.json`, import.meta.url), 'utf-8')) as Record<string, string>
    const missing = NEW_STRINGS.filter((k) => !dict[k]?.trim())
    assert.deepEqual(missing, [])
  })
}
