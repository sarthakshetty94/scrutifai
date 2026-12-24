// The working files, apart from the results: a collapsed "All files" with one row per computer, each opened on demand
// (its saved files are asked for only then), folders collapsed, long folders shown a hundred rows at a time, and
// lock files and backups hidden unless "Show hidden files" is on. Every download is a link the browser saves itself;
// a computer or a folder downloads as one zip, streamed by the server.
import { memo, useEffect, useMemo, useState } from 'react'
import { t } from '../../i18n'
import { ROWS_STEP, formatSize, outputTree, shownRows, zipScope, type FileNode, type LinkRequest, type MemberOutputs, type TeamMember } from '../../team'
import { download, saveChecked, type TeamSource } from './source'

export const Icon = {
  folder: (
    <svg viewBox="0 0 24 24" aria-hidden="true">
      <path d="M3 6.5A1.5 1.5 0 0 1 4.5 5h4.6l2 2h8.4A1.5 1.5 0 0 1 21 8.5v9a1.5 1.5 0 0 1-1.5 1.5h-15A1.5 1.5 0 0 1 3 17.5z" />
    </svg>
  ),
  file: (
    <svg viewBox="0 0 24 24" aria-hidden="true">
      <path d="M6 3h8l4 4v13a1 1 0 0 1-1 1H6a1 1 0 0 1-1-1V4a1 1 0 0 1 1-1z" />
      <path d="M14 3v4h4" />
    </svg>
  ),
  down: (
    <svg viewBox="0 0 24 24" aria-hidden="true">
      <path d="M12 4v11M7 10.5l5 5 5-5M5 20h14" />
    </svg>
  ),
}

export function Spinner() {
  return <span className="team-spin" aria-hidden="true" />
}

// One download: asks for a signed link, then the browser saves it. Its own state, so pressing it redraws only it.
// `url`: a signed link the page already has (Results). A failed download shows the server's message when it gave one.
type Target = { source: TeamSource; req: LinkRequest } | { url: string }

export function DownloadButton(props: Target & { label: string; text?: string }) {
  const { label, text } = props
  const [state, setState] = useState<'idle' | 'busy' | 'failed'>('idle')
  const [why, setWhy] = useState('')
  async function go() {
    setState('busy')
    try {
      await ('url' in props ? saveChecked(props.url) : download(props.source, props.req))
      setState('idle')
    } catch (e) {
      setWhy((e as Error).message)
      setState('failed')
    }
  }
  return (
    <>
      {state === 'failed' && <span className="team-file-note is-bad">{why || t('Could not download. Try again.')}</span>}
      <button
        type="button"
        className={text ? 'team-btn' : 'team-icon-btn'}
        aria-label={label}
        title={label}
        disabled={state === 'busy'}
        onClick={() => void go()}
      >
        {Icon.down}
        {text}
      </button>
    </>
  )
}

// A tree of files. Folders start closed; an open folder shows its first hundred rows and a "Show more" button.
export function Tree({
  nodes,
  fileReq,
  folderReq,
}: {
  nodes: FileNode[]
  fileReq: (n: FileNode) => { source: TeamSource; req: LinkRequest } | null
  folderReq?: (n: FileNode) => { source: TeamSource; req: LinkRequest } | null
}) {
  const [open, setOpen] = useState<Record<string, boolean>>({})
  const [limit, setLimit] = useState<Record<string, number>>({})

  function rows(list: FileNode[], key: string, depth: number) {
    const { rows: shown, more } = shownRows(list, limit[key] ?? ROWS_STEP)
    return (
      <>
        {shown.map((n) => node(n, depth))}
        {more > 0 && (
          <li>
            <button
              type="button"
              className="team-more"
              style={{ marginInlineStart: 8 + depth * 16 }}
              onClick={() => setLimit((l) => ({ ...l, [key]: (l[key] ?? ROWS_STEP) + ROWS_STEP }))}
            >
              {t('Show {n} more', { n: Math.min(more, ROWS_STEP) })}
            </button>
          </li>
        )}
      </>
    )
  }

  function node(n: FileNode, depth: number) {
    const pad = { paddingInlineStart: 8 + depth * 16 }
    if (n.dir) {
      const isOpen = !!open[n.path]
      const zip = folderReq?.(n)
      return (
        <li key={n.path}>
          <div className="team-node is-dir" style={pad}>
            <button type="button" className="team-node-toggle" aria-expanded={isOpen} onClick={() => setOpen((s) => ({ ...s, [n.path]: !isOpen }))}>
              <span className={`team-caret${isOpen ? ' is-open' : ''}`} aria-hidden="true" />
              {Icon.folder}
              <span className="team-node-name">{n.name}</span>
              <span className="team-node-meta">
                {n.files === 1 ? t('1 file') : t('{n} files', { n: n.files })} · {formatSize(n.size)}
              </span>
            </button>
            {zip && <DownloadButton source={zip.source} req={zip.req} label={t('Download the folder {name}', { name: n.name })} />}
          </div>
          {isOpen && n.children.length > 0 && <ul>{rows(n.children, n.path, depth + 1)}</ul>}
        </li>
      )
    }
    const get = fileReq(n)
    return (
      <li key={n.path}>
        <div className="team-node" style={pad}>
          <span className="team-caret is-none" aria-hidden="true" />
          {Icon.file}
          <span className="team-node-name" title={n.path}>
            {n.name}
          </span>
          <span className="team-node-meta">{formatSize(n.size)}</span>
          {get && <DownloadButton source={get.source} req={get.req} label={t('Download {name}', { name: n.name })} />}
        </div>
      </li>
    )
  }

  return <ul className="team-tree">{rows(nodes, '', 0)}</ul>
}

