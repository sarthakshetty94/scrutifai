import { test } from 'node:test'
import assert from 'node:assert/strict'
import { OPEN_NAV, PC_ONLY, isOpenPage, navItems } from './coreNav.ts'

test('a shell whose add-on lists nothing shows only core pages', () => {
  assert.deepEqual(navItems({}).map((n) => n.to), ['/', '/connect', '/account'])
})
test('an add-on adds its entries after the core ones', () => {
  assert.deepEqual(navItems({ nav: [{ to: '/plan', label: 'Plan' }] }).map((n) => n.to), ['/', '/connect', '/account', '/plan'])
})

// The Programs page asks the PC that runs ScrutifAI to do the work, so it is a page only there.
const OPEN = { nav: [...OPEN_NAV] }
test('the open edition lists More computers and Programs', () => {
  assert.deepEqual(navItems(OPEN).map((n) => n.to), ['/', '/connect', '/account', '/more-computers', '/programs'])
  assert.deepEqual(OPEN_NAV.map((n) => n.label), ['More computers', 'Programs'])
  assert.deepEqual(PC_ONLY, ['/programs'])
})
test('away from the PC that runs ScrutifAI, Programs has no entry and is no page', () => {
  assert.deepEqual(navItems(OPEN, false).map((n) => n.to), ['/', '/connect', '/account', '/more-computers'])
  assert.equal(isOpenPage(OPEN, '/programs', true), true)
  assert.equal(isOpenPage(OPEN, '/programs', false), false)
  assert.equal(isOpenPage(OPEN, '/more-computers', false), true)
})
test('an add-on that does not list the open pages never shows them, on this PC or not', () => {
  const hosted = { nav: [{ to: '/plan', label: 'Plan' }] }
  assert.equal(isOpenPage(hosted, '/programs', true), false)
  assert.equal(isOpenPage({}, '/programs', true), false)
  assert.deepEqual(navItems(hosted, true).map((n) => n.to), ['/', '/connect', '/account', '/plan'])
})
