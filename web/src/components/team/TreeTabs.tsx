// A tree team's chat tabs (docs/superpowers/specs/2026-12-19-team-gpu-and-layouts-design.md L9, L14): #team and each
// sub-Lead's channel, then the focused member's own chat, with a menu for any other member's chat. A group Lead's
// channel (the experimental third level) is a tab while it is open, and is in the menu the rest of the time.
import { t } from '../../i18n'
import { isChannel, chatTabs, channels, shownChannels } from '../../teamTree'
import { memberName, nameOf, type TeamMember } from '../../team'
import '../../teamTree.css'

export default function TreeTabs({
  members,
  tab,
  focus,
  counts,
  onTab,
}: {
  members: TeamMember[]
  tab: string
  focus: string
  counts: Record<string, number>
  onTab: (tab: string) => void
}) {
  const all = channels(members)
  const chans = shownChannels(members, tab)
  const folded = all.filter((c) => !chans.includes(c))
  const own = chatTabs(members, focus, isChannel(tab) ? focus : tab).filter((x) => !all.includes(x)).slice(-1)
  const badge = (name: string) => tab !== name && counts[name] > 0 && <em aria-label={t('{n} new', { n: counts[name] })}>{counts[name]}</em>
  return (
    <div className="team-tabs" role="tablist" aria-label={t('Chat')}>
      {chans.map((name) => (
        <button key={name} type="button" role="tab" aria-selected={tab === name} className={tab === name ? 'is-on' : ''} onClick={() => onTab(name)}>
          {name}
          {badge(name)}
        </button>
      ))}
      <span className="team-tabs-sep" aria-hidden="true" />
      {own.map((name) => (
        <button key={name} type="button" role="tab" aria-selected={tab === name} className={tab === name ? 'is-on' : ''} onClick={() => onTab(name)}>
          <span className="team-tab-name">{nameOf(members, name)}</span>
          {badge(name)}
        </button>
      ))}
      <span className="team-tab-more" title={t('More chats')}>
        <span className="team-caret is-open" aria-hidden="true" />
        <select aria-label={t('More chats')} value="" onChange={(e) => e.target.value && onTab(e.target.value)}>
          <option value="" disabled>
            {t('More chats')}
          </option>
          {folded.map((c) => (
            <option key={c} value={c}>
              {counts[c] > 0 ? `${c} (${counts[c]})` : c}
            </option>
          ))}
          {members.map((m) => (
            <option key={m.label} value={m.label}>
              {counts[m.label] > 0 ? `${memberName(m.label, m.job)} (${counts[m.label]})` : memberName(m.label, m.job)}
            </option>
          ))}
        </select>
      </span>
    </div>
  )
}
