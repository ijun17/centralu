import { inSentence } from '../../../components/primitives.jsx'
import type { ExternalCatalogApp } from '../../../store/app-catalog.js'

export const appBlocked = ({ status }: Pick<ExternalCatalogApp, 'status'>): string | undefined => (!status.runnable && status.reason ? `${status.label}: ${status.reason}` : undefined)

export function opensRootApp(project: string, app: Pick<ExternalCatalogApp, 'status'>): string {
  const blocked = appBlocked(app)
  return `${project} — open the mini app${blocked ? ` — ${inSentence(blocked)}` : ''}`
}
