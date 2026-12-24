import { test, mock, beforeEach, afterEach } from 'node:test'
import assert from 'node:assert/strict'
import { HandsFree, SILENCE_MS, handsFreeOffered, newToRead, readAloud, voicePartner, type RecognitionLike } from './handsFree.ts'
import { voiceLang } from './voice.ts'
import type { Speaker } from './speaker.ts'
import type { TeamMember, TeamMessage } from './team.ts'

// A fake of the browser's SpeechRecognition: `hear` delivers results as Chrome does (everything since start).
class FakeRecognition implements RecognitionLike {
  lang = ''
  continuous = false
  interimResults = false
  onresult: RecognitionLike['onresult'] = null
  onerror: RecognitionLike['onerror'] = null
  onend: RecognitionLike['onend'] = null
  started = false
  aborted = false
  start() {
    this.started = true
  }
  stop() {
    this.onend?.()
  }
  abort() {
    this.aborted = true
  }
  hear(...parts: string[]) {
    this.onresult?.({ results: parts.map((t) => [{ transcript: t }]) })
  }
  get live() {
    return this.started && !this.aborted
  }
}

// A fake Speaker: it speaks until `end()` or `stop()`.
function fakeSpeaker() {
  let finish: (() => void) | null = null
  const s = {
    spoken: [] as [string, string][],
    stops: 0,
    get speaking() {
      return finish !== null
    },
    speak(text: string, member: string) {
      s.spoken.push([text, member])
      return new Promise<void>((resolve) => {
        finish = () => {
          finish = null
          resolve()
        }
      })
    },
    stop() {
      s.stops += 1
      finish?.()
    },
    end() {
      finish?.()
    },
  }
  return s satisfies Speaker & { end(): void }
}

const flush = () => new Promise<void>((r) => setImmediate(r))

function setup(sendResult: boolean | (() => Promise<boolean>) = true) {
  const recs: FakeRecognition[] = []
  const sent: string[] = []
  const heard: string[] = []
  const speaker = fakeSpeaker()
  const hf = new HandsFree({
    lang: 'en-GB',
    makeRecognition: () => {
      const r = new FakeRecognition()
      recs.push(r)
      return r
    },
    speaker,
    heard: (t) => heard.push(t),
    send: async (t) => {
      sent.push(t)
      return typeof sendResult === 'function' ? sendResult() : sendResult
    },
  })
  const rec = () => recs[recs.length - 1]
  const listening = () => recs.filter((r) => r.live).length
  return { hf, recs, rec, sent, heard, speaker, listening }
}

beforeEach(() => mock.timers.enable({ apis: ['setTimeout'] }))
afterEach(() => mock.timers.reset())

test('hands-free listens in English, continuously, with words as they come', () => {
  const { hf, rec } = setup()
  hf.start()
  assert.equal(rec().lang, 'en-GB')
  assert.equal(rec().continuous, true)
  assert.equal(rec().interimResults, true)
  assert.equal(rec().live, true)
})

test('a pause of 1.5 s after speaking sends the words, then listening resumes', async () => {
  const { hf, rec, recs, sent, heard, listening } = setup()
  hf.start()
  rec().hear('hello ', 'team')
  assert.deepEqual(heard, ['hello team'])
  mock.timers.tick(SILENCE_MS - 1)
  assert.deepEqual(sent, [])
  mock.timers.tick(1)
  assert.deepEqual(sent, ['hello team'])
  assert.equal(recs[0].aborted, true) // nothing more goes into the message being sent
  await flush()
  assert.equal(recs.length, 2)
  assert.equal(listening(), 1)
  rec().hear('next one')
  assert.equal(heard.at(-1), 'next one') // the sent words are gone
})

test('more speech restarts the silence timer', () => {
  const { hf, rec, sent } = setup()
  hf.start()
  rec().hear('make a')
  mock.timers.tick(1000)
  rec().hear('make a', ' poster')
  mock.timers.tick(1000)
  assert.deepEqual(sent, [])
  mock.timers.tick(500)
  assert.deepEqual(sent, ['make a poster'])
})

test('empty speech sends nothing', () => {
  const { hf, rec, sent } = setup()
  hf.start()
  mock.timers.tick(5000)
  rec().hear('   ')
  mock.timers.tick(5000)
  assert.deepEqual(sent, [])
})

test('words sent or cleared by hand are not sent again', () => {
  const { hf, rec, recs, sent, heard } = setup()
  hf.start()
  rec().hear('typed send')
  hf.clear()
  mock.timers.tick(SILENCE_MS * 2)
  assert.deepEqual(sent, [])
  assert.equal(recs.length, 2) // the words still on their way are dropped
  rec().hear('fresh')
  assert.equal(heard.at(-1), 'fresh')
})

test('words heard before the browser restarts listening are kept', () => {
  const { hf, rec, recs, sent } = setup()
  hf.start()
  rec().hear('first part')
  rec().stop() // Chrome ended recognition by itself
  assert.equal(recs.length, 2)
  rec().hear('second part')
  mock.timers.tick(SILENCE_MS)
  assert.deepEqual(sent, ['first part second part'])
})

