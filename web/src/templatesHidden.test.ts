import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { templatesVisible, type Catalog } from './api.ts'

test('templates are hidden until the catalog says they are visible', () => {
  assert.equal(templatesVisible(null), false)
  assert.equal(templatesVisible({} as Catalog), false)
  assert.equal(templatesVisible({ templates_visible: false } as Catalog), false)
  assert.equal(templatesVisible({ templates_visible: true } as Catalog), true)
})

// Copy shown instead of the template wording while templates are hidden. A missing translation would show English.
const NEW_STRINGS = [
  'Earned',
  'Preparing your job. It starts by itself in a few minutes.',
  'Why did I earn credit?',
  'When you rate a job as good, its method (the scripts and steps, never your files or results, with personal details removed) can help similar jobs for other people run faster. Each time that happens you earn a share as earned credit.',
  'Your runs are private unless you enter one in a challenge. Runs are recorded. Before you type a password, use "Pause recording and enter password" so the recording and the agent do not see it.',
  'your challenge entries are taken down, and your comments are removed',
  'Please read and accept our terms. They explain how plans, runs and recordings work.',
]
for (const lang of ['ar-PS', 'ar-SD', 'so', 'tr', 'ur']) {
  test(`${lang} translates the copy shown while templates are hidden`, () => {
    const dict = JSON.parse(readFileSync(new URL(`./locales/${lang}.json`, import.meta.url), 'utf-8')) as Record<string, string>
    assert.deepEqual(NEW_STRINGS.filter((k) => !dict[k]?.trim()), [])
  })
}
