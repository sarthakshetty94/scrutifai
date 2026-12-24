import { useEffect, useRef, useState } from 'react'
import { api } from '../../api'
import { t } from '../../i18n'
import { progressLine } from '../../localAgents.ts'
import { ADDED_ROW, addTool, askTools, type OwnTool, type Row } from '../../ownTools.ts'

// The Connect page's second box in the open edition on the user's own PC: ScrutifAI inside a tool the user already
// works in. The PC says which tools it has, and Add makes ScrutifAI add itself to one: no terminal and no second
// sign-in. A tool the PC could not change opens the by-hand part of the page at that tool's tab (onByHand).

export function OwnTools({ onByHand, onAdded }: { onByHand: (id: string) => void; onAdded: () => void }) {
  const [tools, setTools] = useState<OwnTool[] | null>(null)
  const [line, setLine] = useState('Asking this PC…') // shown in place of the list: the wait, or why there is none (English)
  const [failed, setFailed] = useState(false)
  const [rows, setRows] = useState<Record<string, Row>>({})
  const [busy, setBusy] = useState('') // the id of the tool being added
  const [adding, setAdding] = useState('') // the PC's line while it adds (English)
  const gone = useRef({ aborted: false })

  async function look() {
    const r = await askTools(api, { signal: gone.current, onUpdate: (u, ms) => setLine(progressLine(u, ms)) })
    if (gone.current.aborted) return
    setTools(r.tools)
    setLine(r.line)
    setFailed(r.failed)
  }

  useEffect(() => {
    const flag = gone.current
    flag.aborted = false
    look()
    return () => {
      flag.aborted = true
    }
  }, [])

  function again() {
    setFailed(false)
    setLine('Asking this PC…')
    look()
  }

  async function add(tool: OwnTool) {
    setBusy(tool.id)
    setAdding('Asking this PC…')
    setRows((v) => Object.fromEntries(Object.entries(v).filter(([id]) => id !== tool.id)))
    // The wait is shown in the row. The end is the row's own sentence, not the PC's last line.
    const row = await addTool(api, tool, {
      signal: gone.current,
      onUpdate: (u, ms) => {
        if (u.status === 'queued' || u.status === 'running') setAdding(progressLine(u, ms))
      },
    })
    setBusy('')
    if (!row) return
    setRows((v) => ({ ...v, [tool.id]: row }))
    if (row.step === 'added') onAdded()
    if (row.step === 'failed' && row.byHand) onByHand(tool.id)
  }

  return (
    <section className="pr-card" id="own-tools">
      <h2>{t('Use ScrutifAI inside your own AI tool')}</h2>
      <p className="pr-muted">{t('Optional. For people who already work in Claude Code, Codex or another tool.')}</p>
      {tools === null ? (
        <>
          {line && (
            <p className={failed ? 'error' : 'pr-muted'} role="status">
              {t(line)}
            </p>
          )}
          {failed && (
            <button type="button" style={{ alignSelf: 'flex-start' }} onClick={again}>
              {t('Try again')}
            </button>
          )}
        </>
      ) : (
        <ul className="pr-list">
          {tools.map((tool) => {
            const row = rows[tool.id]
            return (
              <li key={tool.id} className={tool.found ? undefined : 'pr-off'}>
                <span className="pr-row-main">
                  <strong>{tool.name}</strong>
                  {!tool.found ? (
                    <small>{t('Not found on this PC')}</small>
                  ) : busy === tool.id ? (
                    <small role="status">{t(adding)}</small>
                  ) : row?.step === 'added' ? (
                    <small role="status">{t(ADDED_ROW, { name: tool.name })}</small>
                  ) : row?.step === 'failed' ? (
                    <small className="error" role="status">
                      {t(row.line.text, row.line.vars)}
                    </small>
                  ) : null}
                </span>
                {tool.found && row?.step !== 'added' && (
                  <button type="button" disabled={busy !== ''} onClick={() => add(tool)}>
                    {busy === tool.id ? t('Adding…') : t('Add')}
                  </button>
                )}
              </li>
            )
          })}
        </ul>
      )}
    </section>
  )
}
