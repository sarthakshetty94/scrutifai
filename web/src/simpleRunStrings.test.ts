import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'

// Every string Simple mode's job page added. A missing translation would show English to that language's users.
const NEW_STRINGS = [
  'Watch the AI work',
  'Stop this job',
  'Stop this job? Files made so far are kept.',
  'Stop job',
  'Keep going',
  'About {n} minutes left',
  'Taking a little longer than expected',
  'Getting started',
  'Waiting for a free computer (number {n} in line)',
  'You can close the app.',
  "We'll email you when it's ready.",
  'Message the AI...',
  'Add a file or photo',
  'Use the computer myself',
  'Type a password safely',
  'The AI needs you',
  'You added: {names}',
  'Your {title} is ready',
  "Your job stopped: this week's usage ran out. Files made so far are below.",
  'Your job could not finish',
  'Your job stopped',
  'Open',
  'Save',
  'Was this what you wanted?',
  'Yes',
  'Fix something',
  'Continue chat',
  'What should be different?',
  'What should the AI do next?',
  'Working for {time}',
  'Back',
  'This job made no files.',
  'Thank you.',
  'Turn your phone sideways to use the computer.',
  'You are in control. The AI is waiting.',
  'Give back to AI',
  'Note for the AI (optional)',
  'Type a password',
  "The job's timer keeps running while you use it.",
  'Keyboard',
  'Zoom',
  'Move',
  'The recording is paused. You can type your password.',
]
const LOCALES = ['ar-PS', 'ar-SD', 'so', 'tr', 'ur']

for (const lang of LOCALES) {
  test(`${lang} translates every Simple job page string`, () => {
    const dict = JSON.parse(readFileSync(new URL(`./locales/${lang}.json`, import.meta.url), 'utf-8')) as Record<string, string>
    const missing = NEW_STRINGS.filter((k) => !dict[k]?.trim())
    assert.deepEqual(missing, [])
  })
}
