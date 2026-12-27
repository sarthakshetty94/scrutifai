import { useEffect, useState } from 'react'
import { ApiError, api } from '../../api'
import { t } from '../../i18n'
import {
  CONNECTED, HONEST, HOW, INTRO, LOAD_FAILED, NOT_A_TOKEN, NO_TOKEN, OPEN_PAGE, REMOVE, REMOVED, REMOVE_FAILED, REMOVING,
  SAVE, SAVING, STEP_OPEN, STEP_PASTE, STEP_PERMISSIONS, STEP_REPOS, TOKEN_LABEL, TOKEN_MAX, TOKEN_PAGE, UNREADABLE,
  cleanToken, saveError, stateOf, type GitHubState,
} from '../../github.ts'

// The Account page's GitHub box in the open edition (api/routes/github.py): paste one GitHub access token, see whose
// it is, remove it. The token goes to this PC's ScrutifAI once and never comes back: the box shows the GitHub name
// only. The help says how to make a token that reaches only the repositories the teams work on, and that a team's
// computers can read it while they work.

export function GitHubBox() {
  const [state, setState] = useState<GitHubState | null>(null)
  const [token, setToken] = useState('')
  const [busy, setBusy] = useState<'save' | 'remove' | null>(null)
  const [line, setLine] = useState<{ text: string; bad: boolean } | null>(null) // an English key

  useEffect(() => {
    let gone = false
    api<unknown>('GET', '/account/github')
      .then((r) => {
        if (!gone) setState(stateOf(r))
      })
      .catch(() => {
        if (!gone) setLine({ text: LOAD_FAILED, bad: true })
      })
    return () => {
      gone = true
    }
  }, [])

  async function save() {
    const clean = cleanToken(token)
    if (!clean) return setLine({ text: NOT_A_TOKEN, bad: true })
    setBusy('save')
    setLine(null)
    try {
      setState(stateOf(await api<unknown>('PUT', '/account/github', { token: clean })))
      setToken('')
    } catch (e) {
      setLine({ text: saveError(e instanceof ApiError ? e.status : undefined), bad: true })
    } finally {
      setBusy(null)
    }
  }

  async function remove() {
    setBusy('remove')
    setLine(null)
    try {
      setState(stateOf(await api<unknown>('DELETE', '/account/github')))
      setLine({ text: REMOVED, bad: false })
    } catch {
      setLine({ text: REMOVE_FAILED, bad: true })
    } finally {
      setBusy(null)
    }
  }

  return (
    <section className="pr-card" id="github">
      <h2>GitHub</h2>
      <p className="pr-muted">{t(INTRO)}</p>
      {state?.connected ? (
        <>
          <p>
            <strong>{t(CONNECTED, { login: state.login ?? '' })}</strong>
          </p>
          <button type="button" style={{ alignSelf: 'flex-start' }} disabled={busy !== null} onClick={() => void remove()}>
            {busy === 'remove' ? t(REMOVING) : t(REMOVE)}
          </button>
        </>
      ) : (
        state && (
          <div className="pr-form">
            {state.problem && <p className="error">{t(UNREADABLE)}</p>}
            <label>
              {t(TOKEN_LABEL)}
              <input
                type="password"
                value={token}
                onChange={(e) => setToken(e.target.value)}
                maxLength={TOKEN_MAX + 20}
                autoComplete="new-password"
                spellCheck={false}
              />
            </label>
            <button type="button" disabled={busy !== null || !token.trim()} onClick={() => void save()}>
              {busy === 'save' ? t(SAVING) : t(SAVE)}
            </button>
          </div>
        )
      )}
      {line && (
        <p className={line.bad ? 'error' : 'pr-muted'} role="status">
          {t(line.text)}
        </p>
      )}
      <p>{t(HONEST)}</p>
      {state && !state.connected && (
        <>
          <p>
            <strong>{t(HOW)}</strong>
          </p>
          <ol className="pr-steps">
            <li>
              {t(STEP_OPEN)}{' '}
              <a href={TOKEN_PAGE} target="_blank" rel="noreferrer">
                {t(OPEN_PAGE)}
              </a>
            </li>
            <li>{t(STEP_REPOS)}</li>
            <li>{t(STEP_PERMISSIONS)}</li>
            <li>{t(STEP_PASTE)}</li>
          </ol>
          <p className="pr-muted">{t(NO_TOKEN)}</p>
        </>
      )}
    </section>
  )
}
