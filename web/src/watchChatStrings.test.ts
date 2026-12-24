import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'

// Every string the watch chat's step lines and typing dots added. A missing translation shows English.
const NEW_STRINGS = [
  'Clicked', 'Double-clicked', 'Typed "{text}"', 'Pressed {keys}', 'Scrolled up', 'Scrolled down', 'Scrolled sideways',
  'Dragged', 'Looked at the screen', 'Zoomed in to read', 'Looked for buttons and menus', 'Did {n} steps on the screen',
  'Did several steps on the screen', 'Opened {app}', 'Closed {app}', 'Waited for {name}', 'Waited for the window',
  'Checked {name}', 'Ran {name}', 'Ran a command', 'Wrote {name}', 'Changed {name}', 'Read {name}', 'Looked through files',
  'Read a web page', 'Searched the web', 'Updated its plan', 'Gave part of the work to a helper', 'Read its notes',
  '{step} (did not work)', 'Show earlier steps ({n})', 'The AI is working',
]
const LOCALES = ['ar-PS', 'ar-SD', 'so', 'tr', 'ur']

for (const lang of LOCALES) {
  test(`${lang} translates every watch chat string and keeps its placeholders`, () => {
    const dict = JSON.parse(readFileSync(new URL(`./locales/${lang}.json`, import.meta.url), 'utf-8')) as Record<string, string>
    const missing = NEW_STRINGS.filter((k) => !dict[k]?.trim())
    assert.deepEqual(missing, [])
    const lost = NEW_STRINGS.filter((k) => (k.match(/\{\w+\}/g) ?? []).some((v) => !dict[k].includes(v)))
    assert.deepEqual(lost, [])
  })
}
