import { useContext } from 'react'
import { pendingProposals, type PendingProposal } from '@cc/core'
import { inFlightKey, useStore } from '../../store/store.js'
import { Button } from '../../components/Button.jsx'
import { WaitingCard, WaitingFooter } from '../../components/WaitingCard.jsx'
import { BoundedText } from '../../components/BoundedText.jsx'
import { RowsSettled } from './RowApproval.jsx'

export function ProposalCards() {
  const skillProposals = useStore((s) => s.skillProposals)
  const mcpProposals = useStore((s) => s.mcpProposals)
  return (
    <div className="my-2 space-y-2">
      {pendingProposals({ skillProposals, mcpProposals }).map((p) => (
        <ProposalCard key={`${p.kind}:${p.name}`} proposal={p} bounded />
      ))}
    </div>
  )
}

export function ProposalCard({ proposal: { kind, name }, bounded = false }: { proposal: PendingProposal; bounded?: boolean }) {
  const skill = kind === 'skill'
  const asked = useStore((s) => (skill ? s.skillProposals : s.mcpProposals).find((p) => p.name === name))
  const busy = useStore((s) => !!s.approvalsInFlight[inFlightKey(kind, name)])
  const settled = useContext(RowsSettled)
  if (!asked) return null
  const answer = (approve: boolean, label: string) => {
    return (
      <Button shape="answer" disabled={!settled} aria-disabled={busy || undefined} className="aria-disabled:opacity-50" onClick={() => void useStore.getState().resolveProposal({ kind, name }, approve)} data-testid={`${kind}-${approve ? 'approve' : 'dismiss'}-${name}`}>
        {label}
      </Button>
    )
  }
  return (
    <WaitingCard facts={{ kind, action: skill ? 'Save skill' : 'Install', text: name }} testId={`${kind}-proposal-${name}`} subtitle={`The Assistant wants to ${skill ? 'save the skill' : 'install the MCP server'}`}>
      <card-body className="block">
        <p className="mt-2 px-3 text-md leading-body text-ink">
          {name}
          {asked.why && <span className="text-ink-muted"> — {asked.why}</span>}
        </p>
        <BoundedText
          text={'content' in asked ? asked.content : [asked.command, ...asked.args].join(' ')}
          className={`mt-2 px-3 text-xs leading-body text-ink-muted ${skill ? 'font-sans' : 'font-mono'} ${bounded ? 'max-h-80' : ''}`}
        />
      </card-body>
      <WaitingFooter>
        <allow-button className="flex">{answer(true, skill ? 'Save & restart' : 'Install')}</allow-button>
        <deny-button className="flex">{answer(false, 'Dismiss')}</deny-button>
      </WaitingFooter>
    </WaitingCard>
  )
}
