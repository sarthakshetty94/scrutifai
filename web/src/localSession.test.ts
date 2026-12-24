import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { NEW_LINK_COMMAND, OPEN_FROM_ICON, SIGN_IN_FROM_ICON, START_COMMAND, coreAuthHeaders, coreAuthQuery, signInPage, signOutLocal, whoIsSignedIn } from './localSession.ts'

const read = (p: string) => readFileSync(new URL(p, import.meta.url), 'utf-8')

type Call = { url: string; init?: RequestInit }
function fakeFetch(status: number, body?: unknown, calls: Call[] = []) {
  return async (url: string, init?: RequestInit) => {
    calls.push({ url, init })
    return new Response(body === undefined ? null : JSON.stringify(body), { status })
  }
}

test('an install sends no sign-in header and no sign-in query: the session cookie goes by itself', () => {
  assert.deepEqual(coreAuthHeaders(false, ''), {})
  assert.deepEqual(coreAuthHeaders(false, 'a@example.com'), {})
  assert.equal(coreAuthQuery(false, 'a@example.com'), '')
})

test('the prototype (VITE_DEV_AUTH=1) still names its user by email', () => {
  assert.deepEqual(coreAuthHeaders(true, 'a@example.com'), { 'X-Dev-User': 'a@example.com' })
  assert.equal(coreAuthQuery(true, 'a+b@example.com'), '?dev_user=a%2Bb%40example.com')
})

test('GET /me with the cookie says who is signed in', async () => {
  const calls: Call[] = []
  assert.equal(await whoIsSignedIn(fakeFetch(200, { email: 'owner@localhost' }, calls)), 'owner@localhost')
  assert.equal(calls[0].url, '/me')
  assert.equal(calls[0].init?.credentials, 'same-origin')
})

test('nobody is signed in on a 401, on any other error and when the server does not answer', async () => {
  assert.equal(await whoIsSignedIn(fakeFetch(401, { detail: 'not signed in' })), null)
  assert.equal(await whoIsSignedIn(fakeFetch(500)), null)
  assert.equal(await whoIsSignedIn(fakeFetch(200, { nothing: true })), null)
  assert.equal(
    await whoIsSignedIn(async () => {
      throw new TypeError('Failed to fetch')
    }),
    null,
  )
})

test('signing out asks the server to clear the cookie, and never throws', async () => {
  const calls: Call[] = []
  await signOutLocal(fakeFetch(204, undefined, calls))
  assert.equal(calls[0].url, '/auth/local/sign-out')
  assert.equal(calls[0].init?.method, 'POST')
  await signOutLocal(async () => {
    throw new TypeError('Failed to fetch')
  })
})

test('the signed-out page says first to open ScrutifAI from its icon on the desktop, in plain words', () => {
  assert.equal(OPEN_FROM_ICON, 'Open ScrutifAI from its icon on the desktop')
  const gate = read('./components/LocalGate.tsx')
  assert.ok(gate.includes('<h2>{t(OPEN_FROM_ICON)}</h2>'))
  assert.ok(gate.includes("t('The icon starts ScrutifAI and signs you in.')"))
  // the icon comes first, the command is the second way
  assert.ok(gate.indexOf('t(OPEN_FROM_ICON)') < gate.indexOf('{NEW_LINK_COMMAND}'))
  assert.ok(!/OPEN_FROM_LINK|window where you started/.test(gate), 'no start window to look for')
  assert.ok(!gate.includes('<input'), 'no email or password box')
})

test('the core picks the dev email form only for the prototype, and api.ts signs requests through localSession', () => {
  const main = read('./main.tsx')
  assert.ok(main.includes('addon.Gate ?? (DEV_AUTH ? DevGate : LocalGate)'))
  const api = read('./api.ts')
  assert.ok(api.includes('coreAuthHeaders(DEV_AUTH, getUser())'))
  assert.ok(api.includes('coreAuthQuery(DEV_AUTH, getUser())'))
})

test('the dev server forwards the sign-in link to the API', () => {
  assert.ok(read('../vite.config.ts').includes("'/auth': { target }"))
})

test('the signed-out page is translated into every language', () => {
  const gate = read('./components/LocalGate.tsx')
  const strings = [OPEN_FROM_ICON, ...[...gate.matchAll(/t\('([^']+)'\)/g)].map((m) => m[1])]
  assert.equal(strings.length, 6)
  for (const code of ['tr', 'ur', 'ar-PS', 'ar-SD', 'so']) {
    const dict = JSON.parse(read(`./locales/${code}.json`)) as Record<string, string>
    for (const s of strings) assert.ok(dict[s], `${code}: ${s}`)
  }
})

test('the signed-out page keeps the command as the second way, and the command that starts ScrutifAI', () => {
  assert.equal(NEW_LINK_COMMAND, 'npx scrutifai open')
  assert.equal(START_COMMAND, 'npx scrutifai start')
  const gate = read('./components/LocalGate.tsx')
  assert.ok(gate.includes('{NEW_LINK_COMMAND}') && gate.includes('{START_COMMAND}'))
  assert.ok(gate.includes("{t('No icon on this PC? Type this in a terminal instead:')} <code className=\"pr-file\">{NEW_LINK_COMMAND}</code>"))
  assert.ok(gate.includes("{t('If ScrutifAI is not running, start it first:')} <code className=\"pr-file\">{START_COMMAND}</code>"))
  assert.ok(!gate.includes('scrutifai status'))
})

// Follow-up F2: Home's signed-out page in the open edition on this PC. A real install never shows it (LocalGate above
// is the signed-out page). The prototype (VITE_DEV_AUTH=1) does.
test('F2: Home signed out on this PC shows the way back in, not the connect command', () => {
  assert.equal(SIGN_IN_FROM_ICON, 'To sign in, open ScrutifAI from its icon on this PC, or run:')
  const home = read('./pages/Home.tsx')
  const out = home.slice(home.indexOf('if (!signedIn) {'), home.indexOf("<h1 className=\"o1-app-title\">"))
  assert.match(out, /\{thisPc \? \(\s*<>\s*<p className="pr-lead">\{t\(SIGN_IN_FROM_ICON\)\}<\/p>\s*<CopyBlock text=\{NEW_LINK_COMMAND\} oneLine \/>\s*<\/>\s*\) : \(\s*<CopyBlock text=\{oneCommand\(OPEN_EDITION\)\}/)
  assert.match(home, /const thisPc = openOnThisPc\(OPEN_EDITION, location\.origin\)/)
  assert.match(out, /\{signInPage\(thisPc, DEV_AUTH\) && \(\s*<button type="button" className="primary" data-track="Home sign in"/)
})

test('F2: the Sign in button is left out where there is no sign-in page to open', () => {
  // an install on this PC signs in by a one-time link: /sign-in is no page there
  assert.equal(signInPage(true, false), false)
  // the prototype has its email form, and every other place has its own sign-in
  assert.equal(signInPage(true, true), true)
  assert.equal(signInPage(false, false), true)
  assert.equal(signInPage(false, true), true)
})

test('F2: the sentence is translated into every language and keeps the product name', () => {
  for (const code of ['tr', 'ur', 'ar-PS', 'ar-SD', 'so']) {
    const dict = JSON.parse(read(`./locales/${code}.json`)) as Record<string, string>
    assert.ok(dict[SIGN_IN_FROM_ICON]?.includes('ScrutifAI'), code)
  }
})
