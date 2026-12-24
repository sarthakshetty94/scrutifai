import { useEffect, useState } from 'react'
import { api } from '../../api'
import { t } from '../../i18n'
import { OPEN_EDITION } from '../../addon/open.ts'
import { OPEN_COMMAND_WHEN, connectedTools, mcpUrlFor, oneCommand, openOnThisPc, splitTeams, toolOffered, type ApiToken, type TeamRow } from '../../connect.ts'
import { initials, runningFor, shortWhen } from '../../lib/format.ts'
import { shownEnded } from '../../teamContinue.ts'
import { AgainButton, DeleteRowButton, KeptNote, KeptTotal } from './TeamAgain'
import { useKeptTeams } from './useKeptTeams'

// The signed-in Home's boxes (o1/app-home.html): Connect your agent, Your teams.
// In the open edition on the user's own PC the Connect your agent box shows no command: it links to the Add buttons
// of the Connect page (components/o1/OwnTools.tsx), which add ScrutifAI to a tool with no terminal.

// The tools on Home, each opening its setup on the Connect page (RECOMMENDATION.md 5.1).
const HOME_TOOLS = [
  { id: 'claude-code', name: 'Claude Code' },
  { id: 'claude-desktop', name: 'Claude Desktop' },
  { id: 'codex', name: 'Codex' },
  { id: 'gemini', name: 'Gemini CLI' },
  { id: 'cursor', name: 'Cursor' },
  { id: 'vscode', name: 'VS Code' },
  { id: 'any', name: 'Any MCP client' },
  { id: 'api', name: 'REST API' },
] as const

/** A command or address with its Copy button. */
export function O1Copy({ text, prompt = false, label }: { text: string; prompt?: boolean; label?: string }) {
  const [copied, setCopied] = useState(false)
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
    <div className={prompt ? 'o1-cmd' : 'o1-addr'}>
      {prompt && (
        <span className="o1-prompt" aria-hidden="true">
          $
        </span>
      )}
      <code aria-label={label}>{text}</code>
      <button type="button" className="o1-btn o1-btn-secondary o1-btn-sm" onClick={copy}>
        {copied ? t('Copied') : t('Copy')}
      </button>
    </div>
  )
}

export function ConnectBox() {
  const [tokens, setTokens] = useState<ApiToken[] | null>(null)
  useEffect(() => {
    api<{ tokens: ApiToken[] }>('GET', '/me/api-tokens')
      .then((r) => setTokens(connectedTools(r.tokens)))
      .catch(() => setTokens([]))
  }, [])
  const mcpUrl = mcpUrlFor(location.origin)
  const thisPc = openOnThisPc(OPEN_EDITION, location.origin)
  return (
    <section className="o1-box" id="connect">
      <h2 className="o1-box-title">{t('Connect your agent')}</h2>
      {thisPc ? (
        <div className="o1-first">
          <p className="o1-small">{t('Already work in Claude Code, Codex or another tool? Add ScrutifAI to it.')}</p>
          <a className="o1-btn o1-btn-primary" href="/connect#own-tools">
            {t('Add to my tool')}
          </a>
        </div>
      ) : (
        <>
          <p className="o1-small">
            {t('Run this once. It adds ScrutifAI to the agents on your computer.')}
            {OPEN_EDITION && <> {t(OPEN_COMMAND_WHEN)}</>}
          </p>
          <O1Copy text={oneCommand(OPEN_EDITION)} prompt label={t('The one command')} />
        </>
      )}
      <p className="o1-label">{t('Or add the connector by hand')}</p>
      <div className="o1-chips">
        {HOME_TOOLS.filter((tool) => toolOffered(tool.id, mcpUrl, OPEN_EDITION)).map((tool) => (
          <a key={tool.id} className="o1-chip" href={`/connect?tool=${tool.id}`}>
            {tool.id === 'any' || tool.id === 'api' ? t(tool.name) : tool.name}
          </a>
        ))}
      </div>
      <O1Copy text={mcpUrl} label={t('Server address for any tool:')} />
      <div className="o1-connected">
        <p className="o1-label">{t('Connected')}</p>
        {tokens === null ? (
          <p className="o1-caption">{t('Loading...')}</p>
        ) : tokens.length === 0 ? (
          <p className="o1-caption">{t('Nothing connected yet.')}</p>
        ) : (
          tokens.slice(0, 4).map((tok) => (
            <div className="o1-agent-row" key={tok.id}>
              <span className="o1-agent-icon" aria-hidden="true">
                {initials(tok.name || '?')}
              </span>
              <div>
                <div className="o1-name">{tok.name || t('(no name)')}</div>
                <div className="o1-caption">
                  {tok.last_used_at ? t('Last used {date}', { date: shortWhen(tok.last_used_at) }) : t('Not used yet')}
                </div>
              </div>
            </div>
          ))
        )}
      </div>
    </section>
  )
}

