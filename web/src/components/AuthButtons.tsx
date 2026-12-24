import { t } from '../i18n'
import { openAuth } from '../signin'

// Log in and Sign up, for a page that needs someone signed in. The page the person is on opens again afterwards.
export function AuthButtons() {
  return (
    <>
      <button type="button" className="primary" data-track="Guest log in" onClick={() => openAuth('/sign-in')}>
        {t('Log in')}
      </button>
      <button type="button" data-track="Guest sign up" onClick={() => openAuth('/sign-up')}>
        {t('Sign up')}
      </button>
    </>
  )
}
