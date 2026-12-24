import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'

// Every string the one chat added. A missing translation shows English.
const NEW_STRINGS = [
  'Passed to the AI working on your job', 'Will be passed on when you give the computer back', 'Will be passed on when the AI is ready', 'This was not passed on to the AI.', 'Hide screen', 'Hide', 'Full screen', 'Exit full screen', 'You are using the computer. The AI is waiting.', 'Type your message...', 'Getting a computer ready', 'Type', 'Chat', 'Open the chat', 'On the computer:', 'Backspace', 'Enter', 'More', 'Done',
]
const LOCALES = ['ar-PS', 'ar-SD', 'so', 'tr', 'ur']

for (const lang of LOCALES) {
  test(`${lang} translates every one chat string`, () => {
    const dict = JSON.parse(readFileSync(new URL(`./locales/${lang}.json`, import.meta.url), 'utf-8')) as Record<string, string>
    assert.deepEqual(NEW_STRINGS.filter((k) => !dict[k]?.trim()), [])
  })
}
