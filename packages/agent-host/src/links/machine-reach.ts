import { oneLineText, type MachineReach } from '@cc/protocol'
import type { AcrossFact } from '../kernel/across-fact.js'

/** Why a machine that is not connected cannot be asked, in the words every tool uses for it */
export const NOT_REACHABLE = 'not reachable right now'

/** Why a machine nothing here will connect cannot be asked (#1341): the person disconnected it, or Auto reconnect is off and its attempt is over */
export const NOT_CONNECTED = 'not connected until the person connects it'

/** The verb phrase after a machine's name for `NOT_CONNECTED`: the model is told to ask the person, who is the one who can */
export const NOT_CONNECTED_PHRASE = 'is not connected, and nothing here connects it by itself; ask the person to connect it (Settings, Machines, Connect)'

/** How long a list of a machine's or a hub's projects may take before it counts as away for the call (#700, #984): a name is looked up on every start or app call that names a project, so one slow or half-open link must not hold the rest up; the link's own call timeout is much longer */
export const LOOKUP_MS = 4000

/** What these sentences read of a machine (`RoutedMachine`'s fields; not imported from `router.ts`, which imports this file) */
type Away = { readonly name: string; readonly whyDown?: string | null; readonly waitsForPerson?: boolean }

const awayOf = (m: Omit<Away, 'name'>) => (m.waitsForPerson ? { waitsForPerson: true as const } : m.whyDown ? { attempt: m.whyDown } : {})

/** A machine that is down, as a fact (`AcrossFact` away), from the getters `reachOf` reads */
export const awayFact = (m: Away): AcrossFact => ({ fact: 'away', computer: m.name, ...awayOf(m) })

/** The fact the window reads on `MachineInfo.reach` (R5), from the same getters an agent's answer reads (`awayFact`) */
export const reachOf = (m: Omit<Away, 'name'> & { readonly reachable: boolean }): MachineReach => (m.reachable ? { reachable: true } : { reachable: false, ...awayOf(m) })

/** `NOT_REACHABLE`, with the attempt a call made to connect the machine (#1532): still under way, or failed in its own words */
export const notReachable = (m: Pick<Away, 'whyDown'>): string => (m.whyDown ? `${NOT_REACHABLE}; ${oneLineText(m.whyDown, 300)}` : NOT_REACHABLE)

/**
 * Why a machine that is not connected cannot be reached, as the router's refusal tells a caller of the hub's rpc (#1341; an agent is
 * told the fact, `linked-sessions.ts`): one nothing here will connect names the person at once. `tail`: how the sentence ends
 */
export const awaySentence = (m: Away, tail: string): string =>
  m.waitsForPerson ? `${m.name} ${NOT_CONNECTED_PHRASE}, then try again` : `${m.name} is ${notReachable(m)}; ${tail}`

/** What a call that needs a machine reads of it to reach it (`RoutedMachine`'s fields) */
type Reachable = { readonly reachable: boolean; readonly attemptUnderWay?: boolean; settled?(): Promise<void>; reachForCall?(): Promise<void>; offerAnswered?(): Promise<void> }

/**
 * What an agent's call that needs a machine does first (#1341, #1532): a machine that is down is tried now (`reachForCall`), or
 * waited for, bounded, when an attempt is under way (with nothing trying, answered at once); one that is up, perhaps only just,
 * has answered this connection's offer (`offerAnswered`, bounded), so the mail and apps the call goes on are set up on both sides.
 * The caller reads `reachable` after
 */
export const settleForCall = async (m: Reachable): Promise<void> => {
  if (!m.reachable) {
    if (m.reachForCall) await m.reachForCall()
    else if (m.attemptUnderWay) await m.settled?.()
  }
  if (m.reachable) await m.offerAnswered?.()
}

/** The same for the window, which a person reads: for a machine they disconnected, where to connect it (#1341) */
export const windowAwaySentence = (m: Away, tail: string): string =>
  m.waitsForPerson ? `${m.name} is not connected. Connect it in Settings → Machines, then try again.` : awaySentence(m, tail)

/** An app call across a link refused because `machine` is not reachable: what did not happen (`so`), and when to try again (#1143) */
export const awayRefusal = (machine: string, so: string): string => unreachableSentence(machine, `, so ${so}`)

export const LINK_BACK = 'Try again once its link is back.'

/** A machine that is not reachable, what follows from it (`detail`, with its own lead-in), and when to try again: one sentence for every caller */
export const unreachableSentence = (machine: string, detail: string): string => `${machine} is ${NOT_REACHABLE}${detail}. ${LINK_BACK}`
