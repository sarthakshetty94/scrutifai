// A tree team's left rail (docs/superpowers/specs/2026-12-19-team-gpu-and-layouts-design.md L14, L15): the Lead's
// group first ("Lead overlooking", with its own workers), then one group per sub-Lead that folds away. Each group shows
// the sub-Lead's screen with a row of its workers' small screens under it, and (the experimental third level) one row
// per group Lead: its small screen, then its workers'. A screen streams only while it is on screen.
import { useEffect, useRef, useState, type ComponentType, type ReactNode } from 'react'
import { t } from '../../i18n'
import { firstLine, type TeamMember } from '../../team'
import { groupSize, groups, type Group } from '../../teamTree'
import ScreenCard from './ScreenCard'
import type { ScreenProps } from './source'
import '../../teamTree.css'

// Whether the element is on screen. No IntersectionObserver (an old browser): always.
export function useInView<T extends Element>(): [React.RefObject<T | null>, boolean] {
  const ref = useRef<T>(null)
  const [seen, setSeen] = useState(typeof IntersectionObserver === 'undefined')
  useEffect(() => {
    if (!ref.current || typeof IntersectionObserver === 'undefined') return
    const io = new IntersectionObserver((entries) => setSeen(entries.some((e) => e.isIntersecting)), { rootMargin: '120px' })
    io.observe(ref.current)
    return () => io.disconnect()
  }, [])
  return [ref, seen]
}

export interface TileProps {
  big: string
  model: (m: TeamMember) => string | null
  onShow: (label: string) => void
  Screen?: ComponentType<ScreenProps>
  onJob?: (label: string, job: string | null) => Promise<void> // the owner sets or changes a member's job title
}

export function Tile({ m, small, big, model, onShow, Screen, onJob }: TileProps & { m: TeamMember; small?: boolean }) {
  const [ref, seen] = useInView<HTMLDivElement>()
  const extra = `${m.label === big ? 'is-focus' : ''}${small ? ' team-tiny' : ''}${m.role === 'sublead' ? ' team-lead' : ''}`.trim()
  return (
    <div ref={ref} className="team-tree-tile">
      <ScreenCard m={m} big={false} model={model(m)} onShow={() => onShow(m.label)} Screen={Screen} stream={seen} extra={extra} onJob={onJob && ((job) => onJob(m.label, job))} />
    </div>
  )
}

export function computers(n: number): string {
  return n === 1 ? t('1 computer') : t('{n} computers', { n })
}

// What the group is for: the first line of its sub-Lead's task.
export function groupTask(g: Group): string {
  return g.key === 'Lead' || !g.lead?.task ? '' : firstLine(g.lead.task).first
}

function RailGroup({ g, children }: { g: Group; children: ReactNode }) {
  const [open, setOpen] = useState(true)
  const size = groupSize(g)
  return (
    <section className="team-tree-group" data-group={g.key} aria-label={g.key === 'Lead' ? t('Lead overlooking') : t('Group {name}', { name: g.key })}>
      <button
        type="button"
        className="team-tree-head"
        aria-expanded={open}
        title={open ? t('Hide {name}', { name: g.key }) : t('Show {name}', { name: g.key })}
        onClick={() => setOpen(!open)}
      >
        <span className={`team-caret${open ? ' is-open' : ''}`} aria-hidden="true" />
        {g.key === 'Lead' ? <strong>{t('Lead overlooking')}</strong> : <strong>{g.key}</strong>}
        <span className="team-tree-what">{groupTask(g)}</span>
        <span className="team-tree-size">{computers(size)}</span>
      </button>
      {open && children}
    </section>
  )
}

export default function TeamRail({ members, ...tile }: TileProps & { members: TeamMember[] }) {
  return (
    <aside className="team-rail team-tree-rail" aria-label={t('Team view')}>
      {groups(members).map((g) => (
        <RailGroup key={g.key} g={g}>
          {g.lead && <Tile m={g.lead} {...tile} />}
          {g.workers.length > 0 && (
            <div className="team-tree-row">
              {g.workers.map((w) => (
                <Tile key={w.run_id} m={w} small {...tile} />
              ))}
            </div>
          )}
          {(g.groups ?? []).map((s) => (
            <div key={s.key} className="team-tree-nest" role="group" aria-label={t('Group {name}', { name: s.key })}>
              <div className="team-tree-head is-static" title={groupTask(s)}>
                <strong>{s.key}</strong>
                <span className="team-tree-size">{computers(groupSize(s))}</span>
              </div>
              <div className="team-tree-row is-four">
                {s.lead && <Tile m={s.lead} small {...tile} />}
                {s.workers.map((w) => (
                  <Tile key={w.run_id} m={w} small {...tile} />
                ))}
              </div>
            </div>
          ))}
        </RailGroup>
      ))}
    </aside>
  )
}
