import type { MiniappInfo } from '@cc/protocol'
import { call, FILL } from '../../kernel/call-shape.js'

const UNUSABLE_STATUS = new Set<MiniappInfo['status']>(['invalid', 'untrusted', 'failed'])

export function unusableAs(a: Pick<MiniappInfo, 'status' | 'off'>): string | null {
  if (a.off === true) return 'off'
  return UNUSABLE_STATUS.has(a.status) ? a.status : null
}

export const offRefusal = (app: string): string => `${app} is turned off on this computer, so nothing ran. Only the person can turn it on (its project's Settings → Mini apps).`

export const offForPerson = (name: string): string => `${name} is turned off, so nothing ran. Turn it on in Settings → Mini apps.`

export const insideProjectRefusal = (app: string): string =>
  `${app} is a mini app inside its project, which only that project's sessions use: mail the work to one of them, ${call('mail', 'send', { to: FILL, kind: 'ask', text: FILL })}.`
