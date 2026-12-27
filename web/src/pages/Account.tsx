import addon from '../addon'
import { OPEN_EDITION } from '../addon/open.ts'
import { GitHubBox } from '../components/o1/GitHubBox'
import { t } from '../i18n'

// `/account`: who is signed in, tokens and sign out. In the open edition, the GitHub token for the teams'
// repositories (components/o1/GitHubBox.tsx). The add-on's part (addon.AccountExtra) goes below.

export default function Account({ email, signOut }: { email: string; signOut: () => void }) {
  const Extra = addon.AccountExtra
  return (
    <>
      <h1>{t('Account')}</h1>
      <section className="pr-card">
        <p>
          {t('Signed in as {email}', { email })}
        </p>
        <p>
          <a href="/connect#tokens">{t('Tokens and connected tools')}</a>
        </p>
        <button type="button" style={{ alignSelf: 'flex-start' }} data-track="Sign out" onClick={signOut}>
          {t('Sign out')}
        </button>
      </section>
      {OPEN_EDITION && <GitHubBox />}
      {Extra && <Extra />}
    </>
  )
}
