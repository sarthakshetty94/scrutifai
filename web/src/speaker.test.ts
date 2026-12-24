import { test } from 'node:test'
import assert from 'node:assert/strict'
import { browserSpeaker, hashLabel, speakable, voiceFor, voiceGender, voicePool, type SynthLike, type UtteranceLike, type VoiceLike } from './speaker.ts'

const v = (name: string, lang: string, localService = true): VoiceLike => ({ name, lang, localService })
const LOCAL = [v('Microsoft David - English (United States)', 'en-US'), v('Microsoft Hazel - English (United Kingdom)', 'en-GB'), v('Microsoft Zira - English (United States)', 'en-US')]
const NATURAL = [
  v('Microsoft Aria Online (Natural) - English (United States)', 'en-US', false),
  v('Microsoft Ryan Online (Natural) - English (United Kingdom)', 'en-GB', false),
  v('Microsoft Sonia Online (Natural) - English (United Kingdom)', 'en-GB', false),
  v('Microsoft Guy Online (Natural) - English (United States)', 'en-US', false),
]
const OTHER = [v('Microsoft Tolga - Turkish (Turkey)', 'tr-TR'), v('Microsoft Emel Online (Natural) - Turkish (Turkey)', 'tr-TR', false)]
const LABELS = ['Lead', 'W1', 'W2', 'W3', 'L1', 'L1·W1', 'L1·W2', 'L2', 'L2·W1']

test('the hash of a label is stable', () => {
  assert.equal(hashLabel('Lead'), hashLabel('Lead'))
  assert.notEqual(hashLabel('W1'), hashLabel('W2'))
  assert.equal(hashLabel(''), 0x811c9dc5)
})

test('only English male voices are used, the natural or online ones alone when there are any', () => {
  assert.deepEqual(voicePool([...OTHER, ...LOCAL]).map((x) => x.name), ['Microsoft David - English (United States)'])
  assert.deepEqual(voicePool([...LOCAL, ...NATURAL, ...OTHER]).map((x) => x.name), [NATURAL[3].name, NATURAL[1].name])
  assert.deepEqual(voicePool(OTHER), [])
})

test('each member keeps its voice, whatever order the browser lists the voices in', () => {
  const all = [...LOCAL, ...NATURAL, ...OTHER]
  for (const label of LABELS) {
    const a = voiceFor(label, all, LABELS)
    const b = voiceFor(label, [...all].reverse(), LABELS)
    assert.deepEqual(a, b, label)
    assert.deepEqual(voiceFor(label, all, LABELS), a, label)
    assert.match(a.voice!.name, /Natural/, label)
  }
})

test('members that share a voice get their own pitch or rate', () => {
  const one = [LOCAL[0]]
  const team = ['Lead', 'W1', 'W2']
  const sounds = team.map((l) => voiceFor(l, one, team)).map((x) => `${x.voice!.name}|${x.pitch}|${x.rate}`)
  assert.equal(new Set(sounds).size, team.length)
  // Alone on its voice: the voice as it is.
  assert.deepEqual(voiceFor('Lead', one, ['Lead']), { voice: one[0], pitch: 1, rate: 1 })
})

test('no English voice: the browser default, still with a steady pitch', () => {
  const a = voiceFor('W1', OTHER)
  assert.equal(a.voice, null)
  assert.deepEqual(voiceFor('W1', OTHER), a)
})

test('code, links and paths become something speakable', () => {
  assert.equal(speakable('Saved it to /home/agent/team/renders/f1.png for you.'), 'Saved it to f1.png for you.')
  assert.equal(speakable('See data/grants.csv and C:\\Users\\me\\out\\report.docx'), 'See grants.csv and report.docx')
  assert.equal(speakable('Use one and/or two.'), 'Use one and/or two.')
  assert.equal(speakable('Look at https://example.com/a/b?c=1 now'), 'Look at a link now')
  assert.equal(speakable('Run this:\n```python\nprint(1)\n```\nthen tell me'), 'Run this: (code in the chat) then tell me')
  assert.equal(speakable('Call `go()` first'), 'Call go() first')
  assert.equal(speakable('The id is 3f9a8c7e1b2d4f6a8c0e2b4d6f8a0c2e4b6d8f0a12'), 'The id is a long code')
  assert.equal(speakable('## Done\n**All** files are in'), 'Done All files are in')
})

test('a long reply is read whole, never cut off', () => {
  const long = Array.from({ length: 40 }, (_, i) => `Sentence number ${i} is here.`).join(' ')
  const out = speakable(long)
  assert.equal(out, long)
  assert.ok(!out.includes('the rest is in the chat'))
  assert.equal(speakable('Short.'), 'Short.')
})

