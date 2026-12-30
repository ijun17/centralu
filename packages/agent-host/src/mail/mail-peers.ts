import { displayName, isAssistantKind, saidState } from '@cc/protocol'
import { isObj } from '../kernel/json-value.js'
import type { DownReason } from '../kernel/across-fact.js'
import type { AcrossPeers } from './across-core.js'
import { startingHub } from '../links/starting-hub.js'
import { awayFact } from '../links/machine-reach.js'
import type { LinkedHubs } from '../links/linked-hubs.js'
import { onMachine } from '../links/qualifier.js'

type Machine = {
  id: string
  name: string
  reachable: boolean
  readonly down?: DownReason
  call(method: string, params: unknown): Promise<unknown>
  lastKnown(kind: 'sessions'): unknown[] | null
  takesMail?: boolean | undefined
}

export function mailPeers(o: {
  selfName: () => string
  machines?: { get(id: string): Machine | undefined; all(): Machine[]; label?(): string | null }
  parentOf?: (qualifiedId: string) => string | undefined
  hubs?: Pick<LinkedHubs, 'peer' | 'mailHubs'> & Partial<Pick<LinkedHubs, 'onMailOffer'>>
  settings?: { appSetting(key: string): string | null }
}): AcrossPeers {
  const { machines, hubs, settings } = o
  const mirrored = (machineId: string, sessionId: string): Record<string, unknown> | undefined => {
    const row = (machines?.get(machineId)?.lastKnown('sessions') ?? []).find((s) => isObj(s) && s.id === sessionId)
    return isObj(row) ? row : undefined
  }
  return {
    selfName: o.selfName,
    onConnect: (fn) => {
      hubs?.onMailOffer?.(() => fn())
    },
    ...(o.parentOf ? { parentOf: o.parentOf } : {}),
    ...(machines
      ? {
          label: () => machines.label?.() ?? null,
          machine: (id: string) => {
            const m = machines.get(id)
            return (
              m && {
                id: m.id, name: m.name, reachable: m.reachable && m.takesMail !== undefined, mail: m.takesMail,
                call: (method: string, params: unknown) => m.call(method, params),
                away: () => awayFact(m),
              }
            )
          },
          machineIds: () => machines.all().map((m) => m.id),
          machineSession: (machineId: string, sessionId: string) => {
            const m = machines.get(machineId)
            const row = mirrored(machineId, sessionId)
            return m && row && typeof row.name === 'string' ? onMachine(displayName(row.name, 120), m.name) : undefined
          },
          machineState: (machineId: string, sessionId: string) => {
            const row = mirrored(machineId, sessionId)
            const state = row && saidState({ ...row, state: row.state })
            return typeof state === 'string' ? state : undefined
          },
          machineSessionIds: () => machines.all().flatMap((m) => (m.lastKnown('sessions') ?? []).flatMap((s) => (isObj(s) && typeof s.id === 'string' && !(typeof s.kind === 'string' && isAssistantKind(s.kind)) ? [`${m.id}.${s.id}`] : []))),
        }
      : {}),
    ...(hubs
      ? {
          hub: (id: string) => hubs.peer(id),
          hubs: () => hubs.mailHubs(),
          ...(settings ? { startingHub: (sessionId: string) => startingHub(settings, sessionId) } : {}),
        }
      : {}),
  }
}
