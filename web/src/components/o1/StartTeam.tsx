import { useEffect, useRef, useState } from 'react'
import { api } from '../../api'
import { t } from '../../i18n'
import { go } from '../../router'
import { wasConnected } from '../../cloudConnect.ts'
import { MAX_WORKERS, agentChoices, agentsOf, askPc, memberLabels, placeChoices, placeOf, progressLine, teamIdOf, teamIntro, teamPayload, type AgentChoice, type Place } from '../../localAgents.ts'

// Home's Start a team box in the open edition: the task, how many workers, and the agent each member uses. The host
// helper on this PC makes the team and starts every member's agent (cli/src/agents/team.ts), then the team page opens.
// The computers run on this PC, or on ScrutifAI's servers once the More computers page has connected this PC to them.

const PLACE_NAME: Record<Place, string> = { local: 'This PC', cloud: 'ScrutifAI\'s servers' }

/** `onAgents`: told how many choices of agent are ready once this PC has answered (0 when it did not), and whether
 *  it answered at all: Home asks this PC nothing more when it did not. */
export function StartTeam({ onAgents }: { onAgents?: (ready: number, answered: boolean) => void }) {
  const [choices, setChoices] = useState<AgentChoice[] | null>(null)
  const [task, setTask] = useState('')
  const [workers, setWorkers] = useState(0)
  const [picks, setPicks] = useState<string[]>([])
  const [place, setPlace] = useState<Place>('local')
  const [busy, setBusy] = useState(false)
  const [line, setLine] = useState('')
  const [failed, setFailed] = useState(false)
  const gone = useRef({ aborted: false })

  useEffect(() => {
    const flag = gone.current
    flag.aborted = false
    const known = (list: AgentChoice[], answered = false) => {
      setChoices(list)
      onAgents?.(list.length, answered)
    }
    askPc(api, 'agent_status', {}, { signal: flag })
      .then((r) => {
        if (r.status === 'done') known(agentChoices(agentsOf(r.result)), true)
        else if (r.status === 'failed') {
          known([])
          setLine(t(progressLine(r, 0)))
          setFailed(true)
        }
      })
      .catch(() => known([]))
    return () => {
      flag.aborted = true
    }
  }, [onAgents])

  const labels = memberLabels(workers)

  async function start() {
    const payload = teamPayload(task, labels.map((_, i) => picks[i] ?? ''), choices ?? [], placeOf(place, wasConnected()))
    if (!payload) return
    setBusy(true)
    setFailed(false)
    setLine(t('Asking this PC…'))
    try {
      const r = await askPc(api, 'start_team', { ...payload }, { onUpdate: (u, ms) => setLine(t(progressLine(u, ms))), signal: gone.current })
      const id = r.status === 'done' ? teamIdOf(r.result) : null
      setLine(t(progressLine(r, 0)))
      setFailed(!id)
      if (id) go(`/teams/${id}`)
    } catch (e) {
      setLine((e as Error).message || t('That did not work. Try again.'))
      setFailed(true)
    } finally {
      setBusy(false)
    }
  }

  return (
    <section className="o1-box" id="start-team">
      <h2 className="o1-box-title">{t('Start a team')}</h2>
      <p className="o1-small">{t(teamIntro(placeOf(place, wasConnected())))}</p>
      {choices === null ? (
        <p className="o1-caption">{t('Loading...')}</p>
      ) : choices.length === 0 ? (
        <p className="o1-small">
          {t('No agent is ready yet.')} <a href="/connect#agents">{t('Connect one first')}</a>
        </p>
      ) : (
        <div className="o1-fields">
          <label>
            {t('What should the team do?')}
            <textarea rows={3} value={task} onChange={(e) => setTask(e.target.value)} maxLength={8000} />
          </label>
          <label>
            {t('Workers')}
            <select value={workers} onChange={(e) => setWorkers(Number(e.target.value))}>
              {Array.from({ length: MAX_WORKERS + 1 }, (_, n) => (
                <option key={n} value={n}>
                  {n === 0 ? t('None to start with. The Lead asks for them.') : n}
                </option>
              ))}
            </select>
          </label>
          {labels.map((label, i) => (
            <label key={label}>
              {label === 'Lead' ? t('The Lead uses') : t('{label} uses', { label })}
              <select value={picks[i] ?? choices[0].value} onChange={(e) => setPicks(labels.map((_, j) => (j === i ? e.target.value : (picks[j] ?? choices[0].value))))}>
                {choices.map((c) => (
                  <option key={c.value} value={c.value}>
                    {c.label}
                  </option>
                ))}
              </select>
            </label>
          ))}
          <label>
            {t('Where the computers run')}
            <select value={placeOf(place, wasConnected())} onChange={(e) => setPlace(e.target.value === 'cloud' ? 'cloud' : 'local')}>
              {placeChoices(wasConnected()).map((p) => (
                <option key={p} value={p}>
                  {t(PLACE_NAME[p])}
                </option>
              ))}
            </select>
          </label>
          <button type="button" className="o1-btn o1-btn-primary" disabled={busy || !task.trim()} onClick={start}>
            {busy ? t('Starting…') : t('Start team')}
          </button>
        </div>
      )}
      {line && (
        <p className={failed ? 'error' : 'o1-caption'} role="status">
          {line}
        </p>
      )}
    </section>
  )
}
