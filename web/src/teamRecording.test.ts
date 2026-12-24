import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { TEAM_STRINGS, type TeamMember } from './team.ts'
import { RECORDING_STRINGS, downloadLink, recordingRequest, recordingState } from './teamRecording.ts'

// The team page plays a stopped computer's screen recording (components/team/Recordings.tsx).
const member = (status: string, more: Partial<TeamMember> = {}): TeamMember => ({ label: 'W1', role: 'worker', run_id: 'r1', status, activity: 'quiet', ...more })
const REC = { bytes: 2048 }

test('a computer that is on shows its live screen, never a player', () => {
  for (const status of ['queued', 'starting', 'running', 'user_control', 'credit_hold', 'saving']) {
    assert.equal(recordingState(member(status)), 'live', status)
    assert.equal(recordingState(member(status, { recording: REC })), 'live', status)
  }
})

test('a computer that is stopping is still saving its recording', () => {
  assert.equal(recordingState(member('finishing')), 'saving')
  // The team stopped and this computer has not finished saving: the feed marks it `saving` whatever its status.
  assert.equal(recordingState(member('running', { saving: true })), 'saving')
})

test('a stopped computer has a recording to watch, or says it has none', () => {
  assert.equal(recordingState(member('done', { recording: REC })), 'ready')
  assert.equal(recordingState(member('failed', { recording: REC })), 'ready')
  assert.equal(recordingState(member('done')), 'none')
  assert.equal(recordingState(member('failed', { recording: null })), 'none') // it never started
})

test('the link is asked for by the member, as the other team links are', () => {
  assert.deepEqual(recordingRequest('L1·W2'), { kind: 'recording', label: 'L1·W2' })
})

test('the download is the same signed link, asked for as a file', () => {
  assert.equal(downloadLink('/teams/t1/recording/W1?uid=u&exp=1&sig=s'), '/teams/t1/recording/W1?uid=u&exp=1&sig=s&download=1')
  assert.equal(downloadLink('/teams/t1/recording/W1'), '/teams/t1/recording/W1?download=1')
})

const PLAYER = readFileSync(new URL('./components/team/Recordings.tsx', import.meta.url), 'utf8')
const PAGE = readFileSync(new URL('./pages/TeamView.tsx', import.meta.url), 'utf8')

test("the player is the browser's own, loads only what it shows and never starts by itself", () => {
  const video = PLAYER.match(/<video\b[^>]*>/s)?.[0] ?? ''
  assert.match(video, /\bcontrols\b/)
  assert.match(video, /preload="metadata"/)
  assert.doesNotMatch(video, /autoPlay/i)
  // The recording is never read into the page: the player and the download take the signed link.
  assert.doesNotMatch(PLAYER, /\bfetch\(|\bapi[<(]|\.blob\(/)
  assert.match(PLAYER, /source\.link\(recordingRequest\(/)
  assert.match(PLAYER, /downloadLink\(/)
})

test('the player names the member, and a member with no recording gets one plain line', () => {
  assert.match(PLAYER, /t\('Screen recording of \{name\}', \{ name: m\.label \}\)/)
  assert.match(PLAYER, /t\('No screen recording was saved for this computer\.'\)/)
})

test('the stopped team page lists the recordings, and a stopped computer of a live team plays its own', () => {
  const ended = PAGE.slice(PAGE.indexOf('className="team-ended"'), PAGE.indexOf('<Overview'))
  assert.match(ended, /<Recordings source=\{source\} members=\{members\} \/>/)
  assert.match(PAGE, /recording=\{stoppedScreen\(/)
})

test('every recording string is a team page string, so the locale test covers it', () => {
  for (const k of RECORDING_STRINGS) assert.ok((TEAM_STRINGS as readonly string[]).includes(k), k)
  for (const [, k] of PLAYER.matchAll(/\bt\('((?:[^'\\]|\\.)*)'/g)) assert.ok((TEAM_STRINGS as readonly string[]).includes(k), k)
})

for (const lang of ['ar-PS', 'ar-SD', 'so', 'tr', 'ur']) {
  test(`${lang} translates the recording strings, keeping {name}`, () => {
    const dict = JSON.parse(readFileSync(new URL(`./locales/${lang}.json`, import.meta.url), 'utf-8')) as Record<string, string>
    for (const k of RECORDING_STRINGS) {
      assert.ok(dict[k]?.trim(), k)
      assert.equal(dict[k].includes('{name}'), k.includes('{name}'), k)
    }
  })
}

test('the recording words are plain: no cost, no time estimate', () => {
  for (const k of RECORDING_STRINGS) assert.doesNotMatch(k, /\b(free|cost|credits?|price|minutes?|seconds?|hours?)\b|£|\$/i, k)
})
