import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { askFromQuery, autoBack, backHost, backTo, errorText, normalCode } from './oauthPages.ts'

test('askFromQuery keeps only the OAuth fields', () => {
  const ask = askFromQuery('?response_type=code&client_id=mcp_1&redirect_uri=http%3A%2F%2Flocalhost%3A5%2Fcb&state=s&evil=1')
  assert.deepEqual(ask, { response_type: 'code', client_id: 'mcp_1', redirect_uri: 'http://localhost:5/cb', state: 's' })
})

test('normalCode accepts the code as people type it', () => {
  assert.equal(normalCode('bcdf-ghjk'), 'BCDF-GHJK')
  assert.equal(normalCode(' BCDF GHJK '), 'BCDF-GHJK')
  assert.equal(normalCode('BCDFGHJK'), 'BCDF-GHJK')
  assert.equal(normalCode('BCDF-GHJ'), '')
  assert.equal(normalCode('ABCD-EFGH'), '') // vowels are never in a code
})

test('errorText and backTo read the API error body', () => {
  assert.equal(errorText({ error: 'x', error_description: 'Nope' }, 'f'), 'Nope')
  assert.equal(errorText({ detail: 'not signed in' }, 'f'), 'not signed in')
  assert.equal(errorText(null, 'f'), 'f')
  assert.equal(backTo({ redirect: 'http://localhost:1/cb?error=access_denied' }), 'http://localhost:1/cb?error=access_denied')
  assert.equal(backTo({}), '')
})

const authorize = readFileSync(new URL('./pages/Authorize.tsx', import.meta.url), 'utf-8')
const device = readFileSync(new URL('./pages/Device.tsx', import.meta.url), 'utf-8')

test('the consent page approves only by POST from a signed-in person, never inside a frame', () => {
  assert.match(authorize, /api<\{ redirect: string \}>\('POST', '\/oauth\/authorize\/approve'/)
  assert.match(authorize, /window\.top !== window\.self/)
  assert.match(authorize, /<AuthButtons \/>/)
})

test('the pages show their words through t()', () => {
  for (const s of ['wants to use your ScrutifAI computers', 'Allow', 'Cancel', 'Sign in to ScrutifAI to continue.']) assert.ok(authorize.includes(`t('${s}`), s)
  for (const s of ['Sign in the ScrutifAI CLI', 'Allow', 'Cancel', 'Only allow this if you started the sign-in yourself, just now.']) assert.ok(device.includes(`t('${s}`), s)
})

test('the consent page goes back by itself only to an app on this computer (no open redirect)', () => {
  assert.equal(autoBack({ redirect: 'http://localhost:4567/cb?error=invalid_request' }), 'http://localhost:4567/cb?error=invalid_request')
  assert.equal(autoBack({ redirect: 'http://127.0.0.1:9/cb?error=x' }), 'http://127.0.0.1:9/cb?error=x')
  assert.equal(autoBack({ redirect: 'http://[::1]:9/cb?error=x' }), 'http://[::1]:9/cb?error=x')
  assert.equal(autoBack({ redirect: 'https://evil.example/phish?error=x' }), '')
  assert.equal(autoBack({ redirect: 'http://localhost.evil.example/cb' }), '')
  assert.equal(autoBack({ redirect: 'cursor://anysphere/cb?error=x' }), '')
  assert.equal(autoBack({ redirect: 'javascript:alert(1)' }), '')
  assert.equal(autoBack({}), '')
  assert.equal(backHost('https://chatgpt.com/connector/cb'), 'chatgpt.com')
  assert.doesNotMatch(authorize, /location\.replace\(back\)/)
  assert.match(authorize, /autoBack\(body\)/)
})

test('the device page warns against a code someone else sent and shows the device name', () => {
  assert.ok(device.includes("t('Allow gives that computer full use of your ScrutifAI computers and files."))
  assert.match(device, /'\/oauth\/device\/check'/)
})

// A signed-out visitor on the core's own pages (/authorize, /device, 404) can change the language in the app bar, as
// before the split. Pages an add-on serves place their own switch.
test('the app bar offers the language switch to signed-out visitors on /authorize, /device and 404', () => {
  const app = readFileSync(new URL('./App.tsx', import.meta.url), 'utf-8')
  const nav = readFileSync(new URL('./components/o1/AppNav.tsx', import.meta.url), 'utf-8')
  assert.match(nav, /import LanguagePicker from '\.\.\/LanguagePicker'/)
  assert.match(nav, /\{languages && <LanguagePicker \/>\}/)
  assert.match(app, /if \(path === '\/authorize'\) page = <Authorize signedIn=\{signedIn\} \/>/)
  assert.match(app, /else if \(path === '\/device'\) page = <Device signedIn=\{signedIn\} \/>/)
  assert.match(app, /languages = added === null/)
  assert.match(app, /page = added \?\? <NotFound \/>/)
  assert.match(app, /<AppNav .*languages=\{languages\} \/>/)
})
