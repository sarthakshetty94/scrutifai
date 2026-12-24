import { test } from 'node:test'
import assert from 'node:assert/strict'
import { batches } from './batches.ts'

test('splits into groups of at most the size, in order', () => {
  const items = Array.from({ length: 45 }, (_, i) => i)
  const groups = batches(items, 20)
  assert.deepEqual(groups.map((g) => g.length), [20, 20, 5])
  assert.deepEqual(groups.flat(), items)
})

test('an empty list makes no groups', () => {
  assert.deepEqual(batches([], 20), [])
})
