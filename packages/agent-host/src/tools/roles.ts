import type { Standing } from '../adapters/contract/tool-contract.js'

export type { Standing }

export const TOOL_NAMES = ['mail', 'sessions', 'miniapp', 'centralu'] as const
export type CentraluToolName = (typeof TOOL_NAMES)[number]

export const ROLE_NAMES = ['assistant', 'session'] as const
export type RoleName = (typeof ROLE_NAMES)[number]

export const FIRST_LEVEL: Standing = { level: 1, levels: 2, byApp: false }

export type Seat = { id: string; projectId: string | null }

export type Target = {
  id: string
  isAssistant: boolean
  startedBy: string | null
}

export type Role = {
  tools: Partial<Record<CentraluToolName, readonly string[] | 'all'>>
  reads(me: Seat, target: Target): boolean
  acts(me: Seat, target: Target): boolean
  refusesChange(me: Seat, target: Target, starterOf: StarterOf): ChangeRefusal | null
}

export type StarterOf = (id: string) => string | null

export type ChangeRefusal = 'self' | 'notBelow'

const changesBelow =
  (below: (me: Seat, target: Target, starterOf: StarterOf) => boolean) =>
  (me: Seat, target: Target, starterOf: StarterOf): ChangeRefusal | null =>
    target.id === me.id ? 'self' : below(me, target, starterOf) ? null : 'notBelow'

const EVERY_TOOL = { mail: 'all', sessions: 'all', miniapp: 'all' } as const

export const ROLES: Record<RoleName, Role> = {
  assistant: {
    tools: { ...EVERY_TOOL, centralu: 'all' },
    reads: () => true,
    acts: () => true,
    refusesChange: changesBelow(() => true),
  },
  session: {
    tools: { ...EVERY_TOOL, sessions: ['find', 'read', 'create_sub', 'create', 'model', 'stop', 'archive', 'compact'] },
    reads: (_me, t) => !t.isAssistant,
    acts: (me, t) => t.startedBy === me.id,
    refusesChange: changesBelow((me, t, starterOf) => t.startedBy !== null && (t.startedBy === me.id || starterOf(t.startedBy) === me.id)),
  },
}

export const roleOf = (isAssistant: boolean): RoleName => (isAssistant ? 'assistant' : 'session')

export type SessionRows = { here(): readonly Target[]; remote?(): readonly Target[]; archived(prefix: string): readonly Target[] }

export const liveRows = (rows: SessionRows): Target[] => [...rows.here(), ...(rows.remote?.() ?? [])]

export function starterIn(rows: SessionRows): StarterOf {
  const live = liveRows(rows)
  return (id) => (live.find((r) => r.id === id) ?? rows.archived(id).find((r) => r.id === id))?.startedBy ?? null
}

export function changeRefusalIn(rows: SessionRows, callerId: string, targetId: string): ChangeRefusal | null {
  if (callerId === targetId) return 'self'
  const me = rows.here().find((r) => r.id === callerId)
  const target = liveRows(rows).find((r) => r.id === targetId)
  if (!me || !target) return 'notBelow'
  return ROLES[roleOf(me.isAssistant)].refusesChange({ id: me.id, projectId: null }, target, starterIn(rows))
}

export function shownActions<A extends { name: string }>(role: RoleName, tool: CentraluToolName, actions: readonly A[]): A[] {
  const shown = ROLES[role].tools[tool]
  if (!shown) return []
  return shown === 'all' ? [...actions] : actions.filter((a) => shown.includes(a.name))
}
