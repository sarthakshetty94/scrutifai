// Sign-in on the user's own PC (the open edition). A one-time link (GET /auth/local?code=...) sets a session cookie
// that the browser sends by itself, so the app adds nothing to its requests. ScrutifAI's icon on the desktop and
// `npx scrutifai open` both open that link. Only the prototype (VITE_DEV_AUTH=1, scripts/proto.ps1) still names its
// user by email.

// The signed-out page of an install (components/LocalGate.tsx): the icon first, the command second.
export const OPEN_FROM_ICON = 'Open ScrutifAI from its icon on the desktop'
// The command-line tool's commands: open ScrutifAI signed in (a sign-in link works once, for a few minutes), and the start.
export const NEW_LINK_COMMAND = 'npx scrutifai open'
export const START_COMMAND = 'npx scrutifai start'

// Home's signed-out page in the open edition on this PC (pages/Home.tsx): the way back in, with NEW_LINK_COMMAND.
// An install never shows that page (LocalGate is its signed-out page). The prototype does.
export const SIGN_IN_FROM_ICON = 'To sign in, open ScrutifAI from its icon on this PC, or run:'

/** Whether a Sign in button has a page to open. An install on the user's own PC signs in by a one-time link, so
 *  /sign-in is no page there. The prototype (VITE_DEV_AUTH=1) has its email form, and an add-on has its own. */
export function signInPage(openOnThisPc: boolean, devAuth: boolean): boolean {
  return !openOnThisPc || devAuth
}

type Fetch = (url: string, init?: RequestInit) => Promise<Response>

// The sign-in header of a request when no add-on signs it.
export function coreAuthHeaders(devAuth: boolean, email: string): Record<string, string> {
  return devAuth ? { 'X-Dev-User': email } : {}
}

// The same for a websocket address, which cannot carry a header.
export function coreAuthQuery(devAuth: boolean, email: string): string {
  return devAuth ? `?dev_user=${encodeURIComponent(email)}` : ''
}

// The email of the signed-in owner, or null when nobody is signed in or the server does not answer.
export async function whoIsSignedIn(fetcher: Fetch = fetch): Promise<string | null> {
  try {
    const res = await fetcher('/me', { credentials: 'same-origin' })
    if (!res.ok) return null
    const me = (await res.json()) as { email?: unknown }
    return typeof me.email === 'string' && me.email ? me.email : null
  } catch {
    return null
  }
}

// Clears the session cookie. The page shows the signed-out page whether or not the server answered.
export async function signOutLocal(fetcher: Fetch = fetch): Promise<void> {
  try {
    await fetcher('/auth/local/sign-out', { method: 'POST', credentials: 'same-origin' })
  } catch {
    /* the server is not answering */
  }
}
