import { useEffect, useRef, useState } from 'react'
import { api } from '../../api'
import { t } from '../../i18n'
import {
  KEY_PROVIDERS,
  SUBSCRIPTIONS,
  agentsOf,
  askPc,
  keyPayload,
  progressLine,
  serversOf,
  type AgentState,
  type LocalServer,
  type PcRequest,
} from '../../localAgents.ts'

// The Connect page's first box in the open edition (spec A1-A5): pick how your agents think, and ScrutifAI sets it up
// on this PC through the host helper. A subscription installs that company's tool and starts its own sign-in. An API
// key or a model on this PC is used through opencode. The key goes to the PC once and is never shown again.

type Kind = 'subscription' | 'key' | 'local'
const KINDS: { id: Kind; label: string }[] = [
  { id: 'subscription', label: 'A subscription' },
  { id: 'key', label: 'An API key' },
  { id: 'local', label: 'A model on this PC' },
]

export function LocalAgents() {
  const [kind, setKind] = useState<Kind>('subscription')
  const [agents, setAgents] = useState<AgentState[] | null>(null)
  const [busy, setBusy] = useState('') // what is being set up: a tool id, 'key', 'local' or 'look'
  const [line, setLine] = useState('')
  const [failed, setFailed] = useState(false)
  const [provider, setProvider] = useState<string>(KEY_PROVIDERS[0].id)
  const [apiKey, setApiKey] = useState('')
  const [model, setModel] = useState('')
  const [baseUrl, setBaseUrl] = useState('')
  const [region, setRegion] = useState('') // the AWS region typed: empty means the provider's own, or the saved one
  const [servers, setServers] = useState<LocalServer[] | null>(null)
  const [address, setAddress] = useState('')
  const [picked, setPicked] = useState<Record<string, string>>({})
  const gone = useRef({ aborted: false })

  async function refresh() {
    try {
      const r = await askPc(api, 'agent_status', {}, { signal: gone.current })
      if (r.status === 'done') setAgents(agentsOf(r.result))
      else if (r.status === 'failed') {
        setAgents((v) => v ?? [])
        setLine(t(progressLine(r, 0)))
        setFailed(true)
      }
    } catch {
      setAgents((v) => v ?? [])
    }
  }

  useEffect(() => {
    const flag = gone.current
    flag.aborted = false
    refresh()
    return () => {
      flag.aborted = true
    }
  }, [])

  // Send one request to the PC and show its lines. True when it ended well.
  async function run(what: string, send: (onUpdate: (r: PcRequest, ms: number) => void) => Promise<PcRequest>): Promise<PcRequest | null> {
    setBusy(what)
    setFailed(false)
    setLine(t('Asking this PC…'))
    try {
      const r = await send((u, ms) => setLine(t(progressLine(u, ms))))
      setLine(t(progressLine(r, 0)))
      setFailed(r.status !== 'done')
      return r.status === 'done' ? r : null
    } catch (e) {
      setLine((e as Error).message || t('That did not work. Try again.'))
      setFailed(true)
      return null
    } finally {
      setBusy('')
    }
  }

  // `again`: the agent is already connected and the user pressed "Connect again", so the PC signs in once more.
  async function connect(tool: string, again: boolean) {
    const payload = again ? { tool, again: true } : { tool }
    const ok = await run(tool, (onUpdate) => askPc(api, 'install_agent', payload, { onUpdate, signal: gone.current }))
    if (ok) await refresh()
  }

  const chosen = KEY_PROVIDERS.find((p) => p.id === provider)

  async function saveKey() {
    const payload = keyPayload({ provider, apiKey, model, baseUrl: provider === 'custom' ? baseUrl : '', region: chosen?.region ? region : '' })
    setApiKey('') // sent once, never kept in the page
    const ok = await run('key', (onUpdate) => askPc(api, 'install_agent', payload, { onUpdate, signal: gone.current }))
    if (ok) {
      setModel('')
      await refresh()
    }
  }

  async function look() {
    const ok = await run('look', (onUpdate) => askPc(api, 'list_local_models', address.trim() ? { baseUrl: address.trim() } : {}, { onUpdate, signal: gone.current }))
    if (ok) {
      setServers(serversOf(ok.result))
      setLine('')
    }
  }

  async function pickLocal(server: LocalServer) {
    const name = picked[server.id] ?? server.models[0] ?? ''
    const payload = keyPayload({ provider: server.id, apiKey: '', model: name, baseUrl: server.id === 'custom' ? server.baseUrl : '' })
    const ok = await run('local', (onUpdate) => askPc(api, 'install_agent', payload, { onUpdate, signal: gone.current }))
    if (ok) await refresh()
  }

  const stateOf = (tool: string) => agents?.find((a) => a.tool === tool)
  const ready = (agents ?? []).filter((a) => a.ready)

  return (
    <section className="pr-card" id="agents">
      <h2>{t('Run agents from this app')}</h2>
      <p className="pr-muted">{t('Pick how your agents think. ScrutifAI sets it up on this PC. You install nothing yourself.')}</p>
      <div className="pr-tabs" role="tablist" aria-label={t('Kinds of agent')}>
        {KINDS.map((k) => (
          <button key={k.id} type="button" role="tab" aria-selected={k.id === kind} onClick={() => setKind(k.id)}>
            {t(k.label)}
          </button>
        ))}
      </div>

      {kind === 'subscription' && (
        <>
          <p className="pr-muted">{t('Use a plan you already pay for. You sign in with that company in a window on this PC.')}</p>
          <ul className="pr-list">
            {SUBSCRIPTIONS.map((s) => {
              const a = stateOf(s.tool)
              return (
                <li key={s.tool}>
                  <span className="pr-row-main">
                    <strong>{s.name}</strong>
                    <small>{a?.ready ? t('Ready') : a?.installed ? t('{app} is on this PC. Sign in to use it.', { app: s.app }) : t('Uses {app}', { app: s.app })}</small>
                  </span>
                  <button type="button" disabled={busy !== ''} onClick={() => connect(s.tool, Boolean(a?.ready))}>
                    {busy === s.tool ? t('Connecting…') : a?.ready ? t('Connect again') : t('Connect')}
                  </button>
                </li>
              )
            })}
          </ul>
        </>
      )}

      {kind === 'key' && (
        <>
          <p className="pr-muted">{t('Your key is saved on this PC only, in a file only you can read. The app never shows it again.')}</p>
          <p className="pr-muted">{t('Agents that run on this PC can read files on this PC, a ChatGPT (Codex) agent included. So a saved API key is only as private as the team is trusted.')}</p>
          <div className="pr-form">
            <label>
              {t('Provider')}
              <select value={provider} onChange={(e) => setProvider(e.target.value)}>
                {KEY_PROVIDERS.map((p) => (
                  <option key={p.id} value={p.id}>
                    {p.id === 'custom' ? t(p.name) : p.name}
                  </option>
                ))}
              </select>
            </label>
            {provider === 'custom' && (
              <label>
                {t('Address')}
                <input value={baseUrl} onChange={(e) => setBaseUrl(e.target.value)} placeholder="https://example.com/v1" autoComplete="off" />
              </label>
            )}
            {chosen?.region && (
              <label>
                {t('AWS region')}
                <input value={region} onChange={(e) => setRegion(e.target.value)} placeholder={chosen.region} autoComplete="off" spellCheck={false} />
              </label>
            )}
            <label>
              {t('API key')}
              <input type="password" value={apiKey} onChange={(e) => setApiKey(e.target.value)} autoComplete="new-password" spellCheck={false} />
            </label>
            <label>
              {t('Model name')}
              <input value={model} onChange={(e) => setModel(e.target.value)} placeholder={t('As the provider writes it')} autoComplete="off" spellCheck={false} />
            </label>
            <button type="button" disabled={busy !== '' || !model.trim() || (provider === 'custom' && !baseUrl.trim())} onClick={saveKey}>
              {busy === 'key' ? t('Saving…') : t('Save')}
            </button>
          </div>
          {chosen?.hint && <p className="pr-muted">{t(chosen.hint)}</p>}
          {chosen?.region && <p className="pr-muted">{t('Leave the region empty for {region}, or for the one you saved before.', { region: chosen.region })}</p>}
        </>
      )}

      {kind === 'local' && (
        <>
          <p className="pr-muted">{t('Use a model that runs on this PC with Ollama or LM Studio. Nothing leaves your PC.')}</p>
          <div className="pr-form">
            <label>
              {t('Another address (optional)')}
              <input value={address} onChange={(e) => setAddress(e.target.value)} placeholder="http://127.0.0.1:8000/v1" autoComplete="off" />
            </label>
            <button type="button" disabled={busy !== ''} onClick={look}>
              {busy === 'look' ? t('Looking…') : t('Look for models')}
            </button>
          </div>
          {servers && (
            <ul className="pr-list">
              {servers.map((s) => (
                <li key={s.id}>
                  <span className="pr-row-main">
                    <strong>{s.id === 'custom' ? s.baseUrl : s.name}</strong>
                    {!s.running ? (
                      <small>{t('Not running on this PC.')}</small>
                    ) : s.models.length === 0 ? (
                      <small>{t('Running, with no models yet.')}</small>
                    ) : (
                      <select aria-label={t('Model')} value={picked[s.id] ?? s.models[0]} onChange={(e) => setPicked({ ...picked, [s.id]: e.target.value })}>
                        {s.models.map((m) => (
                          <option key={m} value={m}>
                            {m}
                          </option>
                        ))}
                      </select>
                    )}
                  </span>
                  <button type="button" disabled={busy !== '' || !s.running || s.models.length === 0} onClick={() => pickLocal(s)}>
                    {t('Use this model')}
                  </button>
                </li>
              ))}
            </ul>
          )}
          <p className="pr-note">{t('Small models often cannot work a computer well. They connect, but the results may be poor.')}</p>
        </>
      )}

      {line && (
        <p className={failed ? 'error' : 'pr-muted'} role="status">
          {line}
        </p>
      )}

      <h3 className="o1-label">{t('Ready to use')}</h3>
      {agents === null ? (
        <p className="pr-empty">{t('Loading...')}</p>
      ) : ready.length === 0 ? (
        <p className="pr-empty">{t('No agent is ready yet. Pick one above.')}</p>
      ) : (
        <ul className="pr-list">
          {ready.map((a) => (
            <li key={a.tool}>
              <span className="pr-row-main">
                <strong>{a.kind === 'key' ? t('API keys and models on this PC') : a.name}</strong>
                <small>{a.models.map((m) => m.name).join(', ')}</small>
              </span>
            </li>
          ))}
        </ul>
      )}
      {/* The next step of the first run (Home's two steps): with an agent ready, go and say what to do. */}
      {ready.length > 0 && (
        <a className="pr-link-button" href="/">
          {t('Next: start a team')}
        </a>
      )}
    </section>
  )
}
