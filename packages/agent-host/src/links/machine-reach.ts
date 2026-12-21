import { oneLineText, type MachineReach } from '@cc/protocol'
import type { AcrossFact } from '../kernel/across-fact.js'

export const NOT_REACHABLE = 'not reachable right now'

export const NOT_CONNECTED = 'not connected until the person connects it'

export const NOT_CONNECTED_PHRASE = 'is not connected, and nothing here connects it by itself; ask the person to connect it (Settings, Machines, Connect)'

export const LOOKUP_MS = 4000

type Away = { readonly name: string; readonly whyDown?: string | null; readonly waitsForPerson?: boolean }

const awayOf = (m: Omit<Away, 'name'>) => (m.waitsForPerson ? { waitsForPerson: true as const } : m.whyDown ? { attempt: m.whyDown } : {})

export const awayFact = (m: Away): AcrossFact => ({ fact: 'away', computer: m.name, ...awayOf(m) })

export const reachOf = (m: Omit<Away, 'name'> & { readonly reachable: boolean }): MachineReach => (m.reachable ? { reachable: true } : { reachable: false, ...awayOf(m) })

export const notReachable = (m: Pick<Away, 'whyDown'>): string => (m.whyDown ? `${NOT_REACHABLE}; ${oneLineText(m.whyDown, 300)}` : NOT_REACHABLE)

export const awaySentence = (m: Away, tail: string): string =>
  m.waitsForPerson ? `${m.name} ${NOT_CONNECTED_PHRASE}, then try again` : `${m.name} is ${notReachable(m)}; ${tail}`

type Reachable = { readonly reachable: boolean; readonly attemptUnderWay?: boolean; settled?(): Promise<void>; reachForCall?(): Promise<void>; offerAnswered?(): Promise<void> }

export const settleForCall = async (m: Reachable): Promise<void> => {
  if (!m.reachable) {
    if (m.reachForCall) await m.reachForCall()
    else if (m.attemptUnderWay) await m.settled?.()
  }
  if (m.reachable) await m.offerAnswered?.()
}

export const windowAwaySentence = (m: Away, tail: string): string =>
  m.waitsForPerson ? `${m.name} is not connected. Connect it in Settings → Machines, then try again.` : awaySentence(m, tail)

export const awayRefusal = (machine: string, so: string): string => unreachableSentence(machine, `, so ${so}`)

export const LINK_BACK = 'Try again once its link is back.'

export const unreachableSentence = (machine: string, detail: string): string => `${machine} is ${NOT_REACHABLE}${detail}. ${LINK_BACK}`

export const runNotLookedUp = (machine: string, runId: string): string =>
  `${machine} is ${NOT_REACHABLE}, so run ${runId} cannot be looked up; it has not been reported finished. Check again once ${machine} is back.`
