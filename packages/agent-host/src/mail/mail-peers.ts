import { BackgroundTask, isAssistantKind, saidState } from '@cc/protocol'
import { z } from 'zod'
import { NOT_REACHABLE } from '../links/machine-reach.js'
import { isObj } from '../kernel/json-value.js'
import { sessionAddress } from '../kernel/address.js'
import type { AcrossPeers } from './across-core.js'
import { entryOf, type FoundEntry } from './find.js'
import { startingHub } from '../links/starting-hub.js'
import { awayFact } from '../links/machine-reach.js'
import type { LinkedHubs } from '../links/linked-hubs.js'
import { onMachine } from '../links/qualifier.js'

type Machine = {
  id: string
  name: string
  reachable: boolean
  readonly waitsForPerson?: boolean
  readonly whyDown?: string | null
  call(method: string, params: unknown): Promise<unknown>
  lastKnown(kind: 'sessions' | 'projects'): unknown[] | null
  takesMail?: boolean | undefined
  takesMailKinds?: boolean
}

export function mailPeers(o: {
  hostId: string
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
  const projectNames = (m: Machine): Map<string, string> =>
    new Map((m.lastKnown('projects') ?? []).flatMap((p) => (isObj(p) && typeof p.id === 'string' && typeof p.name === 'string' ? [[p.id, p.name] as const] : [])))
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
                id: m.id, name: m.name, reachable: m.reachable && m.takesMail !== undefined, mail: m.takesMail, kinds: m.takesMailKinds === true,
                call: (method: string, params: unknown) => m.call(method, params),
                away: () => awayFact(m),
              }
            )
          },
          machineIds: () => machines.all().map((m) => m.id),
          machineSession: (machineId: string, sessionId: string) => {
            const m = machines.get(machineId)
            const row = mirrored(machineId, sessionId)
            return m && row && typeof row.name === 'string' ? onMachine(row.name, m.name) : undefined
          },
          machineState: (machineId: string, sessionId: string) => {
            const row = mirrored(machineId, sessionId)
            const state = row && saidState({ ...row, state: row.state })
            return typeof state === 'string' ? state : undefined
          },
          machineSessionIds: () => machines.all().flatMap((m) => (m.lastKnown('sessions') ?? []).flatMap((s) => (isObj(s) && typeof s.id === 'string' && !(typeof s.kind === 'string' && isAssistantKind(s.kind)) ? [`${m.id}.${s.id}`] : []))),
          machineDirectory: () => {
            const entries: FoundEntry[] = []
            const away: { name: string; why: string }[] = []
            for (const m of machines.all()) {
              if (!m.reachable) {
                away.push({ name: m.name, why: NOT_REACHABLE })
                continue
              }
              const names = projectNames(m)
              for (const s of m.lastKnown('sessions') ?? []) {
                if (!isObj(s) || typeof s.id !== 'string' || typeof s.name !== 'string' || typeof s.kind !== 'string' || typeof s.state !== 'string' || typeof s.createdAt !== 'number') continue
                const projectId = typeof s.projectId === 'string' ? s.projectId : null
                entries.push(
                  entryOf(
                    {
                      id: s.id,
                      name: s.name,
                      kind: s.kind,
                      state: s.state,
                      askedBy: typeof s.askedBy === 'string' ? s.askedBy : null,
                      startedFromHub: s.startedFromHub === true,
                      waitingSince: typeof s.waitingSince === 'number' ? s.waitingSince : null,
                      createdAt: s.createdAt,
                      ...factsOf(s),
                    },
                    { address: sessionAddress(o.hostId, `${m.id}.${s.id}`), project: projectId === null ? null : (names.get(projectId) ?? projectId), machine: m.name, machineId: m.id },
                  ),
                )
              }
            }
            return { entries, away }
          },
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

function factsOf(s: Record<string, unknown>): { backgroundTasks?: BackgroundTask[]; interruption?: unknown; pendingApproval?: unknown; pendingQuestions?: unknown[] } {
  const tasks = z.array(BackgroundTask).safeParse(s.backgroundTasks)
  return {
    ...(tasks.success ? { backgroundTasks: tasks.data } : {}),
    ...(s.interruption ? { interruption: s.interruption } : {}),
    ...(s.pendingApproval ? { pendingApproval: s.pendingApproval } : {}),
    ...(Array.isArray(s.pendingQuestions) ? { pendingQuestions: s.pendingQuestions } : {}),
  }
}
