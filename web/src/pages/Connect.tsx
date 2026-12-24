import { useEffect, useRef, useState } from 'react'
import { api } from '../api'
import { t } from '../i18n'
import { openAuth } from '../signin'
import { CopyBlock } from '../components/product/Frame'
import { LocalAgents } from '../components/o1/LocalAgents'
import { OwnTools } from '../components/o1/OwnTools'
import { OPEN_EDITION } from '../addon/open.ts'
import { lastUsed } from './Home'
import { onThisPc, tabFor } from '../ownTools.ts'
import {
  OPEN_COMMAND_WHEN,
  OR_BY_HAND,
  TOOLS,
  TOOL_COMMAND_SAYS,
  WEB_TOOLS_NOTE,
  commandSays,
  connectedTools,
  mcpUrlFor,
  oneCommand,
  openOnThisPc,
  setupFor,
  toolCommand,
  toolName,
  toolOrDefault,
  toolsFor,
  type ApiToken,
  type ToolId,
} from '../connect.ts'

// `/connect` (ship plan PD2): the one command first, then one tab per tool with one block to copy and 1-3 steps, then
// tokens for tools that cannot sign in by themselves, with the tools that have connected and Revoke.
// Each tab starts with one line for its tool (`npx scrutifai connect --tool <id>`) where the command knows the tool.
//
// The open edition on the user's own PC, signed in (easy-start round): the app does the work, so the order is the
// agents box, then "Use ScrutifAI inside your own AI tool" (one Add button per tool, components/o1/OwnTools.tsx),
// then the tabs closed under "Set it up by hand", then the tokens. No page on the user's own PC shows the command
// to run in a terminal (signed in or not): the Add buttons do that job, and the server address is under the tabs.

type MadeToken = ApiToken & { token: string }

function toolFromAddress(): ToolId {
  return toolOrDefault(new URLSearchParams(location.search).get('tool'))
}

