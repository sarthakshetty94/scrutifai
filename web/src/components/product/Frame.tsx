import { useEffect, useState } from 'react'
import type { Me } from '../../api'
import { t } from '../../i18n'
import { AppNav } from '../o1/AppNav'
import '../../product.css'

// The frame of Home, Connect and Account: the O1 app bar (components/o1/AppNav.tsx), the page below it.

export function Frame({
  brand,
  path,
  email,
  me,
  signOut,
  children,
}: {
  brand: React.ReactNode
  path: string
  email: string // '' when nobody is signed in
  me: Me | null // GET /me, null until it loads
  signOut: () => void
  children: React.ReactNode
}) {
  return (
    <div className="pr">
      <AppNav brand={brand} path={path} email={email} me={me} signOut={signOut} />
      <main className="pr-main">{children}</main>
    </div>
  )
}

/** A block to copy, with its Copy button. */
export function CopyBlock({ text, label, oneLine = false }: { text: string; label?: string; oneLine?: boolean }) {
  const [copied, setCopied] = useState(false)
  useEffect(() => setCopied(false), [text])
  async function copy() {
    try {
      await navigator.clipboard.writeText(text)
      setCopied(true)
      window.setTimeout(() => setCopied(false), 2000)
    } catch {
      /* the text is on screen to copy by hand */
    }
  }
  return (
    <div className={oneLine ? 'pr-copy one-line' : 'pr-copy'}>
      <pre aria-label={label}>{text}</pre>
      <button type="button" className={copied ? 'done' : undefined} onClick={copy}>
        {copied ? t('Copied') : t('Copy')}
      </button>
    </div>
  )
}
