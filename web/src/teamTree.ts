// A team as a tree (docs/superpowers/specs/2026-12-19-team-gpu-and-layouts-design.md L1, L2, L9, L14-L16): the main
// Lead, its own workers W1..W3, sub-Leads L1..L3 and their workers L1·W1... Each sub-Lead's group has its own channel
// (#L1). A flat team (no sub-Leads) gets exactly what the page did before. No i18n or React import, so node --test can
// load this file.
import { thread } from './team.ts'
import type { TeamFeed, TeamMember, TeamPin, TeamProposal, TeamViewState, TimelineItem } from './team.ts'

export const TEAM = '#team'
const SUB = /^L(\d+)$/
const SUB_WORKER = /^L(\d+)·W\d+$/

// Every string the tree parts of the team page show (TeamRail, Overview, ProposalTitle), for the locale test.
export const TREE_STRINGS = [
  'Focus',
  'Overview',
  'Team view',
  'Lead overlooking',
  '1 computer',
  '{n} computers',
  'Show {name}',
  'Hide {name}',
  'Proposal from {name}',
  'sub-Lead',
  '1 sub-Lead',
  '{n} sub-Leads',
  '{a} and {b}',
  'Group {name}',
  'More chats',
  'Zoom',
  'Zoom out',
  'Zoom in',
  'Actual size',
  'Fit',
] as const

// The sub-Lead whose group a label is in: 'L1' for L1 and L1·W2, null for the main group.
export function groupOf(label: string): string | null {
  const m = label.match(SUB) ?? label.match(SUB_WORKER)
  return m ? `L${m[1]}` : null
}

export function isSubLead(label: string): boolean {
  return SUB.test(label)
}

export function isTree(members: TeamMember[]): boolean {
  return members.some((m) => groupOf(m.label) !== null)
}

// Where a member talks by default: its group's channel.
export function memberChannel(label: string): string {
  const g = groupOf(label)
  return g ? `#${g}` : TEAM
}

// The channels a member is in: a sub-Lead is in #team and its own.
export function channelsOf(label: string): string[] {
  const g = groupOf(label)
  if (!g) return [TEAM]
  return isSubLead(label) ? [TEAM, `#${g}`] : [`#${g}`]
}

export function isChannel(tab: string): boolean {
  return tab.startsWith('#')
}

// #team, then one channel per sub-Lead.
export function channels(members: TeamMember[]): string[] {
  return [TEAM, ...members.filter((m) => isSubLead(m.label)).map((m) => `#${m.label}`)]
}

export function inChannel(m: TeamMember, channel: string): boolean {
  return channelsOf(m.label).includes(channel)
}

export interface Group {
  key: string // 'Lead' or the sub-Lead's label
  lead: TeamMember | undefined // the main Lead or the sub-Lead
  workers: TeamMember[]
}

// The rail's groups (L14): the main Lead with its own workers first, then one group per sub-Lead.
export function groups(members: TeamMember[]): Group[] {
  const out: Group[] = [{ key: 'Lead', lead: members.find((m) => m.label === 'Lead'), workers: members.filter((m) => /^W\d+$/.test(m.label)) }]
  for (const s of members.filter((m) => isSubLead(m.label))) {
    out.push({ key: s.label, lead: s, workers: members.filter((m) => SUB_WORKER.test(m.label) && groupOf(m.label) === s.label) })
  }
  return out
}

// The tabs shown (the mockup): every channel, then the focused member's own chat, and the open tab if it is another.
export function chatTabs(members: TeamMember[], focus: string, tab: string): string[] {
  const out = channels(members)
  for (const x of [focus, tab]) if (x && !out.includes(x) && members.some((m) => m.label === x)) out.push(x)
  return out
}

// Making a computer big opens a chat: its own (a flat team, v2 D18, unchanged) or its channel (a tree).
export function focusView(members: TeamMember[], label: string): TeamViewState {
  return { big: label, tab: isTree(members) ? memberChannel(label) : label, open: true, panel: 'chat' }
}

function proposerOf(p: TeamProposal): string {
  return p.proposer ?? 'Lead'
}

// The proposals a tab shows: a Lead's latest proposal in its own channel and its own tab.
export function proposalsFor(feed: TeamFeed, tab: string): TeamProposal[] {
  const all = feed.proposals ?? (feed.proposal ? [feed.proposal] : [])
  return all.filter((p) => {
    const who = proposerOf(p)
    return tab === who || tab === (who === 'Lead' ? TEAM : `#${who}`)
  })
}

// A tab's messages with each of its proposal cards at the time it was made (v2 timeline, one card per Lead).
export function treeTimeline(feed: TeamFeed, tab: string): TimelineItem[] {
  const items: TimelineItem[] = thread(feed.messages, tab).map((msg) => ({ kind: 'msg', msg }))
  for (const proposal of proposalsFor(feed, tab)) {
    const at = proposal.created_at ? Date.parse(proposal.created_at) : NaN
    const i = items.findIndex((it) => it.kind === 'msg' && it.msg.ts !== null && Date.parse(it.msg.ts) > at)
    items.splice(i === -1 ? items.length : i, 0, { kind: 'proposal', proposal })
  }
  return items
}

export function pinsFor(pins: TeamPin[], tab: string): TeamPin[] {
  if (!isChannel(tab)) return []
  return pins.filter((p) => (p.channel ?? TEAM) === tab)
}

export function channelMembers(members: TeamMember[], channel: string): TeamMember[] {
  return members.filter((m) => inChannel(m, channel))
}

// "2 sub-Leads and 1 worker" as parts the page translates; null for a plain count of workers.
export function proposalCounts(p: TeamProposal): { subs: number; workers: number } {
  const subs = p.workers.filter((w) => w.role === 'lead').length
  return { subs, workers: p.workers.length - subs }
}
