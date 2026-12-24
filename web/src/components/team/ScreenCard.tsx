// One team computer: a header (name, model, what the agent is doing) over its live screen. The big one sits in the
// middle and takes the owner's mouse and keys; the small ones sit in the left column and a click makes one big.
// A stopped computer that is big shows `recording` where its screen was (Recordings.tsx).
import type { ComponentType, ReactNode } from 'react'
import LiveView from '../LiveView'
import { t } from '../../i18n'
import { agentProblem, firstLine, memberState, screenClass, type TeamMember } from '../../team'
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

export function MemberHead({ m, model, big }: { m: TeamMember; model: string | null; big: boolean }) {
  const state = memberState(m)
  const problem = agentProblem(m)
  const task = m.task ? firstLine(m.task).first : ''
  return (
    <div className="team-card-head">
      <span className={`team-state-dot is-${state.toLowerCase()}`} aria-hidden="true" />
      <strong className="team-card-name">{m.label}</strong>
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
}) {
  const live = LIVE.includes(m.status)
  const props = { runId: m.run_id, active: live && stream, interactive: big && m.status === 'running' }
  return (
    <div className={`${screenClass(big, m.role)}${extra ? ` ${extra}` : ''}`} data-member={m.label}>
      <MemberHead m={m} model={model} big={big} />
      <div className="team-card-screen">
        {recording ?? (Screen ? <Screen {...props} /> : <LiveView {...props} />)}
        {overlay}
      </div>
      {!big && (
        <button
          type="button"
          className="team-swap"
          title={t('Show {name} big', { name: m.label })}
          aria-label={t('Show {name} big', { name: m.label })}
          onClick={onShow}
        />
      )}
    </div>
  )
}
