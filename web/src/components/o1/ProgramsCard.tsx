import { useEffect, useRef, useState } from 'react'
import { api } from '../../api'
import { t } from '../../i18n'
import { BASIC_CARD, askPrograms, cardDismissed, dismissCard, showBasicCard, type ProgramsStatus } from '../../programs.ts'

// Home's small card in the open edition on the PC that runs ScrutifAI: the computers have the basic programs, and the
// Programs page adds more. It asks the PC once, only after the PC has answered the Start a team box (`ask`), never
// again while the page is open, and not at all once the card was put away (this browser remembers that).

export function ProgramsCard({ ask }: { ask: boolean }) {
  const [status, setStatus] = useState<ProgramsStatus | null>(null)
  const [hidden, setHidden] = useState(() => cardDismissed())
  const asked = useRef(false)
  const left = useRef({ aborted: false }) // Home was left: stop reading the answer

  useEffect(() => {
    const flag = left.current
    flag.aborted = false
    return () => {
      flag.aborted = true
    }
  }, [])

  useEffect(() => {
    if (!ask || asked.current || cardDismissed()) return
    asked.current = true
    void askPrograms(api, { signal: left.current }).then((r) => setStatus(r.status))
  }, [ask])

  if (!showBasicCard(status, hidden)) return null
  return (
    <section className="o1-box">
      <p className="o1-small">{t(BASIC_CARD)}</p>
      <div className="o1-actions">
        <a className="o1-btn o1-btn-primary o1-btn-sm" href="/programs">
          {t('Choose programs')}
        </a>
        <button
          type="button"
          className="o1-btn o1-btn-secondary o1-btn-sm"
          onClick={() => {
            dismissCard()
            setHidden(true)
          }}
        >
          {t('Do not show this again')}
        </button>
      </div>
    </section>
  )
}
