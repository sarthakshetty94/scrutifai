import { useCallback, useEffect, useState, type ReactNode } from 'react'
import { setSignedIn } from '../api'
import type { Session } from '../addon/types.ts'
import { t } from '../i18n'
import { NEW_LINK_COMMAND, OPEN_FROM_ICON, START_COMMAND, signOutLocal, whoIsSignedIn } from '../localSession'

// The open edition's sign-in (localSession.ts): ScrutifAI's icon on the desktop opens it signed in, and so does one
// command. Signed out, every page is one short note that says so: the icon first, the command second. An add-on's
// Gate replaces this.
export default function LocalGate({ children }: { children: (s: Session) => ReactNode }) {
  // undefined: still asking the server. null: nobody is signed in.
  const [owner, setOwner] = useState<string | null | undefined>(undefined)
  const check = useCallback(() => void whoIsSignedIn().then(setOwner), [])
  useEffect(check, [check])
  // Set during render so children's first requests already know who they are from.
  setSignedIn(!!owner)
  if (owner === undefined) return <p className="panel">{t('Loading...')}</p>
  if (owner === null) {
    return (
      <div className="panel">
        <h2>{t(OPEN_FROM_ICON)}</h2>
        <p>{t('The icon starts ScrutifAI and signs you in.')}</p>
        <p>
          {t('No icon on this PC? Type this in a terminal instead:')} <code className="pr-file">{NEW_LINK_COMMAND}</code>
        </p>
        <p>
          {t('If ScrutifAI is not running, start it first:')} <code className="pr-file">{START_COMMAND}</code>
        </p>
        <button
          type="button"
          onClick={() => {
            setOwner(undefined)
            check()
          }}
        >
          {t('Try again')}
        </button>
      </div>
    )
  }
  return children({
    email: owner,
    signOut: () => {
      void signOutLocal().then(() => setOwner(null))
    },
  })
}
