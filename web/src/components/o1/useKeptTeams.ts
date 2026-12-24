// Your teams (components/o1/HomeBoxes.tsx): what each stopped team still keeps on this PC (team saving, the open
// edition: api/routes/team_continue.py). A hook of its own, apart from the components that show it (TeamAgain.tsx).
import { useEffect, useState } from 'react'
import { api } from '../../api'
import { OPEN_EDITION } from '../../addon/open.ts'
import { keptAll, type KeptState } from '../../teamContinue.ts'

/** The kept state of each stopped team, read again when the list of stopped teams changes. Empty in the hosted app. */
export function useKeptTeams(stoppedIds: string[]): Record<string, KeptState> {
  const [kept, setKept] = useState<Record<string, KeptState>>({})
  const key = stoppedIds.join(',')
  useEffect(() => {
    if (!OPEN_EDITION || !key) return
    let live = true
    void keptAll(api).then((k) => live && setKept(k))
    return () => {
      live = false
    }
  }, [key])
  return kept
}