export default function Connect({ signedIn }: { signedIn: boolean }) {
  const [picked, setTool] = useState<ToolId>(toolFromAddress)
  const [mcpUrl, setMcpUrl] = useState(() => mcpUrlFor(location.origin))
  const [made, setMade] = useState<MadeToken | null>(null)
  // The by-hand part on the user's own PC: closed, unless the link names a tool (Home's chips) or a tool could not be added.
  const [byHand, setByHand] = useState(() => new URLSearchParams(location.search).has('tool'))
  const [added, setAdded] = useState(0) // counts the tools added from the box, so the list of tokens is read again
  const tabs = useRef<HTMLDivElement>(null)
  const thisPc = openOnThisPc(OPEN_EDITION, location.origin)
  const local = onThisPc(OPEN_EDITION, signedIn, location.origin)
  // The open edition on the user's own PC leaves out the tools that call from the web (connect.ts toolsFor). A link
  // that names one of them (?tool=chatgpt) shows the first tool.
  const tools = toolsFor(mcpUrl, OPEN_EDITION)
  const tool = tools.some((x) => x.id === picked) ? picked : tools[0].id

  function pick(id: ToolId, focus = false) {
    setTool(id)
    const q = new URLSearchParams(location.search)
    q.set('tool', id)
    history.replaceState(history.state, '', `${location.pathname}?${q}${location.hash}`)
    if (focus) tabs.current?.querySelector<HTMLButtonElement>(`[data-tool="${id}"]`)?.focus()
  }

  function onTabKey(e: React.KeyboardEvent) {
    const i = tools.findIndex((x) => x.id === tool)
    const step = e.key === 'ArrowRight' ? 1 : e.key === 'ArrowLeft' ? -1 : 0
    if (!step) return
    e.preventDefault()
    pick(tools[(i + step + tools.length) % tools.length].id, true)
  }

  // A tool the PC could not change: the by-hand part opens at that tool's tab.
  function byHandFor(id: string) {
    const tab = tabFor(id, tools)
    if (tab) pick(tab)
    setByHand(true)
  }

  useEffect(() => {
    if (location.hash === '#tokens' || location.hash === '#agents' || location.hash === '#own-tools') document.getElementById(location.hash.slice(1))?.scrollIntoView()
  }, [])

  const setup = setupFor(tool, { mcpUrl, apiUrl: mcpUrl.replace(/\/mcp$/, ''), token: made?.token })
  const name = tool === 'any' || tool === 'api' ? t(toolName(tool)) : toolName(tool)
  // On the user's own PC the box adds the tool, so no tab sends anyone to a terminal first.
  const easy = thisPc ? null : toolCommand(tool)

  const byHandCards = (
    <>
      {!thisPc && (
        <section className="pr-card">
          <h2>{t('Easiest: one command')}</h2>
          <p className="pr-muted">
            {t(commandSays(OPEN_EDITION))}
            {OPEN_EDITION && <> {t(OPEN_COMMAND_WHEN)}</>}
          </p>
          <CopyBlock text={oneCommand(OPEN_EDITION)} label={t('The one command')} oneLine />
          <p className="pr-muted">
            {t('Server address for any tool:')} <code className="pr-file">{mcpUrl}</code>
          </p>
        </section>
      )}

      <section className="pr-card">
        <h2>{thisPc ? t('Pick your tool') : t('Or pick your tool')}</h2>
        <div className="pr-tabs" role="tablist" aria-label={t('Tools')} ref={tabs} onKeyDown={onTabKey}>
          {tools.map((x) => (
            <button
              key={x.id}
              type="button"
              role="tab"
              id={`tab-${x.id}`}
              data-tool={x.id}
              aria-selected={x.id === tool}
              aria-controls="tool-panel"
              tabIndex={x.id === tool ? 0 : -1}
              onClick={() => pick(x.id)}
            >
              {x.id === 'any' || x.id === 'api' ? t(x.name) : x.name}
            </button>
          ))}
        </div>
        <div className="pr-panel" role="tabpanel" id="tool-panel" aria-labelledby={`tab-${tool}`}>
          {easy && (
            <>
              <p className="pr-muted">
                {t(TOOL_COMMAND_SAYS, { name })}
                {OPEN_EDITION && <> {t(OPEN_COMMAND_WHEN)}</>}
              </p>
              <CopyBlock text={easy} label={name} oneLine />
              <h3 className="o1-label">{t(OR_BY_HAND)}</h3>
            </>
          )}
          {setup.link && (
            <a className="pr-link-button" href={setup.link.href} target={setup.link.href.startsWith('https:') ? '_blank' : undefined} rel="noreferrer">
              {t(setup.link.label)}
            </a>
          )}
          {setup.file && (
            <p className="pr-muted">
              {t('File:')} <code className="pr-file">{setup.file}</code>
            </p>
          )}
          <CopyBlock text={setup.copy} label={name} />
          <ol className="pr-steps">
            {setup.steps.map((s) => (
              <li key={s}>{t(s)}</li>
            ))}
          </ol>
          {setup.needsToken && !made && <p className="pr-note">{t('This needs a token. Make one below and it is filled in here.')}</p>}
        </div>
        {thisPc && (
          <p className="pr-muted">
            {t('Server address for any tool:')} <code className="pr-file">{mcpUrl}</code>
          </p>
        )}
        {tools.length < TOOLS.length && (
          <p className="pr-muted">
            {t(WEB_TOOLS_NOTE)} <a href="/more-computers">{t('More computers')}</a>
          </p>
        )}
      </section>
    </>
  )

  return (
    <>
      <div className="pr-panel">
        <h1>{t('Connect your agent')}</h1>
        <p className="pr-lead">{t('Your agent runs on your computer with your own account. ScrutifAI gives it computers to work on.')}</p>
      </div>

      {/* The open edition, signed in: agents set up from the app on this PC (spec 2026-12-22). */}
      {OPEN_EDITION && signedIn && <LocalAgents />}

      {local ? (
        <>
          <OwnTools onByHand={byHandFor} onAdded={() => setAdded((n) => n + 1)} />
          <details className="pr-byhand" open={byHand} onToggle={(e) => setByHand(e.currentTarget.open)}>
            <summary>{t('Set it up by hand')}</summary>
            <div className="pr-byhand-body">{byHandCards}</div>
          </details>
        </>
      ) : (
        byHandCards
      )}

      <Tokens signedIn={signedIn} made={made} onMade={setMade} onAddress={setMcpUrl} refresh={added} />

      <p className="pr-note">
        {t('Files and web pages on a computer can carry instructions meant to trick your agent. Keep its permission prompts on.')}
      </p>
    </>
  )
}

