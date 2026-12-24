import { useEffect, useState, type ReactNode } from 'react'
import { getUser, setSignedIn, setUser } from '../api'
import type { Session } from '../addon/types.ts'
import { t } from '../i18n'
import { ROUTE_EVENT } from '../router'
import { onForm, openSavedPage } from '../signin'

// The core sign-in: an email, sent with every request as X-Dev-User (api.ts). An add-on's Gate replaces it.
// Nobody signed in gets the app with an empty email. Log in and Sign up open the email form at /sign-in or /sign-up.
export default function DevGate({ children }: { children: (s: Session) => ReactNode }) {
  const [email, setEmail] = useState(getUser())
  const [draft, setDraft] = useState(email)
  // Renders again when the address changes, so Log in (a move to /sign-in) shows the form.
  const [, bump] = useState(0)
  useEffect(() => {
    const on = () => bump((n) => n + 1)
    window.addEventListener(ROUTE_EVENT, on)
    return () => window.removeEventListener(ROUTE_EVENT, on)
  }, [])
  // Set during render so children's first requests already know who they are from.
  setSignedIn(email !== '')
  if (!email && (onForm('/sign-in') || onForm('/sign-up'))) {
    return (
      <div className="panel">
        <h2>{t('Sign in (dev)')}</h2>
        <label>
          {t('Email')}
          <input value={draft} onChange={(e) => setDraft(e.target.value)} placeholder="you@example.com" />
        </label>
        <button
          className="primary"
          disabled={!draft.includes('@')}
          onClick={() => {
            const v = draft.trim().toLowerCase()
            setUser(v)
            setEmail(v)
            openSavedPage()
          }}
        >
          {t('Continue')}
        </button>
      </div>
    )
  }
  return children({
    email,
    signOut: () => {
      setUser('')
      setEmail('')
    },
  })
}
