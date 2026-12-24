import { test } from 'node:test'
import assert from 'node:assert/strict'
import { initials, runningFor, shortWhen } from './format.ts'

test('dates, durations and initials', () => {
  const now = new Date(2026, 11, 20, 2, 0)
  assert.equal(shortWhen(new Date(2026, 11, 20, 1, 39).toISOString(), now), 'today, 01:39')
  assert.equal(shortWhen(new Date(2026, 11, 19, 20, 46).toISOString(), now), '19 Dec, 20:46')
  assert.equal(runningFor(new Date(2026, 11, 20, 0, 48).toISOString(), now), '1 h 12 min')
  assert.equal(runningFor(new Date(2026, 11, 20, 1, 52).toISOString(), now), '8 min')
  assert.equal(initials('Claude Code'), 'CC')
  assert.equal(initials('codex'), 'CO')
})
