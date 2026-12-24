import { useEffect, useState } from 'react'
import { api, ApiError } from '../api'
import { AuthButtons } from '../components/AuthButtons'
import { t } from '../i18n'
import { errorText, normalCode } from '../oauthPages'

// The CLI's sign-in page (device code, api/routes/oauth.py). `scrutifai login` shows a code and opens /device?code=...;
// the person checks the code matches, then presses Allow.

type State = 'ask' | 'allowed' | 'cancelled'

export default function Device({ signedIn }: { signedIn: boolean }) {
  const [typed, setTyped] = useState(() => new URLSearchParams(location.search).get('code') ?? '')
  const [state, setState] = useState<State>('ask')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const code = normalCode(typed)
  const [named, setNamed] = useState('') // the name the waiting sign-in gave itself, once the code is found

  useEffect(() => {
    setNamed('')
    if (!code || !signedIn) return
    let stop = false
    api<{ client_name: string }>('POST', '/oauth/device/check', { user_code: code })
      .then((c) => {
        if (!stop) setNamed(c.client_name)
      })
      .catch(() => {})
    return () => {
      stop = true
    }
  }, [code, signedIn])

  async function answer(allow: boolean) {
    setBusy(true)
    setError('')
    try {
      await api('POST', allow ? '/oauth/device/approve' : '/oauth/device/deny', { user_code: code })
      setState(allow ? 'allowed' : 'cancelled')
    } catch (e) {
      const body = e instanceof ApiError ? e.body : null
      setError(errorText(body, t('Something went wrong. Try again.')))
    } finally {
      setBusy(false)
    }
  }

  if (state === 'allowed') {
    return (
      <div className="panel">
        <h2>{t('The CLI is signed in')}</h2>
        <p>{t('Go back to your terminal. You can close this tab.')}</p>
      </div>
    )
  }
  if (state === 'cancelled') {
    return (
      <div className="panel">
        <h2>{t('Cancelled')}</h2>
        <p>{t('The CLI was not signed in. You can close this tab.')}</p>
      </div>
    )
  }
  return (
    <div className="panel">
      <h2>{t('Sign in the ScrutifAI CLI')}</h2>
      <p>{t('Check that this code is the one your terminal shows.')}</p>
      <label>
        {t('Code')}
        <input
          value={typed}
          onChange={(e) => setTyped(e.target.value)}
          placeholder="XXXX-XXXX"
          autoComplete="off"
          spellCheck={false}
          style={{ fontFamily: 'monospace', fontSize: '1.4em', letterSpacing: '0.1em', textTransform: 'uppercase' }}
        />
      </label>
      {named && (
        <p>
          {t('It calls itself')}: <strong>{named}</strong>
        </p>
      )}
      <p>{t('Only allow this if you started the sign-in yourself, just now.')}</p>
      <p className="error">
        {t('Allow gives that computer full use of your ScrutifAI computers and files. If someone sent you this link or code, or asked you to enter it, press Cancel: ScrutifAI never asks you to do that.')}
      </p>
      {error && <p className="error">{error}</p>}
      {!signedIn ? (
        <>
          <p>{t('Sign in to ScrutifAI to continue.')}</p>
          <div className="guest-buttons">
            <AuthButtons />
          </div>
        </>
      ) : (
        <div className="guest-buttons">
          <button type="button" className="primary" data-track="Device allow" disabled={busy || !code} onClick={() => answer(true)}>
            {t('Allow')}
          </button>
          <button type="button" data-track="Device cancel" disabled={busy || !code} onClick={() => answer(false)}>
            {t('Cancel')}
          </button>
        </div>
      )}
    </div>
  )
}