// One computer in All files: its count, a zip of everything it saved, and its files once opened.
function Computer({ source, m, showHidden }: { source: TeamSource; m: TeamMember; showHidden: boolean }) {
  const [open, setOpen] = useState(false)
  const [data, setData] = useState<MemberOutputs | null>(null)
  const [failed, setFailed] = useState(false)
  const saving = !!m.saving
  const count = m.files?.count ?? 0

  useEffect(() => {
    if (!open || saving) return
    let live = true
    source.outputs(m.label).then(
      (d) => {
        if (!live) return
        setData(d)
        setFailed(false)
      },
      () => {
        if (live) setFailed(true)
      },
    )
    return () => {
      live = false
    }
  }, [open, saving, source, m.label, count, m.copy?.ts])

  const tree = useMemo(() => (data ? outputTree(data.files, showHidden) : []), [data, showHidden])

  return (
    <li className="team-computer">
      <div className="team-computer-head">
        <button type="button" className="team-node-toggle" aria-expanded={open} disabled={saving} onClick={() => setOpen(!open)}>
          <span className={`team-caret${open ? ' is-open' : ''}`} aria-hidden="true" />
          <strong>{m.label}</strong>
          <span className="team-node-meta">
            {saving ? (
              <>
                <Spinner /> {t('Saving…')}
              </>
            ) : (
              t('{n} files · {size}', { n: count, size: formatSize(m.files?.bytes ?? 0) })
            )}
          </span>
        </button>
        {!saving && count > 0 && (
          <DownloadButton source={source} req={{ kind: 'zip', scope: zipScope(m.label) }} label={t('Download all')} />
        )}
      </div>
      {open && !saving && (
        <div className="team-computer-files">
          {failed ? (
            <p className="team-file-note is-bad">{t('Could not load the files.')}</p>
          ) : !data ? (
            <p className="team-empty">{t('Loading…')}</p>
          ) : tree.length === 0 ? (
            <p className="team-empty">{t('Nothing saved.')}</p>
          ) : (
            <Tree
              nodes={tree}
              fileReq={(n) => ({ source, req: { kind: 'file', label: m.label, rel: n.path } })}
              folderReq={(n) => ({ source, req: { kind: 'zip', scope: zipScope(m.label, n.path) } })}
            />
          )}
        </div>
      )}
    </li>
  )
}

// The saved files of every computer, after the team stops; while it is live, each computer's Save files now copy.
function AllFiles({ source, members, title }: { source: TeamSource; members: TeamMember[]; title?: string }) {
  const [open, setOpen] = useState(false)
  const [showHidden, setShowHidden] = useState(false)
  const total = members.reduce((s, m) => ({ count: s.count + (m.files?.count ?? 0), bytes: s.bytes + (m.files?.bytes ?? 0) }), { count: 0, bytes: 0 })
  return (
    <section className="team-all">
      <button type="button" className="team-all-head" aria-expanded={open} onClick={() => setOpen(!open)}>
        <span className={`team-caret${open ? ' is-open' : ''}`} aria-hidden="true" />
        <strong>{title ?? t('All files')}</strong>
        <span className="team-node-meta">{t('{n} files · {size}', { n: total.count, size: formatSize(total.bytes) })}</span>
      </button>
      {open && (
        <>
          <label className="team-hidden-toggle">
            <input type="checkbox" checked={showHidden} onChange={(e) => setShowHidden(e.target.checked)} />
            {t('Show hidden files')}
          </label>
          <ul className="team-computers">
            {members.map((m) => (
              <Computer key={m.label} source={source} m={m} showHidden={showHidden} />
            ))}
          </ul>
        </>
      )}
    </section>
  )
}

export default memo(AllFiles)
