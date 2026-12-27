// One team computer: a header (name, model, what the agent is doing) over its live screen. The big one sits in the
// middle and takes the owner's mouse and keys; the small ones sit in the left column and a click makes one big.
// A stopped computer that is big shows `recording` where its screen was (Recordings.tsx).
// A member's job title ("QA tester") follows its label. With `onJob` the owner can set or change it here: the pencil
// opens a one-line box, Enter saves and Escape cancels.
import { useState, type ComponentType, type ReactNode } from 'react'
import LiveView from '../LiveView'
import { t } from '../../i18n'
import { JOB_MAX, agentProblem, cleanJob, firstLine, memberName, memberState, screenClass, type TeamMember } from '../../team'
import { GpuBadge } from './GpuSwitch'
import type { ScreenProps } from './source'

const LIVE = ['running', 'user_control']

export function Dots({ label }: { label: string }) {
  return (
    <span className="team-dots" role="status" aria-label={t('{name} is working', { name: label })}>
      <s />
      <s />
      <s />
    </span>
  )
}

type SaveJob = (job: string | null) => Promise<void>

// The job after the label, and the owner's way to change it.
function MemberJob({ m, onJob }: { m: TeamMember; onJob?: SaveJob }) {
  const [text, setText] = useState<string | null>(null) // null: not being changed
  const [saving, setSaving] = useState(false)
  const [failed, setFailed] = useState(false)
  const what = t('Change the job of {name}', { name: m.label })

  async function save() {
    const job = cleanJob(text ?? '')
    if (!onJob || job === (m.job || null)) return setText(null) // nothing changed
    setSaving(true)
    setFailed(false)
    try {
      await onJob(job)
      setText(null)
    } catch {
      setFailed(true) // the box stays open with what was typed
    } finally {
      setSaving(false)
    }
  }

  if (text !== null) {
    return (
      <>
        <input
          className={`team-job-input${failed ? ' is-bad' : ''}`}
          autoFocus
          value={text}
          maxLength={JOB_MAX}
          disabled={saving}
          aria-label={what}
          aria-invalid={failed}
          title={failed ? t('Could not save the job. Try again.') : undefined}
          placeholder={t('A job, such as QA tester')}
          onChange={(e) => setText(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter') {
              e.preventDefault()
              void save()
            } else if (e.key === 'Escape') {
              e.stopPropagation() // only this box closes: the page's own Escape (hide the chat) does not run
              setFailed(false)
              setText(null)
            }
          }}
          onBlur={() => {
            if (!saving && !failed) setText(null)
          }}
        />
        {failed && (
          <span className="team-job-fail" role="alert">
            {t('Could not save the job. Try again.')}
          </span>
        )}
      </>
    )
  }
  return (
    <>
      {m.job && (
        <span className="team-card-job" title={m.job}>
          · {m.job}
        </span>
      )}
      {onJob && (
        <button type="button" className="team-job-edit" title={what} aria-label={what} onClick={() => setText(m.job ?? '')}>
          <svg viewBox="0 0 24 24" aria-hidden="true">
            <path d="M4 20h4L19 9l-4-4L4 16z M13.5 6.5l4 4" />
          </svg>
        </button>
      )}
    </>
  )
}

export function MemberHead({ m, model, big, onJob }: { m: TeamMember; model: string | null; big: boolean; onJob?: SaveJob }) {
  const state = memberState(m)
  const problem = agentProblem(m)
  const task = m.task ? firstLine(m.task).first : ''
  return (
    <div className="team-card-head">
      <span className={`team-state-dot is-${state.toLowerCase()}`} aria-hidden="true" />
      <strong className="team-card-name">{m.label}</strong>
      <MemberJob m={m} onJob={onJob} />
      {model && <span className="team-chip">{model}</span>}
      {m.gpu && <GpuBadge />}
      {problem !== null && (
        <span
          className="team-fail"
          role="img"
          tabIndex={0}
          aria-label={problem ? t('Agent could not start: {reason}', { reason: problem }) : t('Agent could not start')}
          title={problem ? t('Agent could not start: {reason}', { reason: problem }) : t('Agent could not start')}
        />
      )}
      {big && task && (
        <span className="team-card-task" title={m.task ?? ''}>
          {task}
        </span>
      )}
      <span className="team-card-state">
        {state === 'Working' || state === 'Thinking' ? <Dots label={m.label} /> : null}
        {state === 'Reconnecting' ? t('Reconnecting…') : t(state)}
      </span>
    </div>
  )
}

export default function ScreenCard({
  m,
  big,
  model,
  onShow,
  Screen,
  stream = true,
  extra = '',
  overlay,
  recording,
  onJob,
}: {
  m: TeamMember
  big: boolean
  model: string | null
  onShow: () => void
  Screen?: ComponentType<ScreenProps>
  stream?: boolean // false: off screen, so no live view (a tree team's rail and overview, L15)
  extra?: string // more class names (teamTree.css)
  overlay?: ReactNode // over the screen, taking no clicks of its own (voice mode's bar, VoiceMode.tsx)
  recording?: ReactNode // a stopped computer's recording or its "no recording" line, in place of the screen
  onJob?: SaveJob // the owner sets or changes this member's job title (null: none)
}) {
  const live = LIVE.includes(m.status)
  const props = { runId: m.run_id, active: live && stream, interactive: big && m.status === 'running' }
  return (
    <div className={`${screenClass(big, m.role)}${extra ? ` ${extra}` : ''}`} data-member={m.label}>
      <MemberHead m={m} model={model} big={big} onJob={onJob} />
      <div className="team-card-screen">
        {recording ?? (Screen ? <Screen {...props} /> : <LiveView {...props} />)}
        {overlay}
      </div>
      {!big && (
        <button
          type="button"
          className="team-swap"
          title={t('Show {name} big', { name: memberName(m.label, m.job) })}
          aria-label={t('Show {name} big', { name: memberName(m.label, m.job) })}
          onClick={onShow}
        />
      )}
    </div>
  )
}
