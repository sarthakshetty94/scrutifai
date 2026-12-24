// A proposal card's title (docs/superpowers/specs/2026-12-19-team-gpu-and-layouts-design.md L5): who proposes it
// (the Lead or a sub-Lead) and what: "2 sub-Leads and 1 worker". A proposed sub-Lead's row gets a sub-Lead chip.
import { t } from '../../i18n'
import type { TeamProposal } from '../../team'
import { proposalCounts } from '../../teamTree'

function workers(n: number): string {
  return n === 1 ? t('1 worker') : t('{n} workers', { n })
}

function subLeads(n: number): string {
  return n === 1 ? t('1 sub-Lead') : t('{n} sub-Leads', { n })
}

export function proposalFrom(p: TeamProposal): string {
  const who = p.proposer ?? 'Lead'
  return who === 'Lead' ? t('Proposal from the Lead') : t('Proposal from {name}', { name: who })
}

export function SubLeadChip({ p, label }: { p: TeamProposal; label: string }) {
  if (p.workers.find((w) => w.label === label)?.role !== 'lead') return null
  return <span className="team-chip is-sublead">{t('sub-Lead')}</span>
}

export default function ProposalTitle({ p }: { p: TeamProposal }) {
  const { subs, workers: n } = proposalCounts(p)
  const what = subs === 0 ? workers(n) : n === 0 ? subLeads(subs) : t('{a} and {b}', { a: subLeads(subs), b: workers(n) })
  return (
    <>
      <small>{proposalFrom(p)}</small>
      <strong>{what}</strong>
    </>
  )
}
