import { awayNote } from '@cc/core'
import type { MachineInfo } from '@cc/protocol/client'
import { useLabelNow } from '../../app/useLabelNow.js'
import { WhyMark } from './WhyMark.jsx'

const next = () => 30_000

export function AwayNote({ m, testId }: { m: Pick<MachineInfo, 'status' | 'error' | 'lastConnectedAt' | 'nextAttemptAt' | 'reach'>; testId: string }) {
  const now = useLabelNow(m.status === 'away' ? next : null)
  if (m.status !== 'away') return null
  const { lastConnected, next: again } = awayNote(m, now)
  const parts = [lastConnected ? `last connected ${lastConnected}` : 'not connected yet', again ? `trying again ${again}` : null].filter(Boolean)
  return (
    <span className="text-ink-muted" data-testid={testId}>
      {parts.map((part) => ` · ${part}`)} <WhyMark why={m.error ? { title: m.error, more: null } : null} />
    </span>
  )
}
