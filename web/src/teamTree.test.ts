import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { TEAM_STRINGS, canMessage, tabs, thread, type TeamFeed, type TeamMember, type TeamMessage, type TeamProposal } from './team.ts'
import {
  TREE_STRINGS,
  channels,
  channelsOf,
  chatTabs,
  focusView,
  groupOf,
  groups,
  isTree,
  memberChannel,
  pinsFor,
  proposalCounts,
  proposalsFor,
  treeTimeline,
} from './teamTree.ts'

function member(label: string, status = 'running'): TeamMember {
  const role = label === 'Lead' ? 'lead' : /^L\d+$/.test(label) ? 'sublead' : 'worker'
  return { label, role, run_id: `r-${label}`, status, activity: 'quiet', outputs: [] }
}

// The 13-computer tree: Lead, 3 sub-Leads with 3 workers each.
const TREE = ['Lead', 'L1', 'L1·W1', 'L1·W2', 'L1·W3', 'L2', 'L2·W1', 'L2·W2', 'L2·W3', 'L3', 'L3·W1', 'L3·W2', 'L3·W3'].map((l) => member(l))
const FLAT = ['Lead', 'W1', 'W2'].map((l) => member(l))

function msg(id: string, from: string, to: string, ts: string): TeamMessage {
  return { id, ts, from, to, text: id, files: [] }
}

test('a label is in the main group or a sub-Lead group', () => {
  assert.equal(groupOf('Lead'), null)
  assert.equal(groupOf('W2'), null)
  assert.equal(groupOf('L1'), 'L1')
  assert.equal(groupOf('L3·W2'), 'L3')
  assert.deepEqual(channelsOf('L2'), ['#team', '#L2'])
  assert.deepEqual(channelsOf('L2·W1'), ['#L2'])
  assert.deepEqual(channelsOf('W1'), ['#team'])
  assert.equal(memberChannel('L1·W3'), '#L1')
  assert.equal(memberChannel('Lead'), '#team')
})

test('only a team with sub-Leads is a tree', () => {
  assert.equal(isTree(TREE), true)
  assert.equal(isTree(FLAT), false)
})

test('the rail groups: the Lead with its own workers, then one group per sub-Lead', () => {
  const g = groups([...TREE, member('W1')])
  assert.deepEqual(g.map((x) => [x.key, x.lead?.label, x.workers.map((w) => w.label)]), [
    ['Lead', 'Lead', ['W1']],
    ['L1', 'L1', ['L1·W1', 'L1·W2', 'L1·W3']],
    ['L2', 'L2', ['L2·W1', 'L2·W2', 'L2·W3']],
    ['L3', 'L3', ['L3·W1', 'L3·W2', 'L3·W3']],
  ])
})

test('chat tabs: #team and each sub-Lead channel, then the focused member', () => {
  assert.deepEqual(channels(TREE), ['#team', '#L1', '#L2', '#L3'])
  assert.deepEqual(chatTabs(TREE, 'Lead', '#team'), ['#team', '#L1', '#L2', '#L3', 'Lead'])
  assert.deepEqual(chatTabs(TREE, 'L1·W2', 'L2'), ['#team', '#L1', '#L2', '#L3', 'L1·W2', 'L2'])
  assert.deepEqual(chatTabs(TREE, 'gone', '#L1'), ['#team', '#L1', '#L2', '#L3'])
  assert.deepEqual(tabs(TREE).slice(0, 5), ['#team', '#L1', '#L2', '#L3', 'Lead']) // unread counts cover the channels
  assert.deepEqual(tabs(FLAT), ['#team', 'Lead', 'W1', 'W2']) // a flat team: unchanged
})

test('focusing a tile opens its channel in a tree, its own chat in a flat team', () => {
  assert.deepEqual(focusView(TREE, 'L2·W1'), { big: 'L2·W1', tab: '#L2', open: true, panel: 'chat' })
  assert.deepEqual(focusView(TREE, 'L3'), { big: 'L3', tab: '#L3', open: true, panel: 'chat' })
  assert.deepEqual(focusView(TREE, 'Lead'), { big: 'Lead', tab: '#team', open: true, panel: 'chat' })
  assert.deepEqual(focusView(FLAT, 'W1'), { big: 'W1', tab: 'W1', open: true, panel: 'chat' })
})

test('a channel tab shows its posts only, a member tab its private chat', () => {
  const list = [msg('a', 'Lead', '#team', '2026-12-19T10:00:00Z'), msg('b', 'L1', '#L1', '2026-12-19T10:01:00Z'), msg('c', 'owner', 'L1·W1', '2026-12-19T10:02:00Z')]
  assert.deepEqual(thread(list, '#L1').map((m) => m.id), ['b'])
  assert.deepEqual(thread(list, '#team').map((m) => m.id), ['a'])
  assert.deepEqual(thread(list, 'L1').map((m) => m.id), []) // L1's channel post is not its private chat
  assert.deepEqual(thread(list, 'L1·W1').map((m) => m.id), ['c'])
})

