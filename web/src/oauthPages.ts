// Pure helpers for the sign-in pages: /authorize (an MCP client asks to use your computers, api/routes/oauth.py) and
// /device (the scrutifai CLI's code).

// The OAuth request fields the page passes on to the API, read from the address the app opened.
export const ASK_FIELDS = ['response_type', 'client_id', 'redirect_uri', 'code_challenge', 'code_challenge_method', 'state', 'scope', 'resource'] as const

export type Ask = Partial<Record<(typeof ASK_FIELDS)[number], string>>

export function askFromQuery(search: string): Ask {
  const q = new URLSearchParams(search)
  const ask: Ask = {}
  for (const k of ASK_FIELDS) {
    const v = q.get(k)
    if (v !== null) ask[k] = v
  }
  return ask
}

// The XXXX-XXXX form of a code as typed (any case, spaces or no dash), or '' while it is not a full code yet.
const CODE_LETTERS = /^[BCDFGHJKLMNPQRSTVWXZ]{8}$/

export function normalCode(typed: string): string {
  const raw = typed.replace(/[\s-]/g, '').toUpperCase()
  return CODE_LETTERS.test(raw) ? `${raw.slice(0, 4)}-${raw.slice(4)}` : ''
}

// The API's OAuth errors are {error, error_description, redirect?}.
export function errorText(body: unknown, fallback: string): string {
  const b = body as { error_description?: unknown; detail?: unknown } | null
  if (b && typeof b.error_description === 'string' && b.error_description) return b.error_description
  if (b && typeof b.detail === 'string' && b.detail) return b.detail
  return fallback
}

// Where to send the browser back to, when the API says the request goes back to the app with an error.
export function backTo(body: unknown): string {
  const b = body as { redirect?: unknown } | null
  return b && typeof b.redirect === 'string' ? b.redirect : ''
}

// A redirect the page may follow by itself, with no click: only one back to an app on this computer (a loopback
// http address). Anyone can register an app with any https return address, so following those without a click would
// make the sign-in page an open redirect on our own domain. Those wait for the person to press a link.
const LOOPBACK = new Set(['localhost', '127.0.0.1', '[::1]'])

export function autoBack(body: unknown): string {
  const back = backTo(body)
  if (!back) return ''
  try {
    const u = new URL(back)
    return u.protocol === 'http:' && LOOPBACK.has(u.hostname) ? back : ''
  } catch {
    return ''
  }
}

// The host a redirect goes to, for the words on a "Go back" link.
export function backHost(url: string): string {
  try {
    const u = new URL(url)
    return u.host || u.protocol.replace(':', '')
  } catch {
    return ''
  }
}
