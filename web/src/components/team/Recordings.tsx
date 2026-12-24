// The screen recording of a team's stopped computers. Each computer uploads one video when it stops. The page asks for
// a signed link (`source.link`) and hands it to the browser's own player, which reads the video in ranges as it plays
// and seeks: the video is never read into the page. The same link, with download=1, saves it as a file.
// After the team stops, Recordings lists every computer with a Watch recording button. While the team is live, a
// computer that has stopped shows its recording where its live screen was (stoppedScreen).
import { memo, useEffect, useRef, useState, type ReactNode } from 'react'
import { t } from '../../i18n'
import { formatSize, type TeamMember } from '../../team'
import { downloadLink, recordingRequest, recordingState } from '../../teamRecording'
import { DownloadButton, Spinner } from './AllFiles'
import type { TeamSource } from './source'

// One computer's recording: its name, its size, a download, and the player. Give it the computer as its key, so
// another computer starts with no link.
export function RecordingPlayer({ source, m }: { source: TeamSource; m: TeamMember }) {
  const [url, setUrl] = useState<string | null>(null)
  const [problem, setProblem] = useState<'link' | 'play' | null>(null)
  const [tries, setTries] = useState(0)
  const box = useRef<HTMLElement>(null)
  const label = m.label

  useEffect(() => {
    let live = true
    source.link(recordingRequest(label)).then(
      (u) => {
        if (live) setUrl(u)
      },
      () => {
        if (live) setProblem('link')
      },
    )
    return () => {
      live = false
    }
  }, [source, label, tries]) // asked for once, and again on Try again

  // Opened low on a long page, the player comes into view with its controls.
  useEffect(() => {
    if (url) box.current?.scrollIntoView?.({ block: 'nearest' })
  }, [url])

  function retry() {
    setProblem(null)
    setTries((n) => n + 1)
  }

  const title = t('Screen recording of {name}', { name: m.label })
  return (
    <figure className="team-rec" data-member={m.label} ref={box}>
      <figcaption className="team-rec-head">
        <strong>{title}</strong>
        {m.recording && <span className="team-node-meta">{formatSize(m.recording.bytes)}</span>}
        <span className="team-bar-fill" />
        {url && <DownloadButton url={downloadLink(url)} label={t('Download the recording')} text={t('Download the recording')} />}
      </figcaption>
      {problem === 'link' ? (
        <p className="team-rec-note team-file-note is-bad">
          {t('Could not load the recording.')}{' '}
          <button type="button" className="team-link" onClick={retry}>
            {t('Try again')}
          </button>
        </p>
      ) : !url ? (
        <p className="team-rec-note team-empty">{t('Loading…')}</p>
      ) : (
        <>
          {problem === 'play' && (
            <p className="team-rec-note team-file-note is-bad">{t('This recording cannot be played here. Download it to watch it.')}</p>
          )}
          <video key={url} controls preload="metadata" playsInline src={url} aria-label={title} onError={() => setProblem('play')} />
        </>
      )}
    </figure>
  )
}

// What a stopped computer's card shows where its live screen was: its recording, or one line that it has none.
// Nothing for a computer that is on or still saving: the card shows its screen as before.
export function stoppedScreen(source: TeamSource, m: TeamMember): ReactNode {
  const state = recordingState(m)
  if (state === 'ready') return <RecordingPlayer key={m.run_id} source={source} m={m} />
  if (state === 'none') return <p className="team-rec-none">{t('No screen recording was saved for this computer.')}</p>
  return undefined
}

// After the team stops: one row per computer. A recording opens in place, one at a time.
function Recordings({ source, members }: { source: TeamSource; members: TeamMember[] }) {
  const [open, setOpen] = useState<string | null>(null)
  return (
    <section className="team-recs" aria-label={t('Screen recordings')}>
      <div className="team-results-head">
        <h2>{t('Screen recordings')}</h2>
      </div>
      <p className="team-results-sub">{t('Watch what each computer did on its screen.')}</p>
      <ul className="team-rec-list">
        {members.map((m) => {
          const state = recordingState(m)
          const shown = state === 'ready' && open === m.label
          return (
            <li key={m.label} className="team-rec-row" data-member={m.label}>
              <div className="team-rec-line">
                <strong>{m.label}</strong>
                {state === 'ready' ? (
                  <>
                    <span className="team-node-meta">{formatSize(m.recording?.bytes ?? 0)}</span>
                    <button type="button" className="team-ghost" aria-expanded={shown} onClick={() => setOpen(shown ? null : m.label)}>
                      {shown ? t('Hide recording') : t('Watch recording')}
                    </button>
                  </>
                ) : state === 'none' ? (
                  <span className="team-empty">{t('No screen recording was saved for this computer.')}</span>
                ) : (
                  <span className="team-node-meta">
                    <Spinner /> {t('Saving…')}
                  </span>
                )}
              </div>
              {shown && <RecordingPlayer key={m.run_id} source={source} m={m} />}
            </li>
          )
        })}
      </ul>
    </section>
  )
}

export default memo(Recordings)