test('the owner can post in a channel while one of its members runs', () => {
  assert.equal(canMessage(TREE, '#L2'), true)
  const l2Stopped = TREE.map((m) => (groupOf(m.label) === 'L2' ? { ...m, status: 'stopped' } : m))
  assert.equal(canMessage(l2Stopped, '#L2'), false)
  assert.equal(canMessage(l2Stopped, '#L1'), true)
})

function proposal(id: string, proposer: string | undefined, at: string, workers: TeamProposal['workers'] = []): TeamProposal {
  return { id, status: 'pending', created_at: at, workers, ...(proposer ? { proposer } : {}) }
}

function feed(over: Partial<TeamFeed>): TeamFeed {
  return { id: 't', name: 'T', created_at: null, stopped_at: null, members: TREE, pins: [], messages: [], ...over }
}

test("each Lead's proposal shows in its own channel and its own tab", () => {
  const f = feed({ proposals: [proposal('p0', 'Lead', '2026-12-19T10:00:00Z'), proposal('p1', 'L1', '2026-12-19T10:05:00Z')] })
  assert.deepEqual(proposalsFor(f, '#team').map((p) => p.id), ['p0'])
  assert.deepEqual(proposalsFor(f, 'Lead').map((p) => p.id), ['p0'])
  assert.deepEqual(proposalsFor(f, '#L1').map((p) => p.id), ['p1'])
  assert.deepEqual(proposalsFor(f, 'L1').map((p) => p.id), ['p1'])
  assert.deepEqual(proposalsFor(f, '#L2'), [])
  // an older feed: only `proposal`, from the main Lead
  assert.deepEqual(proposalsFor(feed({ proposal: proposal('p9', undefined, '2026-12-19T10:00:00Z') }), '#team').map((p) => p.id), ['p9'])
})

test("a channel's timeline puts the proposal card where it was made", () => {
  const f = feed({
    messages: [msg('m1', 'L1', '#L1', '2026-12-19T10:04:00Z'), msg('m2', 'owner', '#L1', '2026-12-19T10:06:00Z')],
    proposals: [proposal('p1', 'L1', '2026-12-19T10:05:00Z')],
  })
  assert.deepEqual(treeTimeline(f, '#L1').map((it) => (it.kind === 'msg' ? it.msg.id : it.proposal.id)), ['m1', 'p1', 'm2'])
})

test('pins show in their own channel', () => {
  const pins = [
    { id: 1, text: 'a', ts: null, channel: '#team' },
    { id: 2, text: 'b', ts: null, channel: '#L1' },
    { id: 3, text: 'c', ts: null },
  ]
  assert.deepEqual(pinsFor(pins, '#team').map((p) => p.id), [1, 3])
  assert.deepEqual(pinsFor(pins, '#L1').map((p) => p.id), [2])
  assert.deepEqual(pinsFor(pins, 'L1'), [])
})

test('a proposal counts its sub-Leads and workers apart', () => {
  const w = (label: string, role?: string) => ({ label, task: 't', model: 'm', ...(role ? { role } : {}) })
  assert.deepEqual(proposalCounts(proposal('p', 'Lead', '', [w('L1', 'lead'), w('L2', 'lead'), w('W1', 'worker')])), { subs: 2, workers: 1 })
  assert.deepEqual(proposalCounts(proposal('p', 'L1', '', [w('L1·W1')])), { subs: 0, workers: 1 })
})

for (const lang of ['ar-PS', 'ar-SD', 'so', 'tr', 'ur']) {
  test(`${lang} translates the team tree strings`, () => {
    const dict = JSON.parse(readFileSync(new URL(`./locales/${lang}.json`, import.meta.url), 'utf-8')) as Record<string, string>
    for (const k of TREE_STRINGS) assert.ok(dict[k]?.trim(), k)
  })
}

test('the tree components pass only listed strings to t(), and show no price', () => {
  const listed: readonly string[] = [...TREE_STRINGS, ...TEAM_STRINGS]
  for (const file of ['TeamRail.tsx', 'Overview.tsx', 'ProposalTitle.tsx', 'TreeTabs.tsx']) {
    const src = readFileSync(new URL(`./components/team/${file}`, import.meta.url), 'utf8')
    for (const [, k] of src.matchAll(/\bt\('((?:[^'\\]|\\.)*)'/g)) assert.ok(listed.includes(k), `${file}: ${k}`)
    assert.doesNotMatch(src, /\b(cost|credits?|balance|price|pricing|wallet)\b|£|\$\d/i, file)
  }
})
