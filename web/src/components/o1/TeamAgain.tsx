// Your teams (components/o1/HomeBoxes.tsx): a stopped team that still holds its files shows how much disk it holds,
// how long the files are kept, and a Start again button. Every stopped team has a Delete button (team saving, the
// open edition: api/routes/team_continue.py). The hook that reads the kept state is useKeptTeams.ts.
import { useState } from 'react'
import { api } from '../../api'
import { OPEN_EDITION } from '../../addon/open.ts'
import { openOnThisPc } from '../../connect.ts'
import { t } from '../../i18n'
import {
  DELETE_ROW_CONFIRM, DELETING, START_AGAIN, STARTING, deleteTeam, rowLeft, rowLine, startAgain, totalLine, whyLine,
  type KeptState, type Refusal,
} from '../../teamContinue.ts'

/** " · 12 MB kept on disk · 9 days left" after a stopped team's date. */
export function KeptNote({ kept }: { kept?: KeptState }) {
  const line = rowLine(kept)
  const left = rowLeft(kept)
  return (
    <>
      {line && <> · {t(line.key, line.vars)}</>}
      {left && <> · {t(left.key, left.vars)}</>}
    </>
  )
}

/** One line over the list: how much disk the stopped teams keep in all. Nothing when none keeps files. */
export function KeptTotal({ kept }: { kept: Record<string, KeptState> }) {
  const line = totalLine(kept)
  return line ? <p className="o1-caption o1-kept-total">{t(line.key, line.vars)}</p> : null
}

/** Delete on a stopped team's row: one confirm step that says what goes, then the same delete as the team page's. */
export function DeleteRowButton({ id, name, onDeleted }: { id: string; name: string; onDeleted: () => void }) {
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  if (!OPEN_EDITION) return null
  async function go() {
    if (!window.confirm(t(DELETE_ROW_CONFIRM, { name }))) return
    setBusy(true)
    setError(null)
    const out = await deleteTeam(api, id, openOnThisPc(OPEN_EDITION, location.origin))
    setBusy(false)
    if (out.ok) onDeleted()
    else setError(out.line)
  }
  return (
    <>
      {error && (
        <span className="o1-caption" role="alert">
          {t(error)}
        </span>
      )}
      <button type="button" className="o1-btn o1-btn-secondary o1-btn-sm" disabled={busy} onClick={() => void go()}>
        {busy ? t(DELETING) : t('Delete')}
      </button>
    </>
  )
}

/** Start again on a row of Your teams: starts the team, then opens its page. A refusal shows under the button. */
export function AgainButton({ id, kept }: { id: string; kept?: KeptState }) {
  const [busy, setBusy] = useState(false)
  const [refused, setRefused] = useState<Refusal | null>(null)
  if (!kept?.can_start) return null
  async function go() {
    setBusy(true)
    setRefused(null)
    const open = () => {
      location.href = `/teams/${id}`
    }
    // The page of the team is opened as soon as its computers are back; this PC goes on starting the agents.
    const out = await startAgain(api, id, { thisPc: openOnThisPc(OPEN_EDITION, location.origin), onStep: (s) => s === 'agents' && open() })
    if (out.ok) return open()
    setBusy(false)
    setRefused(out.refusal)
  }
  const why = refused && whyLine(refused)
  return (
    <>
      {why && (
        <span className="o1-caption" role="alert">
          {t(why.key, why.vars)}
        </span>
      )}
      <button type="button" className="o1-btn o1-btn-primary o1-btn-sm" disabled={busy} onClick={() => void go()}>
        {busy ? t(STARTING) : t(START_AGAIN)}
      </button>
    </>
  )
}
