import { useEffect, useRef, useState } from 'react'
import { LANGS, lang, setLang, t, type Lang } from '../i18n'

// Windows does not draw flag emoji, so the flags are small SVGs. Each language shows the flag of the country
// it is mostly spoken in for our users: English the UK, Urdu Pakistan.
export function Flag({ code }: { code: Lang }) {
  return (
    <svg className="flag" viewBox="0 0 30 20" aria-hidden="true" preserveAspectRatio="none">
      {FLAGS[code]}
    </svg>
  )
}

const FLAGS: Record<Lang, React.ReactNode> = {
  en: (
    <>
      <rect width="30" height="20" fill="#012169" />
      <path d="M0,0 L30,20 M30,0 L0,20" stroke="#fff" strokeWidth="4" />
      <path d="M0,0 L30,20 M30,0 L0,20" stroke="#C8102E" strokeWidth="1.4" />
      <path d="M15,0 V20 M0,10 H30" stroke="#fff" strokeWidth="6" />
      <path d="M15,0 V20 M0,10 H30" stroke="#C8102E" strokeWidth="3.4" />
    </>
  ),
  tr: (
    <>
      <rect width="30" height="20" fill="#E30A17" />
      <circle cx="11" cy="10" r="5" fill="#fff" />
      <circle cx="12.3" cy="10" r="4" fill="#E30A17" />
      <polygon points="14.20,10.00 15.86,9.46 15.86,7.72 16.88,9.13 18.54,8.59 17.52,10.00 18.54,11.41 16.88,10.87 15.86,12.28 15.86,10.54" fill="#fff" />
    </>
  ),
  ur: (
    <>
      <rect width="30" height="20" fill="#01411C" />
      <rect width="7.5" height="20" fill="#fff" />
      <circle cx="19" cy="10.5" r="5.4" fill="#fff" />
      <circle cx="20.6" cy="9.2" r="4.8" fill="#01411C" />
      <polygon points="20.21,6.30 21.25,6.95 22.20,6.16 21.90,7.36 22.95,8.01 21.72,8.10 21.42,9.30 20.96,8.15 19.72,8.24 20.67,7.44" fill="#fff" />
    </>
  ),
  'ar-PS': (
    <>
      <rect width="30" height="20" fill="#fff" />
      <rect width="30" height="6.67" fill="#000" />
      <rect y="13.33" width="30" height="6.67" fill="#007A3D" />
      <polygon points="0,0 10,10 0,20" fill="#CE1126" />
    </>
  ),
  'ar-SD': (
    <>
      <rect width="30" height="20" fill="#fff" />
      <rect width="30" height="6.67" fill="#D21034" />
      <rect y="13.33" width="30" height="6.67" fill="#000" />
      <polygon points="0,0 10,10 0,20" fill="#007229" />
    </>
  ),
  so: (
    <>
      <rect width="30" height="20" fill="#4189DD" />
      <polygon points="15.00,5.50 16.12,8.95 19.76,8.95 16.82,11.09 17.94,14.55 15.00,12.41 12.06,14.55 13.18,11.09 10.24,8.95 13.88,8.95" fill="#fff" />
    </>
  ),
}

export default function LanguagePicker() {
  const [open, setOpen] = useState(false)
  const box = useRef<HTMLDivElement>(null)
  const current = LANGS.find((l) => l.code === lang) ?? LANGS[0]

  // Close on a click outside or on Escape.
  useEffect(() => {
    if (!open) return
    const onDown = (e: MouseEvent) => {
      if (!box.current?.contains(e.target as Node)) setOpen(false)
    }
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setOpen(false)
    }
    document.addEventListener('mousedown', onDown)
    document.addEventListener('keydown', onKey)
    return () => {
      document.removeEventListener('mousedown', onDown)
      document.removeEventListener('keydown', onKey)
    }
  }, [open])

  return (
    <div className="lang-picker" ref={box}>
      <button type="button" className="lang-current" aria-haspopup="listbox" aria-expanded={open} aria-label={t('Language')} onClick={() => setOpen(!open)}>
        <Flag code={current.code} />
        <span>{current.name}</span>
        <span className="lang-caret" aria-hidden="true">
          ▾
        </span>
      </button>
      {open && (
        <ul className="lang-menu" role="listbox" aria-label={t('Language')}>
          {LANGS.map((l) => (
            <li key={l.code}>
              <button
                type="button"
                role="option"
                aria-selected={l.code === lang}
                className={l.code === lang ? 'on' : ''}
                lang={l.code}
                onClick={() => {
                  setOpen(false)
                  setLang(l.code)
                }}
              >
                <Flag code={l.code} />
                <span>{l.name}</span>
              </button>
            </li>
          ))}
        </ul>
      )}
    </div>
  )
}