test('words that could not be sent are kept for the next pause', async () => {
  const { hf, rec, sent } = setup(false)
  hf.start()
  rec().hear('try this')
  mock.timers.tick(SILENCE_MS)
  await flush()
  rec().hear('again')
  mock.timers.tick(SILENCE_MS)
  assert.deepEqual(sent, ['try this', 'try this again'])
})

test('switching off stops listening and sends nothing more', () => {
  const { hf, rec, sent, listening } = setup()
  hf.start()
  rec().hear('half a sentence')
  hf.stop()
  mock.timers.tick(5000)
  assert.deepEqual(sent, [])
  assert.equal(listening(), 0)
})

test('a blocked microphone switches hands-free off', () => {
  const problems: unknown[] = []
  const recs: FakeRecognition[] = []
  const hf = new HandsFree({
    lang: 'en-GB',
    makeRecognition: () => {
      const r = new FakeRecognition()
      recs.push(r)
      return r
    },
    speaker: fakeSpeaker(),
    heard: () => {},
    send: async () => true,
    failed: (p) => problems.push(p),
  })
  hf.start()
  recs[0].onerror?.({ error: 'no-speech' })
  assert.equal(hf.on, true)
  recs[0].onerror?.({ error: 'not-allowed' })
  assert.equal(hf.on, false)
  assert.deepEqual(problems, ['blocked'])
})

// ---- R1 echo ----

test('R1: listening pauses while a reply is read and resumes after it ends', async () => {
  const { hf, recs, speaker, listening } = setup()
  hf.start()
  assert.equal(listening(), 1)
  hf.say('The plan is ready.', 'Lead')
  assert.deepEqual(speaker.spoken, [['The plan is ready.', 'Lead']])
  assert.equal(hf.speaking, true)
  assert.equal(listening(), 0)
  assert.equal(recs[0].aborted, true)
  speaker.end()
  await flush()
  assert.equal(hf.speaking, false)
  assert.equal(listening(), 1)
  assert.equal(recs.length, 2)
})

test('the reply being read and its member are known while the voice plays, for the page to show', async () => {
  const { hf, speaker } = setup()
  hf.start()
  assert.equal(hf.reading, null)
  hf.say('On it.', 'W3')
  assert.deepEqual(hf.reading, { text: 'On it.', member: 'W3' })
  speaker.end()
  await flush()
  assert.equal(hf.reading, null)
})

test('R1: replies are read one after another, listening resumes after the last', async () => {
  const { hf, speaker, listening } = setup()
  hf.start()
  hf.say('One.', 'Lead')
  hf.say('Two.', 'W1')
  assert.equal(speaker.spoken.length, 1)
  speaker.end()
  await flush()
  assert.deepEqual(speaker.spoken.at(-1), ['Two.', 'W1'])
  assert.equal(listening(), 0)
  speaker.end()
  await flush()
  assert.equal(listening(), 1)
})

test('a reply waits while the person has unsent words, and is read after they are sent', async () => {
  const { hf, rec, sent, speaker } = setup()
  hf.start()
  rec().hear('I want the')
  hf.say('Done.', 'W1')
  assert.deepEqual(speaker.spoken, [])
  mock.timers.tick(SILENCE_MS)
  assert.deepEqual(sent, ['I want the'])
  await flush()
  assert.deepEqual(speaker.spoken, [['Done.', 'W1']])
})

// ---- R3 barge-in ----

test('R3: a tap stops the voice at once, drops the queued replies and resumes listening', async () => {
  const { hf, speaker, listening } = setup()
  hf.start()
  hf.say('A long answer.', 'Lead')
  hf.say('Another one.', 'W2')
  hf.bargeIn()
  assert.equal(speaker.stops, 1)
  await flush()
  assert.equal(hf.speaking, false)
  assert.equal(speaker.spoken.length, 1) // the queued one is not read
  assert.equal(listening(), 1)
})

test('R3: a tap while nothing is read keeps listening', () => {
  const { hf, speaker, listening } = setup()
  hf.start()
  hf.bargeIn()
  assert.equal(speaker.stops, 0)
  assert.equal(listening(), 1)
})

test('switching off stops the voice too', async () => {
  const { hf, speaker, listening } = setup()
  hf.start()
  hf.say('Reading.', 'Lead')
  hf.stop()
  assert.equal(speaker.stops, 1)
  await flush()
  assert.equal(listening(), 0)
  hf.say('Not read.', 'Lead')
  assert.equal(speaker.spoken.length, 1)
})

// ---- English only ----

test('hands-free is offered only when the recognition language is English', () => {
  assert.equal(handsFreeOffered('en-GB', true), true)
  assert.equal(handsFreeOffered('en-US', true), true)
  assert.equal(handsFreeOffered('tr-TR', true), false)
  assert.equal(handsFreeOffered(null, true), false)
  assert.equal(handsFreeOffered('en-GB', false), false) // no speech recognition (Firefox)
  assert.equal(handsFreeOffered(voiceLang('tr', 'en-GB'), true), false)
  assert.equal(handsFreeOffered(voiceLang('so', 'en-GB'), true), false)
  assert.equal(handsFreeOffered(voiceLang('en', 'en-IN'), true), true)
})

