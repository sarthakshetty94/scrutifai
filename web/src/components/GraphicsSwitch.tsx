import { useEffect, useRef, useState } from 'react'
import { api } from '../api'
import { t } from '../i18n'
import { askGraphics, canSwitch, modeFor, noteLine, setGraphics, stateLine, wantedOn, type GraphicsStatus, type Mode } from '../graphics.ts'

// The graphics card card of the Programs page (pages/Programs.tsx), in the open edition on the PC that runs ScrutifAI:
// one line that says whether computers with the PC's graphics card are on, off or not possible there, and the switch.
// The PC does the work and decides what is safe (graphics.ts): it never ends a running computer for this, so with
// computers running the change is made at the next start, and the PC's line says so. Until the PC has answered, and
// when it does not answer or has no switch to show, there is no card: the card above already says when this PC does
// not answer.

type Flag = { aborted: boolean }

export default function GraphicsSwitch() {
  const [status, setStatus] = useState<GraphicsStatus | null>(null)
  const [line, setLine] = useState('') // the PC's line after a change, or what went wrong
  const [failed, setFailed] = useState(false)
  const [busy, setBusy] = useState(false)
  const shown = useRef<Flag>({ aborted: false })

  useEffect(() => {
    const flag: Flag = { aborted: false }
    shown.current = flag
    void askGraphics(api, { signal: flag }).then((r) => {
      if (!flag.aborted) setStatus(r.status)
    })
    return () => {
      flag.aborted = true
    }
  }, [])

  async function send(mode: Mode) {
    const flag = shown.current
    setBusy(true)
    setFailed(false)
    setLine('')
    const r = await setGraphics(api, mode, { signal: flag })
    if (!r || flag.aborted) return // the page was left
    if (r.status) setStatus(r.status)
    setLine(r.line)
    setFailed(r.failed)
    setBusy(false)
  }

  if (!status) return null
  const note = noteLine(status)

  return (
    <section className="pr-card">
      <h2>{t('Graphics card')}</h2>
      <label className="pr-pick">
        <input
          type="checkbox"
          role="switch"
          checked={wantedOn(status)}
          disabled={busy || !canSwitch(status)}
          data-track="Graphics card switch"
          onChange={(e) => void send(modeFor(e.target.checked))}
        />
        <span className="pr-row-main">
          <strong>{t('Graphics card computers')}</strong>
          <small>{t(stateLine(status))}</small>
          {note && <small>{t(note)}</small>}
        </span>
      </label>
      {status.pending && !busy && (
        <button type="button" style={{ alignSelf: 'flex-start' }} onClick={() => void send(status.mode)}>
          {t('Do it now')}
        </button>
      )}
      <div role="status" aria-live="polite">
        {busy && <p className="pr-muted">{t('Working on this PC…')}</p>}
        {!busy && line && <p className={failed ? 'error' : 'pr-muted'}>{t(line)}</p>}
      </div>
    </section>
  )
}
