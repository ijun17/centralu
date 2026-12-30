import { oneLineText, versionHold, type MachineVersions } from '@cc/protocol'
import type { AcrossFact, DownReason } from '../kernel/across-fact.js'

export const NOT_REACHABLE = 'not reachable right now'

const NOT_CONNECTED = {
  state: 'not connected until the person connects it',
  toAgent: 'is not connected, and nothing here connects it by itself; ask the person to connect it (Settings, Machines, Connect)',
  toPerson: 'is not connected. Connect it in Settings → Machines',
  again: 'Try again once the person has connected it.',
}

export const updatesHere = (v: MachineVersions): boolean => versionHold(v)?.side === 'hub'

export const versionWords = (v: MachineVersions, which = ''): string => `runs Centralu ${/^[\w.+-]{0,64}/.exec(v.remote.version)?.[0]}, ${which}too ${updatesHere(v) ? 'new' : 'old'} for this computer`

export function personFirst({ versions: v, waitsForPerson }: DownReason): typeof NOT_CONNECTED | null {
  if (!v) return waitsForPerson ? NOT_CONNECTED : null
  const [it, inSettings, onScreen] = updatesHere(v) ? ['this computer', '', ''] : ['it', ' (Settings, Machines)', ' in Settings → Machines']
  return { state: versionWords(v), toAgent: `${versionWords(v)}; ask the person to update ${it}${inSettings}`, toPerson: `${versionWords(v, 'which is ')}. Update ${it}${onScreen}`, again: `Try again once ${it} is updated.` }
}

export const LOOKUP_MS = 4000

type Away = { readonly name: string; readonly down?: DownReason }

export const awayFact = (m: Away): AcrossFact => ({ fact: 'away', computer: m.name, ...m.down })

export function awaySentence({ name, down = {} }: Away, forPerson: boolean): string {
  const first = personFirst(down)
  if (first) return forPerson ? `${name} ${first.toPerson}, then try again.` : `${name} ${first.toAgent}, then try again`
  return `${name} is ${NOT_REACHABLE}${down.attempt ? `; ${oneLineText(down.attempt, 300)}` : ''}; this works again once its link is back`
}

type Reachable = { readonly reachable: boolean; readonly attemptUnderWay?: boolean; settled?(): Promise<void>; reachForCall?(): Promise<void>; offerAnswered?(): Promise<void> }

export const settleForCall = async (m: Reachable): Promise<void> => {
  if (!m.reachable) {
    if (m.reachForCall) await m.reachForCall()
    else if (m.attemptUnderWay) await m.settled?.()
  }
  if (m.reachable) await m.offerAnswered?.()
}

export const awayRefusal = (machine: string, so: string): string => unreachableSentence(machine, `, so ${so}`)

export const LINK_BACK = 'Try again once its link is back.'

export const unreachableSentence = (machine: string, detail: string): string => `${machine} is ${NOT_REACHABLE}${detail}. ${LINK_BACK}`

export const runNotLookedUp = (machine: string, runId: string): string =>
  `${machine} is ${NOT_REACHABLE}, so run ${runId} cannot be looked up; it has not been reported finished. Check again once ${machine} is back.`
