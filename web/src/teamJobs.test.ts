import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import {
  JOB_MAX, TEAM_STRINGS, arrow, cleanJob, memberName, nameOf, proposalRows, tabs, type TeamMember, type TeamMessage, type TeamProposal,
} from './team.ts'
import { chatTabs } from './teamTree.ts'

// A member's job title ("QA tester"): shown after its label wherever the label is its name, as "W1 · QA tester". The
// label stays the address: tabs, messages and channels still go by it. A member with no job looks as it always did.
const member = (label: string, job?: string | null): TeamMember => ({
  label, role: label === 'Lead' ? 'lead' : 'worker', run_id: `r-${label}`, status: 'running', activity: 'quiet', job,
})
const msg = (from: string, to: string): TeamMessage => ({ id: 'a', ts: '2026-12-27T12:00:00Z', from, to, text: 'x', files: [] })
const team = [member('Lead', 'Project lead'), member('W1', 'QA tester'), member('W2'), member('W3', null)]
const read = (f: string) => readFileSync(new URL(f, import.meta.url), 'utf8')

test('a name is the label, then the job when there is one', () => {
  assert.equal(memberName('W1', 'QA tester'), 'W1 · QA tester')
  assert.equal(memberName('L1·W2', 'Software engineer'), 'L1·W2 · Software engineer')
  for (const none of [undefined, null, '', '   ']) assert.equal(memberName('W1', none), 'W1')
})

test('a label is named by its member; a channel, the owner and an unknown label stay as they are', () => {
  assert.equal(nameOf(team, 'W1'), 'W1 · QA tester')
  assert.equal(nameOf(team, 'Lead'), 'Lead · Project lead')
  assert.equal(nameOf(team, 'W2'), 'W2')
  assert.equal(nameOf(team, 'W3'), 'W3')
  for (const other of ['#team', '#L1', 'owner', 'system', 'W9']) assert.equal(nameOf(team, other), other)
  assert.equal(nameOf(undefined, 'W1'), 'W1')
})

test('the tabs still go by label: only what a tab shows has the job', () => {
  assert.deepEqual(tabs(team), ['#team', 'Lead', 'W1', 'W2', 'W3'])
  assert.deepEqual(chatTabs(team, 'W1', '#team'), ['#team', 'W1'])
  assert.deepEqual(tabs(team).map((x) => nameOf(team, x)), ['#team', 'Lead · Project lead', 'W1 · QA tester', 'W2', 'W3'])
})

test('a message shows its sender with the job, and the receiver by label', () => {
  assert.equal(arrow(msg('W1', 'Lead'), 'You', team), 'W1 · QA tester → Lead')
  assert.equal(arrow(msg('W2', '#team'), 'You', team), 'W2 → #team')
  assert.equal(arrow(msg('owner', 'W1'), 'You', team), 'You → W1')
  assert.equal(arrow(msg('W1', 'owner'), 'You', team), 'W1 · QA tester → You')
  assert.equal(arrow(msg('W1', 'Lead'), 'You'), 'W1 → Lead') // no members given: as before
})

const proposal = (status = 'pending'): TeamProposal => ({
  id: 'p1', status, created_at: '2026-12-27T12:00:00Z',
  workers: [
    { label: 'W1', task: 'Test the sign-in', model: null, job: 'QA tester' },
    { label: 'W2', task: 'Write the code', model: null, job: null },
    { label: 'W3', task: 'Write the guide', model: null },
  ],
})

test('a proposal row carries the job the Lead gave, or none', () => {
  assert.deepEqual(proposalRows(proposal()).map((r) => r.job), ['QA tester', undefined, undefined])
  assert.equal('job' in proposalRows(proposal())[1], false) // no job: the row is as it always was
  assert.deepEqual(proposalRows(proposal()).map((r) => memberName(r.label, r.job)), ['W1 · QA tester', 'W2', 'W3'])
})

test('once a proposed worker has started, its row shows the job it has now', () => {
  const now = [member('Lead'), member('W1', 'Tester'), member('W2', 'Software engineer')]
  assert.deepEqual(proposalRows(proposal('accepted'), now).map((r) => r.job), ['Tester', 'Software engineer', undefined])
  const removed = [member('Lead'), member('W1', null)]
  assert.equal(proposalRows(proposal('accepted'), removed)[0].job, undefined) // the owner took the job away
  // a proposal that has not started keeps the Lead's words, whatever members there are
  assert.deepEqual(proposalRows(proposal(), now).map((r) => r.job), ['QA tester', undefined, undefined])
})

test('what the owner types is trimmed, and nothing typed means no job', () => {
  assert.equal(JOB_MAX, 40) // as the server's api.teams.JOB_MAX
  assert.equal(cleanJob('  QA tester '), 'QA tester')
  assert.equal(cleanJob(''), null)
  assert.equal(cleanJob('   '), null)
})

