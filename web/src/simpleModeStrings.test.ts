import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'

// Every string Simple mode added. A missing translation would show English to that language's users.
const NEW_STRINGS = ['Jobs', 'My templates', 'Explore', 'Show all settings, models and tools', 'See plans', 'My jobs', 'Me', 'Help', 'Feedback',
  'Waiting to start', 'Starting', 'Working', "You're in control", 'Finishing', 'Ready', "Stopped: this week's usage ran out", 'Stopped', 'Could not finish',
  'No jobs yet.', 'Start one from Home.',
  'Type it here', '+ Add a file or photo', 'Or tap one of these', 'See more ideas', 'I added these files: {names}', 'Adding {name}...',
  'Ready in: about {n} minutes', 'Start', 'Change something', 'What it will make', 'Files',
  'Quality', 'Basic', 'Good', 'Best', 'Simple jobs. May need fixing.', 'Most jobs.', 'Long or hard jobs.', 'Program', 'AI picks',
  'recommended', 'Before it starts', 'Just start', 'Ask me questions first', 'All settings', 'Remove', 'Done',
  'What the AI will do', 'about {n} minutes', 'Free', 'Search programs',
  'No files yet.', 'Starting...',
]
const LOCALES = ['ar-PS', 'ar-SD', 'so', 'tr', 'ur']

for (const lang of LOCALES) {
  test(`${lang} translates every Simple mode string`, () => {
    const dict = JSON.parse(readFileSync(new URL(`./locales/${lang}.json`, import.meta.url), 'utf-8')) as Record<string, string>
    const missing = NEW_STRINGS.filter((k) => !dict[k]?.trim())
    assert.deepEqual(missing, [])
  })
}
