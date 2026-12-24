import assert from 'node:assert/strict'
import { mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'
import { addonEntry, addonProxy, page } from './addonPath.ts'

const webDir = dirname(fileURLToPath(import.meta.url))

test('no add-on means the empty one', () => {
  assert.equal(addonEntry({}, webDir), join(webDir, 'src/addon/none.ts'))
})
test('a missing add-on file is an error', () => {
  assert.throws(() => addonEntry({ SCRUTIFAI_WEB_ADDON: '../nope/index.ts' }, webDir), /not found/)
})
test('a named add-on resolves from the web folder', () => {
  const dir = mkdtempSync(join(tmpdir(), 'addon-')); writeFileSync(join(dir, 'index.ts'), 'export default {}')
  assert.equal(addonEntry({ SCRUTIFAI_WEB_ADDON: join(dir, 'index.ts') }, webDir), join(dir, 'index.ts'))
})
test('an add-on without dev-proxy.json adds no proxy routes', () => {
  const dir = mkdtempSync(join(tmpdir(), 'addon-')); writeFileSync(join(dir, 'index.ts'), 'export default {}')
  assert.deepEqual(addonProxy(join(dir, 'index.ts')), {})
})
test('dev-proxy.json next to the entry gives proxy routes', () => {
  const dir = mkdtempSync(join(tmpdir(), 'addon-')); writeFileSync(join(dir, 'index.ts'), 'export default {}')
  writeFileSync(join(dir, 'dev-proxy.json'), JSON.stringify({ '/x': { target: 'http://localhost:9' } }))
  const routes = addonProxy(join(dir, 'index.ts'))
  assert.deepEqual(Object.keys(routes), ['/x'])
  assert.equal(routes['/x'].target, 'http://localhost:9')
})
test('an add-on route skips page loads and forwards API calls', () => {
  const dir = mkdtempSync(join(tmpdir(), 'addon-')); writeFileSync(join(dir, 'index.ts'), 'export default {}')
  writeFileSync(join(dir, 'dev-proxy.json'), JSON.stringify({ '/admin': { target: 'http://localhost:9' } }))
  const route = addonProxy(join(dir, 'index.ts'))['/admin']
  assert.equal(route.bypass, page)
  const bypass = route.bypass as (req: object, res: object, o: object) => unknown
  assert.equal(bypass({ method: 'GET', url: '/admin', headers: { accept: 'text/html' } }, {}, {}), '/index.html')
  assert.equal(bypass({ method: 'GET', url: '/admin/users', headers: { accept: 'application/json' } }, {}, {}), undefined)
})
test('an add-on route without a target goes to the default one', () => {
  const dir = mkdtempSync(join(tmpdir(), 'addon-')); writeFileSync(join(dir, 'index.ts'), 'export default {}')
  writeFileSync(join(dir, 'dev-proxy.json'), JSON.stringify({ '/billing': {}, '/x': { target: 'http://localhost:9' } }))
  const routes = addonProxy(join(dir, 'index.ts'), 'http://localhost:8000')
  assert.equal(routes['/billing'].target, 'http://localhost:8000')
  assert.equal(routes['/x'].target, 'http://localhost:9')
})
test('a page load is a page, a signed file link is not', () => {
  const html = { accept: 'text/html' }
  assert.equal(page({ method: 'GET', url: '/runs/1', headers: html }), '/index.html')
  assert.equal(page({ method: 'GET', url: '/runs/1/files?sig=abc', headers: html }), undefined)
  assert.equal(page({ method: 'GET', url: '/challenges/1/files/a.png', headers: html }), '/index.html')
})
