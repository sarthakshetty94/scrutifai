import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'

// Every string the Simple New Run view added. A missing translation would show English to that language's users.
const NEW_STRINGS = [
  'Simple',
  'Advanced',
  'Page mode',
  'How much effort?',
  'Free',
  'Normal',
  'Best',
  'Short, simple jobs. Free.',
  'Most jobs. Good balance.',
  'Long or hard jobs. Uses more of your week.',
  'Set up for your job. Pick a card to change it.',
  'Custom settings. Pick a card to change them, or open Advanced.',
  'Software: the agent chooses',
  'Software: {name} (picked for your job)',
  'Software: {name}',
  'Pick one myself',
  'Change',
  'What do you want done?',
  'No people, characters or music in what the agent makes.',
  'Do not ask the agent to make people, characters or music: no human figures, faces, bodies or voices, real or made-up, no likeness of a real person, no characters from films, games, comics or brands you do not own, and no music or songs.',
  'Uses a computer with a GPU, for 3D work, which uses more of your week. Open Advanced to change it.',
  'Uses two AI models, one that plans and one that does the work, which uses more of your week. Open Advanced to change it.',
  'The agent asks you a few questions before it starts. Open Advanced to change it.',
  'Pick how much effort',
  'Pick how much effort the agent puts in, from lightest to strongest. Advanced at the top shows every setting.',
  'You are ready. Press New run, describe your task in plain words, pick how much effort, and watch the agent work live.',
  'Change them below, or open Advanced for every setting.',
  'The agent starts right away without asking you questions. Open Advanced to change it.',
  'Press New run in the top bar to start from nothing. Write what the agent should do in the box, in plain words.',
]
const LOCALES = ['ar-PS', 'ar-SD', 'so', 'tr', 'ur']

for (const lang of LOCALES) {
  test(`${lang} translates every Simple New Run string`, () => {
    const dict = JSON.parse(readFileSync(new URL(`./locales/${lang}.json`, import.meta.url), 'utf-8')) as Record<string, string>
    const missing = NEW_STRINGS.filter((k) => !dict[k]?.trim())
    assert.deepEqual(missing, [])
  })
}

test('translations keep the {name} placeholder', () => {
  for (const lang of LOCALES) {
    const dict = JSON.parse(readFileSync(new URL(`./locales/${lang}.json`, import.meta.url), 'utf-8')) as Record<string, string>
    for (const k of NEW_STRINGS.filter((s) => s.includes('{'))) {
      const ph = k.match(/\{\w+\}/)![0]
      assert.ok(dict[k]?.includes(ph), `${lang}: ${k}`)
    }
  }
})
