import type { SessionSummary } from '@cc/core'
import type { MiniappStatus } from '@cc/protocol/client'
import type { ExternalCatalogApp } from '../../../store/app-catalog.js'
import { miniappStateClass } from '../../../components/miniapp-state.js'
import { appSessionsNeedAttention } from '../tree.js'

const APP_HINT: Partial<Record<MiniappStatus, string>> = {
  starting: 'starting',
  crashed: 'crashed',
  failed: 'failed',
  untrusted: 'not trusted',
  invalid: 'invalid',
  unconfirmed: 'not enabled',
}

export function AppHint({ app, sessions }: { app: ExternalCatalogApp; sessions: SessionSummary[] }) {
  const waitsForYou = appSessionsNeedAttention(sessions)
  const hint = waitsForYou ? 'asks you' : APP_HINT[app.info.status]
  if (!hint) return null
  return (
    <span
      className={miniappStateClass(waitsForYou || app.status.tone === 'alert')}
      data-testid="app-row-hint"
      data-asking={waitsForYou || undefined}
    >
      {hint}
    </span>
  )
}
