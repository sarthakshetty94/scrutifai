import addon from '../addon'
import { t } from '../i18n'

// `/account`: who is signed in, tokens and sign out. The add-on's part (addon.AccountExtra) goes below.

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
      {Extra && <Extra />}
    </>
  )
}
