import { useEffect, useState } from 'react'
import { api, ApiError } from '../api'
import { AuthButtons } from '../components/AuthButtons'
import { t } from '../i18n'
import { askFromQuery, autoBack, backHost, backTo, errorText } from '../oauthPages'

// The OAuth consent page (api/routes/oauth.py). An MCP client (Claude Code, Cursor, ...) opens it once in the browser:
// "<app> wants to use your ScrutifAI computers", Allow or Cancel. Allow is a POST with the person's sign-in, so another
// site cannot press it for them, and the page refuses to work inside a frame, so it cannot be clicked through one.

type Check = { client_name: string; redirect_host: string; on_this_computer: boolean }

export default function Authorize({ signedIn }: { signedIn: boolean }) {
  const [ask] = useState(() => askFromQuery(location.search))
  const [check, setCheck] = useState<Check | null>(null)
  const [error, setError] = useState('')
  const [back, setBack] = useState('') // where a request the app got wrong goes back to, after a click
  const [busy, setBusy] = useState(false)
  const [done, setDone] = useState(false)
  const framed = window.top !== window.self

  useEffect(() => {
    if (framed) return
    let stop = false
    api<Check>('POST', '/oauth/authorize/check', ask)
      .then((c) => {
        if (!stop) setCheck(c)
      })
      .catch((e) => {
        if (stop) return
        const body = e instanceof ApiError ? e.body : null
        // A request the app got wrong goes back to it with the error: by itself only to an app on this computer,
        // otherwise after a click (an open redirect on our domain otherwise: anyone can register an app).
        const auto = autoBack(body)
        if (auto) location.replace(auto)
        else {
          setBack(backTo(body))
          setError(errorText(body, t('This sign-in link is not valid. Start again from your app.')))
        }
      })
    return () => {
      stop = true
    }
  }, [ask, framed])

  async function answer(allow: boolean) {
    setBusy(true)
    setError('')
    try {
      const out = allow
        ? await api<{ redirect: string }>('POST', '/oauth/authorize/approve', ask)
        : await api<{ redirect: string }>('POST', '/oauth/authorize/deny', ask)
      setDone(true)
      location.assign(out.redirect)
    } catch (e) {
      const body = e instanceof ApiError ? e.body : null
      const back = backTo(body)
      if (back) location.assign(back)
      else setError(errorText(body, t('Something went wrong. Try again.')))
      setBusy(false)
    }
  }

  if (framed) return <p className="panel error">{t('Open this page in its own browser tab to sign in.')}</p>
  if (error) {
    return (
      <div className="panel">
        <h2>{t('Could not sign in')}</h2>
        <p className="error">{error}</p>
        {back && (
          <p>
            <a href={back} rel="noreferrer">
              {t('Go back to')} {backHost(back)}
            </a>
          </p>
        )}
      </div>
    )
  }
  if (!check) return <p className="panel">{t('Loading...')}</p>
  if (done) {
    return (
      <div className="panel">
        <h2>{t('Done')}</h2>
        <p>{t('You can close this tab and go back to your app.')}</p>
      </div>
    )
  }
  return (
    <div className="panel">
      <h2>
        {check.client_name} {t('wants to use your ScrutifAI computers')}
      </h2>
      <p>{t('It can start computers for you, use them, and read what they make. You can disconnect it any time on the Connect page.')}</p>
      <p>
        {check.on_this_computer
          ? t('After you choose, you go back to an app on this computer.')
          : `${t('After you choose, you go back to')} ${check.redirect_host}.`}{' '}
        {t('Only allow this if you just asked your app to connect.')}
      </p>
      {!signedIn ? (
        <>
          <p>{t('Sign in to ScrutifAI to continue.')}</p>
          <div className="guest-buttons">
            <AuthButtons />
          </div>
        </>
      ) : (
        <div className="guest-buttons">
          <button type="button" className="primary" data-track="OAuth allow" disabled={busy} onClick={() => answer(true)}>
            {t('Allow')}
          </button>
          <button type="button" data-track="OAuth cancel" disabled={busy} onClick={() => answer(false)}>
            {t('Cancel')}
          </button>
        </div>
      )}
    </div>
  )
}