export function TeamsBox() {
  const [teams, setTeams] = useState<TeamRow[] | null>(null)
  const [failed, setFailed] = useState(false)
  const [reads, setReads] = useState(0) // raised after a delete, so the list is read again at once
  useEffect(() => {
    let stop = false
    const load = () =>
      api<TeamRow[]>('GET', '/teams')
        .then((rows) => {
          if (stop) return
          setTeams(Array.isArray(rows) ? rows : [])
          setFailed(false)
        })
        .catch(() => {
          if (stop) return
          setTeams((v) => v ?? [])
          setFailed(true)
        })
    load()
    const timer = window.setInterval(load, 15000)
    return () => {
      stop = true
      window.clearInterval(timer)
    }
  }, [reads])
  const { live, ended } = splitTeams(teams ?? [])
  const kept = useKeptTeams(ended.map((r) => r.id))
  // The six newest stopped teams, and every older one that still keeps files: each has its Delete button.
  const rows = [...live, ...shownEnded(ended, kept)]
  function gone(id: string) {
    setTeams((v) => (v ?? []).filter((r) => r.id !== id))
    setReads((n) => n + 1)
  }
  return (
    <section className="o1-box">
      <h2 className="o1-box-title">{t('Your teams')}</h2>
      <KeptTotal kept={kept} />
      {teams === null ? (
        <p className="o1-caption">{t('Loading...')}</p>
      ) : rows.length === 0 ? (
        <p className="o1-small">
          {failed ? t('Your teams could not be loaded. Try again in a moment.') : t('No teams yet. Ask your agent to use ScrutifAI and its team shows up here.')}
        </p>
      ) : (
        <div className="o1-teams">
          {rows.map((team) => (
            <div className="o1-team-row" key={team.id}>
              <div className={team.live ? 'o1-thumb' : 'o1-thumb off'} aria-hidden="true">
                <svg viewBox="0 0 24 24">
                  <rect x="3" y="4.5" width="18" height="12" rx="2" />
                  <path d="M9 20h6M12 16.5V20" />
                </svg>
              </div>
              <div className="o1-team-main">
                <div className="o1-name">
                  {team.live && <i className="o1-dot" aria-hidden="true" />}
                  {team.name || t('Team')}
                </div>
                <div className="o1-meta">
                  {team.live
                    ? t('{n} computers, running for {time}', { n: team.members, time: runningFor(team.created_at) })
                    : t('Ended {date}', { date: shortWhen(team.stopped_at ?? team.created_at) })}
                  {!team.live && <KeptNote kept={kept[team.id]} />}
                </div>
              </div>
              <div className="o1-team-acts">
                {!team.live && <AgainButton id={team.id} kept={kept[team.id]} />}
                {!team.live && <DeleteRowButton id={team.id} name={team.name || t('Team')} onDeleted={() => gone(team.id)} />}
                <a className={team.live ? 'o1-btn o1-btn-primary o1-btn-sm' : 'o1-btn o1-btn-secondary o1-btn-sm'} href={`/teams/${team.id}`}>
                  {team.live ? t('Watch') : t('Files')}
                </a>
              </div>
            </div>
          ))}
        </div>
      )}
    </section>
  )
}