// ---- R2 noise ----

let n = 0
const msg = (from: string, to: string, extra: Partial<TeamMessage> = {}): TeamMessage => ({
  id: `m${++n}`,
  ts: '2026-12-20T12:00:00Z',
  from,
  to,
  text: 'Some words.',
  files: [],
  ...extra,
})
const member = (label: string, role = 'worker'): TeamMember => ({ label, role, run_id: label, status: 'running', activity: 'quiet' })
const flat = [member('Lead', 'lead'), member('W1'), member('W2')]
const tree = [member('Lead', 'lead'), member('W1'), member('L1', 'lead'), member('L1·W1'), member('L1·W2')]

test("R2: a computer's tab reads only that computer's messages to the owner", () => {
  assert.equal(readAloud(msg('W1', 'owner'), 'W1', flat), true)
  assert.equal(readAloud(msg('W1', 'owner', { question: true }), 'W1', flat), true)
  assert.equal(readAloud(msg('W2', 'owner'), 'W1', flat), false) // another computer
  assert.equal(readAloud(msg('W1', 'Lead'), 'W1', flat), false) // worker to teammate
  assert.equal(readAloud(msg('Lead', 'W1'), 'W1', flat), false)
  assert.equal(readAloud(msg('owner', 'W1'), 'W1', flat), false) // the owner's own
  assert.equal(readAloud(msg('W1', '#team'), 'W1', flat), false) // a channel post
})

test("R2: #team reads the Lead's posts that name no teammate and replies to the owner", () => {
  assert.equal(readAloud(msg('Lead', '#team'), '#team', flat), true)
  assert.equal(readAloud(msg('Lead', '#team', { mentions: ['W2'] }), '#team', flat), false) // @W2: teammate traffic
  assert.equal(readAloud(msg('W1', '#team'), '#team', flat), false) // a worker's post
  assert.equal(readAloud(msg('W1', 'owner'), '#team', flat), true) // answered the owner with send_message
  assert.equal(readAloud(msg('W1', 'W2'), '#team', flat), false)
  assert.equal(readAloud(msg('owner', '#team'), '#team', flat), false)
})

test('R2: system lines and empty messages are never read', () => {
  assert.equal(readAloud(msg('system', '#team'), '#team', flat), false)
  assert.equal(readAloud(msg('Lead', '#team', { system: true }), '#team', flat), false)
  assert.equal(readAloud(msg('owner', 'Lead', { system: true }), 'Lead', flat), false)
  assert.equal(readAloud(msg('Lead', 'owner', { text: '  ' }), 'Lead', flat), false)
})

test("R2: a sub-Lead's channel reads its sub-Lead and its own group's replies only", () => {
  assert.equal(readAloud(msg('L1', '#L1'), '#L1', tree), true)
  assert.equal(readAloud(msg('L1·W1', '#L1'), '#L1', tree), false)
  assert.equal(readAloud(msg('Lead', '#team'), '#L1', tree), false) // another channel
  assert.equal(readAloud(msg('L1·W2', 'owner'), '#L1', tree), true)
  assert.equal(readAloud(msg('W1', 'owner'), '#L1', tree), false) // the main group
  assert.equal(readAloud(msg('L1', 'owner'), '#team', tree), true) // a sub-Lead is in #team
  assert.equal(readAloud(msg('L1·W1', 'owner'), '#team', tree), false) // its workers are not
  assert.equal(readAloud(msg('L1·W1', 'owner'), 'L1·W1', tree), true)
})

test('R2: only messages that arrive after hands-free was switched on are read, never another tab later', () => {
  const backlog = [msg('Lead', 'owner'), msg('Lead', 'owner')]
  const seen = new Set(backlog.map((m) => m.id))
  assert.deepEqual(newToRead(backlog, seen, 'Lead', flat), [])
  const fresh = msg('Lead', 'owner')
  const elsewhere = msg('W1', 'owner')
  const all = [...backlog, fresh, elsewhere]
  assert.deepEqual(newToRead(all, seen, 'Lead', flat), [fresh])
  // Switching to W1's tab does not read what arrived there before.
  assert.deepEqual(newToRead(all, seen, 'W1', flat), [])
  assert.deepEqual(newToRead(all, seen, 'Lead', flat), []) // nothing twice
})

test('voicePartner: the person voice mode started with, whatever tab is shown now', () => {
  assert.equal(voicePartner('Lead', 'W1'), 'Lead')
  assert.equal(voicePartner(null, 'W1'), 'W1')
  // Focusing W1 while talking with the Lead: the Lead's pending reply is read, W1's is not.
  const seen = new Set<string>()
  const msgs = [msg('W1', 'owner'), msg('Lead', 'owner')]
  assert.deepEqual(newToRead(msgs, seen, voicePartner('Lead', 'W1'), flat).map((m) => m.from), ['Lead'])
})
