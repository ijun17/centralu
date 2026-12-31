import { useCallback, useEffect, useRef, useState } from 'react'
import { errorMessage, type CacheStats, type MachineInfo, type ToolName, type ToolStatus, type UsageSnapshot } from '@cc/protocol/client'
import { usePlatform } from '../../app/PlatformProvider.jsx'
import { useWhileVisible } from '../../app/useWhileVisible.js'
import { useStore, type AppState } from '../../store/store.js'
import { changedSetupTools, setupStates, signedOutTools, withLiveSetups } from '../tools/setupLine.js'

export type Snap = {
  usage: UsageSnapshot | null
  reason?: string
  cache?: CacheStats
  sameAccount?: boolean
  readAt?: number
  limits: 'read' | 'never' | 'unknown'
}

export function toSnap(r: {
  supported?: boolean
  reason?: string
  notReported?: boolean
  usage: UsageSnapshot | null
  cache?: CacheStats
  sameAccountAsHub?: boolean
  readAgeMs?: number
}, now = Date.now()): Snap {
  return {
    usage: r.usage,
    reason: r.supported ? undefined : r.reason,
    cache: r.cache,
    sameAccount: r.sameAccountAsHub,
    readAt: r.readAgeMs === undefined ? undefined : now - r.readAgeMs,
    limits: r.supported === true ? 'read' : r.supported === false && r.notReported === true ? 'never' : 'unknown',
  }
}

export type Group = {
  live: ToolName[] | null
  signedOut: ToolName[]
  tools: ToolStatus[]
  order: ToolName[]
  snap: Partial<Record<ToolName, Snap>>
}

export const HERE = ''

const POLL_MS = 5 * 60_000
const RETRY_MS = 15_000

export const EMPTY: Group = { live: null, signedOut: [], tools: [], order: [], snap: {} }

function connectedIds(machines: Record<string, MachineInfo>): string[] {
  return Object.values(machines)
    .filter((m) => m.status === 'connected')
    .map((m) => m.id)
}

const listsRead = (s: Pick<AppState, 'connection' | 'workspaceReady'>) => s.connection === 'connected' && s.workspaceReady

export function useUsageGroups() {
  const platform = usePlatform()
  const live = useStore(listsRead)
  const connectedKey = useStore((s) => connectedIds(s.machines).join(','))
  const [groups, setGroups] = useState<Record<string, Group>>({})
  const groupsNow = useRef(groups)
  groupsNow.current = groups

  const retries = useRef<ReturnType<typeof setTimeout>[]>([])
  const loadOne = useCallback(
    async (machine: string | null, how: { tick?: boolean; poll?: boolean; fresh?: readonly ToolName[] } = {}): Promise<void> => {
      if (!listsRead(useStore.getState())) return
      const key = machine ?? HERE
      const on = machine ?? undefined
      const patch = (p: Partial<Group> | ((g: Group) => Partial<Group>)) =>
        setGroups((all) => {
          const g = all[key] ?? EMPTY
          return { ...all, [key]: { ...g, ...(typeof p === 'function' ? p(g) : p) } }
        })
      const known = how.tick ? groupsNow.current[key]?.tools : undefined
      await (known ? Promise.resolve(known) : platform.agents.detect({ machine: on }))
        .then((read) => {
          const found = machine ? read : withLiveSetups(read, useStore.getState().toolSetups)
          const usable = found.filter((t) => t.installed && t.loggedIn).map((t) => t.name)
          const signedOut = signedOutTools(found).map((t) => t.name)
          patch({ live: usable, signedOut, tools: found, order: found.filter((t) => usable.includes(t.name) || signedOut.includes(t.name)).map((t) => t.name) })
          for (const tool of usable) {
            const put = (snap: Snap) => patch((g) => ({ snap: { ...g.snap, [tool]: snap } }))
            const failed = (reason: string) =>
              patch((g) => ({ snap: { ...g.snap, [tool]: { ...(g.snap[tool] ?? { usage: null, limits: 'unknown' }), reason } } }))
            const take = (r: Parameters<typeof toSnap>[0] & { provisional?: boolean }) => {
              put(toSnap(r))
              if (r.provisional) {
                void platform.agents
                  .usage({ tool, machine: on, settle: true })
                  .then((s) => put(toSnap(s)))
                  .catch(() => {})
              }
            }
            const ask = how.poll && !how.fresh?.includes(tool) ? { poll: true } : undefined
            void platform.agents
              .usage({ tool, machine: on, ...ask })
              .then(take)
              .catch((e: unknown) => {
                failed(errorMessage(e))
                retries.current.push(
                  setTimeout(() => {
                    void platform.agents
                      .usage({ tool, machine: on, ...ask })
                      .then(take)
                      .catch(() => {})
                  }, RETRY_MS),
                )
              })
          }
        })
        .catch(() => {
          const t = setTimeout(() => void loadOneRef.current?.(machine, how), RETRY_MS)
          retries.current.push(t)
        })
    },
    [platform],
  )
  const loadOneRef = useRef(loadOne)
  loadOneRef.current = loadOne
  useEffect(() => () => retries.current.forEach(clearTimeout), [])

  const setupState = useStore((s) => setupStates(s.toolSetups))
  const setupStateSeen = useRef(setupState)
  useEffect(() => {
    if (setupStateSeen.current === setupState) return
    const fresh = changedSetupTools(setupStateSeen.current, setupState)
    setupStateSeen.current = setupState
    void loadOneRef.current?.(null, { poll: true, fresh })
  }, [setupState])

  const asked = useRef<Set<string>>(new Set())
  const loadAll = useCallback((tick: boolean) => {
    const how = tick ? { tick, poll: true } : {}
    void loadOne(null, how)
    const ids = connectedIds(useStore.getState().machines)
    for (const id of ids) void loadOne(id, how)
    asked.current = new Set(ids)
  }, [loadOne])

  useWhileVisible((_live, tick) => loadAll(tick), POLL_MS, { immediate: true, onFocus: true }, [loadAll, live])

  useEffect(() => {
    const now = new Set(connectedKey ? connectedKey.split(',') : [])
    for (const id of now) if (!asked.current.has(id)) void loadOne(id, { poll: true })
    asked.current = now
  }, [connectedKey, loadOne])

  return { groups, loadOne }
}