// A fake speechSynthesis: `endAll` ends what was queued.
function fakeSynth(voices: VoiceLike[]) {
  const s = {
    queued: [] as UtteranceLike[],
    cancels: 0,
    getVoices: () => voices,
    speak(u: UtteranceLike) {
      s.queued.push(u)
    },
    cancel() {
      s.cancels += 1
      const q = s.queued
      s.queued = []
      q.forEach((u) => u.onerror?.())
    },
    endAll() {
      const q = s.queued
      s.queued = []
      q.forEach((u) => u.onend?.())
    },
  }
  return s satisfies SynthLike & { endAll(): void }
}
const utter = (text: string): UtteranceLike => ({ text, lang: '', voice: null, pitch: 1, rate: 1, onend: null, onerror: null })

test("the browser speaker reads each sentence in the member's voice and ends when they are read", async () => {
  const synth = fakeSynth([...LOCAL, ...NATURAL])
  const sp = browserSpeaker(synth, utter, () => LABELS)
  let ended = false
  const p = sp.speak('First part. Second part!', 'W1').then(() => (ended = true))
  assert.equal(sp.speaking, true)
  assert.deepEqual(synth.queued.map((u) => u.text), ['First part.', 'Second part!'])
  const want = voiceFor('W1', [...LOCAL, ...NATURAL], LABELS)
  assert.equal(synth.queued[0].voice, want.voice)
  assert.equal(synth.queued[1].pitch, want.pitch)
  synth.endAll()
  await p
  assert.equal(ended, true)
  assert.equal(sp.speaking, false)
})

test('stop silences the browser speaker at once', async () => {
  const synth = fakeSynth(LOCAL)
  const sp = browserSpeaker(synth, utter, () => [])
  const p = sp.speak('Something long.', 'Lead')
  sp.stop()
  await p
  assert.equal(sp.speaking, false)
  assert.ok(synth.cancels >= 1)
  assert.deepEqual(synth.queued, [])
})

// Owner rule: agents speak with male voices only.
test('voiceGender tells known male and female voices apart', () => {
  for (const n of ['Microsoft David - English (United States)', 'Microsoft Ryan Online (Natural) - English (United Kingdom)', 'Microsoft Guy Online (Natural) - English (United States)', 'Google UK English Male', 'Daniel', 'Microsoft George - English (United Kingdom)']) assert.equal(voiceGender(n), 'male', n)
  for (const n of ['Microsoft Zira - English (United States)', 'Microsoft Hazel - English (United Kingdom)', 'Microsoft Aria Online (Natural) - English (United States)', 'Microsoft Sonia Online (Natural) - English (United Kingdom)', 'Google UK English Female', 'Google US English', 'Samantha', 'Microsoft Jenny Online (Natural) - English (United States)']) assert.notEqual(voiceGender(n), 'male', n)
  for (const n of ['Microsoft Zira - English (United States)', 'Microsoft Sonia Online (Natural) - English (United Kingdom)', 'Google UK English Female', 'Samantha']) assert.equal(voiceGender(n), 'female', n)
  assert.equal(voiceGender('Mystery Voice'), 'unknown')
})

test('every member gets a male voice when the browser lists any', () => {
  const all = [...LOCAL, ...NATURAL, ...OTHER]
  for (const label of LABELS) assert.match(voiceFor(label, all, LABELS).voice!.name, /David|Ryan|Guy/, label)
  for (const label of LABELS) assert.match(voiceFor(label, [...LOCAL, v('Microsoft Mark - English (United States)', 'en-US')], LABELS).voice!.name, /David|Mark/, label)
})

test('no known male voice: an unknown one, never a female one', () => {
  const unknown = v('Mystery Voice', 'en-GB')
  for (const label of LABELS) assert.equal(voiceFor(label, [LOCAL[1], LOCAL[2], unknown], LABELS).voice, unknown, label)
  for (const label of LABELS) assert.equal(voiceFor(label, [LOCAL[1], LOCAL[2], NATURAL[0]], LABELS).voice, null, label) // browser default
})

test('members never get a raised pitch', () => {
  const one = [LOCAL[0]]
  const team = ['Lead', 'W1', 'W2', 'W3', 'L1', 'L2', 'L3', 'L4']
  for (const l of team) assert.ok(voiceFor(l, one, team).pitch <= 1, l)
  for (const l of team) assert.ok(voiceFor(l, [], team).pitch <= 1, l)
})
