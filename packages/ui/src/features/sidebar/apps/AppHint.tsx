import type { SessionSummary } from '@cc/core'
import type { MiniappStatus } from '@cc/protocol/client'
import type { ExternalCatalogApp } from '../../../store/app-catalog.js'
import { appSessionsNeedAttention } from '../tree.js'

const APP_HINT: Partial<Record<MiniappStatus, string>> = {
  starting: 'starting',
  crashed: 'crashed',
  failed: 'failed',
  untrusted: 'not trusted',
  invalid: 'invalid',
  unconfirmed: 'not enabled',
}
const BROKEN: ReadonlySet<MiniappStatus> = new Set(['crashed', 'failed', 'invalid'])

export function AppHint({ app, sessions }: { app: ExternalCatalogApp; sessions: SessionSummary[] }) {
  const waitsForYou = appSessionsNeedAttention(sessions)
  const hint = waitsForYou ? 'asks you' : APP_HINT[app.info.status]
  if (!hint) return null
  return (
    <span
      className={`ml-auto shrink-0 text-2xs ${waitsForYou || BROKEN.has(app.info.status) ? 'text-ink' : 'text-ink-faint'}`}
      data-testid="app-row-hint"
      data-asking={waitsForYou || undefined}
    >
      {hint}
    </span>
  )
}
