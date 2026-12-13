import { awayNote } from '@cc/core'
import type { MachineInfo } from '@cc/protocol/client'
import { useLabelNow } from '../../app/useLabelNow.js'

const next = () => 30_000

export function AwayNote({ m, testId }: { m: Pick<MachineInfo, 'status' | 'error' | 'lastConnectedAt' | 'nextAttemptAt'> & Partial<Pick<MachineInfo, 'reach' | 'autoReconnect'>>; testId: string }) {
  const now = useLabelNow(m.status === 'away' ? next : null)
  if (m.status !== 'away') return null
  const { lastConnected, next: again } = awayNote(m, now)
  const parts = [lastConnected ? `Last connected ${lastConnected}` : 'Not connected yet', again ? `trying again ${again}` : null].filter(Boolean)
  return (
    <div data-testid={testId}>
      <p className="mt-0.5 text-ink-muted">{parts.join(' · ')}</p>
      {m.error && <p className="mt-0.5 font-mono text-2xs text-ink-faint">{m.error}</p>}
    </div>
  )
}
