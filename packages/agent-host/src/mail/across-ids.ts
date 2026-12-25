import { oneLineText, type HubMailResult } from '@cc/protocol'
import { isPerson, parseAddress } from '../kernel/address.js'
import { idCompletes, shortId } from '../kernel/session-ref.js'
import { completes } from './shown-ids.js'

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

export function sideOf(address: string): string {
  const p = parseAddress(address)
  if (p?.kind !== 'session') return address
  const dot = p.sessionId.indexOf('.')
  return dot < 0 ? `session:${p.host}/` : `session:${p.host}/${p.sessionId.slice(0, dot + 1)}`
}

export function onSameComputer(a: string, b: string): boolean {
  return [a, b].every((x) => parseAddress(x)?.kind === 'session' && !isPerson(x)) && sideOf(a) === sideOf(b)
}

export const mayStandFor = (named: string, answered: string): boolean => completes(named, answered) || onSameComputer(named, answered)

export const sameRecipient = (before: string, now: string, reply: boolean): boolean =>
  completes(now, before) || completes(before, now) || (reply && onSameComputer(before, now))
