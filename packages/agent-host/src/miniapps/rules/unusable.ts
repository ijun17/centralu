import type { ExternalAppInfo } from '@cc/protocol'
import { call, FILL } from '../../kernel/call-shape.js'

const UNUSABLE_STATUS = new Set<ExternalAppInfo['status']>(['invalid', 'untrusted', 'unconfirmed', 'failed'])

export function unusableAs(a: Pick<ExternalAppInfo, 'status' | 'off'>): string | null {
  if (a.off === true) return 'off'
  return UNUSABLE_STATUS.has(a.status) ? a.status : null
}

export const offRefusal = (app: string): string => `${app} is turned off on this computer, so nothing ran. Only the person can turn it on (its project's Settings → Mini apps).`

export const insideProjectRefusal = (app: string): string =>
  `${app} is a mini app inside its project, which only that project's sessions use: mail the work to one of them, ${call('mail', 'send', { to: FILL, text: FILL })}.`
