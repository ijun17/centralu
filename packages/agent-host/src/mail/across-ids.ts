import { oneLineText, type HubMailResult } from '@cc/protocol'
import { idCompletes, shortId } from '../kernel/session-ref.js'

export function onlyOne<T>(items: readonly T[]): T | null {
  const [only] = items
  return only !== undefined && items.length === 1 ? only : null
}

export function otherMachineSession(qualifiedIds: readonly string[], asking: string, id: string): string | null {
  return onlyOne(qualifiedIds.filter((q) => !q.startsWith(`${asking}.`) && idCompletes(id, q.slice(q.indexOf('.') + 1))))
}

export function noSession(computer: string, id: string): HubMailResult {
  return { ok: false, why: 'unknown_session', text: `No session on ${computer} has the id ${JSON.stringify(oneLineText(id, 80))}.` }
}

export const partyShown = (label: string, shownId: string): string => `${JSON.stringify(label)} (${shortId(shownId)})`
