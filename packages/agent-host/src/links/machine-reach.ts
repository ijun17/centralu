import { errorMessage, oneLineText, versionHold, type MachineVersions } from '@cc/protocol'
import type { AcrossFact, DownReason } from '../kernel/across-fact.js'
import { asObj } from '../kernel/json-value.js'
import { reasonWord, refusedReason } from '../kernel/rpc-error.js'
import { withoutStop } from '../kernel/tool-answers.js'
import { durationText } from '../timing.js'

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

export const LINK_BACK = 'Try again once its link is back.'

export const downState = (down: DownReason): string => personFirst(down)?.state ?? `${NOT_REACHABLE}${down.attempt ? `; ${withoutStop(oneLineText(down.attempt, 300))}` : ''}`

export const downPhrase = (down: DownReason): string => personFirst(down)?.toAgent ?? `is ${downState(down)}`

export const LOOKUP_MS = 4000
export const CAUSE_MAX = 2000

type Away = { readonly name: string; readonly down?: DownReason }

export const awayFact = (m: Away): AcrossFact => ({ fact: 'away', computer: m.name, ...m.down })

export function acrossFailure(m: Away, err: unknown): AcrossFact {
  const e = asObj(err)
  const data = asObj(e.data)
  const reason = refusedReason(err)
  if (reason === 'unreachable' || reason === 'closed') return awayFact(m)
  if (reason === 'no_answer') return { fact: 'no_answer', computer: m.name, within: typeof data.within === 'number' ? data.within : null }
  if (reason === 'dropped') return { fact: 'dropped', computer: m.name }
  if (errorMessage(err).startsWith('Unknown method: ')) return { fact: 'older', computer: m.name }
  const why = e.code === 'refused' ? (reason ?? 'refused') : e.code === 'internal' ? null : reasonWord(e.code)
  if (why) return { fact: 'refused', computer: m.name, why }
  return { fact: 'failed', computer: m.name, cause: oneLineText(typeof data.cause === 'string' ? data.cause : errorMessage(err), CAUSE_MAX) }
}

export const noAnswerWithin = (within: number | null) => (within === null ? 'in time' : `within ${durationText(within)}`)

export const notAskedWhy = (said: AcrossFact): string => {
  if (said.fact === 'away') return downState(said)
  if (said.fact === 'no_answer') return `did not answer ${noAnswerWithin(said.within)}`
  if (said.fact === 'dropped') return 'its link dropped before it answered'
  return said.fact === 'failed' ? said.cause : said.fact === 'refused' ? `refused: ${said.why}` : said.fact
}

export function awayPhrase(said: AcrossFact): string {
  if (said.fact === 'away') return downPhrase(said)
  return `could not be asked just now (${notAskedWhy(said)})`
}

export function tryAgainAfter(said: AcrossFact): string {
  if (said.fact === 'away') return personFirst(said)?.again ?? LINK_BACK
  return said.fact === 'dropped' ? LINK_BACK : 'Try again in a moment.'
}

export const awayRefusal = (machine: string, said: AcrossFact, so: string): string => `${machine} ${awayPhrase(said)}, so ${so}. ${tryAgainAfter(said)}`

export function awaySentence({ name, down = {} }: Away, forPerson: boolean): string {
  const first = personFirst(down)
  if (first && forPerson) return `${name} ${first.toPerson}, then try again.`
  return `${name} ${downPhrase(down)}${first ? ', then try again' : '; this works again once its link is back'}`
}

type Reachable = { readonly reachable: boolean; readonly attemptUnderWay?: boolean; settled?(): Promise<void>; reachForCall?(): Promise<void>; offerAnswered?(): Promise<void> }

export const settleForCall = async (m: Reachable): Promise<void> => {
  if (!m.reachable) {
    if (m.reachForCall) await m.reachForCall()
    else if (m.attemptUnderWay) await m.settled?.()
  }
  if (m.reachable) await m.offerAnswered?.()
}
