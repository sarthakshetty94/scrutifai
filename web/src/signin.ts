// Opening Clerk's forms and coming back to the same page. The forms live at /sign-in and /sign-up and their own steps
// under them (/sign-in/factor-one, /sign-up/sso-callback).
import { go, here } from './router'

const AFTER_SIGN_IN = 'after_sign_in'
export type AuthForm = '/sign-in' | '/sign-up'

export function keepPage(page: string): void {
  try {
    sessionStorage.setItem(AFTER_SIGN_IN, page)
  } catch {
    /* storage unavailable */
  }
}

// Opens the form. The page the person is on opens again once they are signed in.
export function openAuth(form: AuthForm, returnTo: string = here()): void {
  keepPage(returnTo)
  go(form)
}

export function onForm(form: AuthForm): boolean {
  return location.pathname === form || location.pathname.startsWith(`${form}/`)
}

// The page to open after signing in: the kept one, or home.
export function savedPage(): string {
  try {
    return sessionStorage.getItem(AFTER_SIGN_IN)?.replace(/^#/, '') || '/'
  } catch {
    return '/'
  }
}

export function openSavedPage(): void {
  try {
    const saved = sessionStorage.getItem(AFTER_SIGN_IN)
    sessionStorage.removeItem(AFTER_SIGN_IN)
    if (saved) go(saved)
  } catch {
    /* storage unavailable */
  }
}
