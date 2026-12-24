import { t } from '../i18n'

export default function NotFound() {
  return (
    <div className="panel">
      <h2>{t('Page not found')}</h2>
      <p>{t('This address does not match any page. It may have moved, or the link may be wrong.')}</p>
      <p>
        <a href="/">{t('Go to Vibe Tasking')}</a>
      </p>
    </div>
  )
}
