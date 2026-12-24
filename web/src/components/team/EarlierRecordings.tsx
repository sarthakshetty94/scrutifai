// The stopped team page's earlier screen recordings (team saving, the open edition: api/routes/team_continue.py).
// A computer that is started again keeps its run, and its next stop saves a new recording in place of the last one.
// So each recording is kept aside before its computer starts again, and listed here under Screen recordings
// (components/team/Recordings.tsx, which shows each computer's last one). The player reads a signed link in ranges,
// like the last recording's. Nothing is shown for a team that was never started again, and in the hosted app.
import { useEffect, useState } from 'react'
import { api } from '../../api'
import { OPEN_EDITION } from '../../addon/open.ts'
import { t } from '../../i18n'
import { formatSize } from '../../team'
import { EARLIER, EARLIER_NAME, EARLIER_SUB, earlierRecordings, type Earlier } from '../../teamContinue.ts'
import { downloadLink } from '../../teamRecording'
import { DownloadButton } from './AllFiles'

const keyOf = (r: Earlier) => `${r.label} ${r.n}`

export default function EarlierRecordings({ id }: { id: string }) {
  const [list, setList] = useState<Earlier[]>([])
  const [open, setOpen] = useState<string | null>(null)
  const [unplayable, setUnplayable] = useState<string | null>(null)

  useEffect(() => {
    if (!OPEN_EDITION) return
    let live = true
    void earlierRecordings(api, id).then((rows) => live && setList(rows))
    return () => {
      live = false
    }
  }, [id])

  if (!OPEN_EDITION || list.length === 0) return null

  // A link lasts a limited time: the list is read again when a recording is opened, so its link is new.
  async function show(key: string) {
    const rows = await earlierRecordings(api, id)
    if (rows.length > 0) setList(rows)
    setUnplayable(null)
    setOpen(key)
  }

  return (
    <section className="team-recs" aria-label={t(EARLIER)}>
      <div className="team-results-head">
        <h2>{t(EARLIER)}</h2>
      </div>
      <p className="team-results-sub">{t(EARLIER_SUB)}</p>
      <ul className="team-rec-list">
        {list.map((r) => {
          const key = keyOf(r)
          const shown = open === key
          const name = t(EARLIER_NAME, { name: r.label, n: r.n })
          return (
            <li key={key} className="team-rec-row" data-member={r.label} data-earlier={r.n}>
              <div className="team-rec-line">
                <strong>{name}</strong>
                {typeof r.size === 'number' && <span className="team-node-meta">{formatSize(r.size)}</span>}
                <button type="button" className="team-ghost" aria-expanded={shown} onClick={() => (shown ? setOpen(null) : void show(key))}>
                  {shown ? t('Hide recording') : t('Watch recording')}
                </button>
              </div>
              {shown && (
                <figure className="team-rec">
                  <figcaption className="team-rec-head">
                    <strong>{t('Screen recording of {name}', { name })}</strong>
                    <span className="team-bar-fill" />
                    <DownloadButton url={downloadLink(r.url)} label={t('Download the recording')} text={t('Download the recording')} />
                  </figcaption>
                  {unplayable === key && (
                    <p className="team-rec-note team-file-note is-bad">{t('This recording cannot be played here. Download it to watch it.')}</p>
                  )}
                  <video key={r.url} controls preload="metadata" playsInline src={r.url} aria-label={name} onError={() => setUnplayable(key)} />
                </figure>
              )}
            </li>
          )
        })}
      </ul>
    </section>
  )
}