test('the screen card shows the job after the label and lets the owner change it: Enter saves, Escape cancels', () => {
  const card = read('./components/team/ScreenCard.tsx')
  assert.match(card, /<strong className="team-card-name">\{m\.label\}<\/strong>/) // the label itself is as it was
  assert.match(card, /className="team-card-job"/)
  assert.match(card, /maxLength=\{JOB_MAX\}/)
  assert.match(card, /e\.key === 'Enter'/)
  assert.match(card, /e\.key === 'Escape'/)
  assert.match(card, /e\.stopPropagation\(\)/) // Escape here does not also hide the chat (TeamView's own Escape)
  assert.match(card, /cleanJob\(/)
  // no job and no way to set one (the dev fixture's read-only cards, an old feed): the header is as it always was
  assert.match(card, /\{m\.job && /)
  assert.match(card, /\{onJob && /)
  // a tiny tile has no room for the job: pointing at it names the member in full
  assert.match(card, /title=\{t\('Show \{name\} big', \{ name: memberName\(m\.label, m\.job\) \}\)\}/)
})

test('saving a job is one call to the owner route, by the member label', () => {
  const source = read('./components/team/source.ts')
  assert.match(source, /api\('PATCH', `\/teams\/\$\{id\}\/members\/\$\{encodeURIComponent\(label\)\}`, \{ job \}\)/)
  const view = read('./pages/TeamView.tsx')
  assert.match(view, /source!\.setJob\(label, job\)/)
  assert.equal(view.split('onJob=').length - 1, 2) // the small cards of a flat team and the big one
  assert.match(view, /onJob: setJob/) // a tree team's rail and overview tiles
  assert.match(read('./components/team/TeamRail.tsx'), /onJob=\{onJob && \(\(job\) => onJob\(m\.label, job\)\)\}/)
})

test('tabs, senders, busy rows and proposal rows show the name with the job', () => {
  const chat = read('./components/team/ChatPanel.tsx')
  assert.match(chat, /<span className="team-tab-name">\{nameOf\(members, name\)\}<\/span>/)
  assert.match(chat, /arrow\(it\.msg, t\('You'\), members\)/)
  assert.match(chat, /<small>\{memberName\(m\.label, m\.job\)\}<\/small>/)
  assert.match(chat, /<ProposalCard [^>]*members=\{members\}/)
  const tree = read('./components/team/TreeTabs.tsx')
  assert.match(tree, /<span className="team-tab-name">\{nameOf\(members, name\)\}<\/span>/)
  assert.match(tree, /memberName\(m\.label, m\.job\)/)
  const card = read('./components/team/ProposalCard.tsx')
  assert.match(card, /proposalRows\(p, members\)/)
  assert.match(card, /<span className="team-chip is-label" title=\{r\.job\}>\{memberName\(r\.label, r\.job\)\}<\/span>/)
})

const NEW_STRINGS = ['Change the job of {name}', 'A job, such as QA tester', 'Could not save the job. Try again.']

test('the new words are listed, so every language has them', () => {
  for (const k of NEW_STRINGS) assert.ok((TEAM_STRINGS as readonly string[]).includes(k), k)
  for (const lang of ['ar-PS', 'ar-SD', 'so', 'tr', 'ur']) {
    const dict = JSON.parse(read(`./locales/${lang}.json`)) as Record<string, string>
    for (const k of NEW_STRINGS) {
      assert.ok(dict[k]?.trim() && dict[k] !== k, `${lang}: ${k}`)
      if (k.includes('{name}')) assert.ok(dict[k].includes('{name}'), `${lang}: ${k} keeps {name}`)
    }
  }
})

test('the job is styled with the page\'s own tokens, a long one is cut with dots, and a tiny tile has no edit control', () => {
  const css = read('./team.css').replace(/\r\n/g, '\n')
  assert.match(css, /\n\.team-card-job \{[^}]*text-overflow: ellipsis;[^}]*color: var\(--tp-muted\);/)
  assert.match(css, /\n\.team-job-edit \{[^}]*z-index: 3;/) // above the small card's whole-card button (.team-swap, z-index 2)
  // as specific as the app's own rule for every text box (index.css), so the box here is small
  assert.match(css, /\n\.team-page \.team-screen \.team-card-head input\.team-job-input \{[^}]*z-index: 3;/)
  // a long job is cut in a tab and in a proposal row too, so neither grows wider than the chat
  assert.match(css, /\n\.team-tab-name \{[^}]*text-overflow: ellipsis;/)
  assert.match(css, /\n\.team-proposal-row \.team-chip\.is-label \{[^}]*text-overflow: ellipsis;/)
  // a small card shows the job in place of the model, which the big card still shows
  assert.match(css, /\n\.team-small \.team-card-job ~ \.team-chip:not\(\.is-gpu\), \.team-small \.team-job-input ~ \.team-chip:not\(\.is-gpu\) \{ display: none; \}/)
  const tree = read('./teamTree.css').replace(/\r\n/g, '\n')
  assert.match(tree, /\.team-tiny \.team-job-edit[^{]*\{ display: none; \}/)
  const o1 = read('./o1.css').replace(/\r\n/g, '\n')
  assert.match(o1, /\n\.team-page \.team-screen \.team-card-head input\.team-job-input \{[^}]*var\(--o1-line-strong\)/)
  assert.match(o1, /\n\.team-card-job \{[^}]*var\(--o1-ink-2\)/)
})