function Tokens({
  signedIn,
  made,
  onMade,
  onAddress,
  refresh,
}: {
  signedIn: boolean
  made: MadeToken | null
  onMade: (m: MadeToken | null) => void
  onAddress: (url: string) => void
  refresh: number // changes when a tool was added from the page: the list is read again
}) {
  const [tokens, setTokens] = useState<ApiToken[] | null>(null)
  const [name, setName] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')

  async function load() {
    try {
      const r = await api<{ tokens: ApiToken[]; mcp_url?: string }>('GET', '/me/api-tokens')
      setTokens(connectedTools(r.tokens))
      if (r.mcp_url) onAddress(r.mcp_url)
    } catch (e) {
      setTokens([])
      setError((e as Error).message)
    }
  }

  useEffect(() => {
    if (signedIn) load()
  }, [signedIn, refresh])

  async function make() {
    setBusy(true)
    setError('')
    try {
      onMade(await api<MadeToken>('POST', '/me/api-tokens', { name: name.trim() || 'My agent' }))
      setName('')
      await load()
    } catch (e) {
      setError((e as Error).message)
    } finally {
      setBusy(false)
    }
  }

  async function revoke(id: string) {
    setError('')
    try {
      await api('DELETE', `/me/api-tokens/${id}`)
      if (made?.id === id) onMade(null)
      await load()
    } catch (e) {
      setError((e as Error).message)
    }
  }

  return (
    <section className="pr-card" id="tokens">
      <h2>{t('Tokens and connected tools')}</h2>
      {!signedIn ? (
        <>
          <p className="pr-muted">{t('Sign in to make a token and see which tools have connected.')}</p>
          <button type="button" className="primary" style={{ alignSelf: 'flex-start' }} onClick={() => openAuth('/sign-in')}>
            {t('Sign in')}
          </button>
        </>
      ) : (
        <>
          <p className="pr-muted">{t('Most tools sign in through your browser. For the rest, make a token. Each sign-in and token shows here, and Revoke cuts it off.')}</p>
          {made && (
            <div className="pr-made">
              <strong>{t('Copy your token now. It is shown only once.')}</strong>
              <CopyBlock text={made.token} label={t('Token')} oneLine />
              <p className="pr-muted">{t('It is also filled in to the setup above.')}</p>
              <button type="button" style={{ alignSelf: 'flex-start' }} onClick={() => onMade(null)}>
                {t('Done')}
              </button>
            </div>
          )}
          <div className="pr-form">
            <label>
              {t('Token name')}
              <input value={name} onChange={(e) => setName(e.target.value)} placeholder={t('My agent')} maxLength={60} autoComplete="off" />
            </label>
            <button type="button" disabled={busy} onClick={make}>
              {busy ? t('Making…') : t('Make token')}
            </button>
          </div>
          {tokens === null ? (
            <p className="pr-empty">{t('Loading...')}</p>
          ) : tokens.length === 0 ? (
            <p className="pr-empty">{t('Nothing connected yet.')}</p>
          ) : (
            <ul className="pr-list">
              {tokens.map((tok) => (
                <li key={tok.id}>
                  <span className="pr-row-main">
                    <strong>
                      {tok.name || t('(no name)')} <span className="pr-muted">…{tok.last4}</span>
                    </strong>
                    <small>{lastUsed(tok.last_used_at)}</small>
                  </span>
                  <button type="button" onClick={() => revoke(tok.id)}>
                    {t('Revoke')}
                  </button>
                </li>
              ))}
            </ul>
          )}
        </>
      )}
      {error && <p className="error">{error}</p>}
    </section>
  )
}
