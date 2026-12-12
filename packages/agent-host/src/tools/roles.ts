/*
 * The role table (docs/agent-host/tool-profiles.md "Roles"): what each kind of session is shown and may do, in one place.
 * The tool list a session is served and every permission an action checks read this table and nothing else; no check
 * anywhere is keyed on a tool's name. A future role is one more row.
 */

import type { Standing } from '../adapters/contract/tool-contract.js'

export type { Standing }

export const TOOL_NAMES = ['mail', 'sessions', 'app', 'centralu'] as const
export type CentraluToolName = (typeof TOOL_NAMES)[number]

export const ROLE_NAMES = ['assistant', 'session'] as const
export type RoleName = (typeof ROLE_NAMES)[number]

/** A session the person started, under the default setting: what a role's cost and the app guide are measured with */
export const FIRST_LEVEL: Standing = { level: 1, levels: 2, byApp: false }

/** The session an action runs for */
export type Seat = { id: string; projectId: string | null }

/** A session an action reads or acts on, live or archived, here or on a linked machine */
export type Target = {
  id: string
  isAssistant: boolean
  /** The session that started it (its `askedBy`), which a handoff moves to the heir */
  startedBy: string | null
}

export type Role = {
  /** The tools it is shown, each with the actions it is shown or all of them; what is not shown cannot be called */
  tools: Partial<Record<CentraluToolName, readonly string[] | 'all'>>
  /** sessions read and find, conversation search, and what a report or stop notice may quote */
  reads(me: Seat, target: Target): boolean
  /** sessions stop and archive */
  acts(me: Seat, target: Target): boolean
  /**
   * sessions model: why it may not change the target's model and effort, or null when it may. `starterOf`: who started a
   * session, by id (null for the person or one not known), to look one level up
   */
  refusesChange(me: Seat, target: Target, starterOf: StarterOf): ChangeRefusal | null
}

export type StarterOf = (id: string) => string | null

/** Why a session's model and effort are not the caller's to change: its own, or not below it */
export type ChangeRefusal = 'self' | 'notBelow'

/** A session never changes its own model or effort, in either role (owner 2026-12-11, #2749); `below`: whose else the role changes */
const changesBelow =
  (below: (me: Seat, target: Target, starterOf: StarterOf) => boolean) =>
  (me: Seat, target: Target, starterOf: StarterOf): ChangeRefusal | null =>
    target.id === me.id ? 'self' : below(me, target, starterOf) ? null : 'notBelow'

const EVERY_TOOL = { mail: 'all', sessions: 'all', app: 'all' } as const

export const ROLES: Record<RoleName, Role> = {
  assistant: {
    tools: { ...EVERY_TOOL, centralu: 'all' },
    reads: () => true,
    acts: () => true,
    refusesChange: changesBelow(() => true),
  },
  session: {
    // A session in another project is the Assistant's to create (owner 2026-12-11, #2677); create_sub is every session's
    tools: { ...EVERY_TOOL, sessions: ['find', 'read', 'create_sub', 'model', 'stop', 'archive', 'compact'] },
    // The Assistant's conversation is the person's own talk with it
    reads: (_me, t) => !t.isAssistant,
    acts: (me, t) => t.startedBy === me.id,
    // Its parent or its parent's parent (owner 2026-12-11, #2749); a link not known ends the chain
    refusesChange: changesBelow((me, t, starterOf) => t.startedBy !== null && (t.startedBy === me.id || starterOf(t.startedBy) === me.id)),
  },
}

/** Which role a session has: the Assistant's, or every other session's */
export const roleOf = (isAssistant: boolean): RoleName => (isAssistant ? 'assistant' : 'session')

/** Sessions by id as a directory lists them: live here, on linked machines, and archived (`archived` by id prefix) */
export type SessionRows = { here(): readonly Target[]; remote?(): readonly Target[]; archived(prefix: string): readonly Target[] }

/** Who started a session, by id: the chain runs through archived sessions too, as one archived in the middle leaves its starter above its child */
export function starterIn(rows: SessionRows): StarterOf {
  const live = [...rows.here(), ...(rows.remote?.() ?? [])]
  return (id) => (live.find((r) => r.id === id) ?? rows.archived(id).find((r) => r.id === id))?.startedBy ?? null
}

/**
 * Whether the session `callerId` may change how `targetId` runs (model, effort, service tier, its tool), by the role table: the
 * one rule the `sessions model` tool and the settings RPCs a session's credential calls both keep. A session not found is not below
 */
export function changeRefusalIn(rows: SessionRows, callerId: string, targetId: string): ChangeRefusal | null {
  if (callerId === targetId) return 'self'
  const me = rows.here().find((r) => r.id === callerId)
  const target = [...rows.here(), ...(rows.remote?.() ?? [])].find((r) => r.id === targetId)
  if (!me || !target) return 'notBelow'
  return ROLES[roleOf(me.isAssistant)].refusesChange({ id: me.id, projectId: null }, target, starterIn(rows))
}

/** The actions of `tool` this role is shown, out of all of them; none when it is not shown the tool */
export function shownActions<A extends { name: string }>(role: RoleName, tool: CentraluToolName, actions: readonly A[]): A[] {
  const shown = ROLES[role].tools[tool]
  if (!shown) return []
  return shown === 'all' ? [...actions] : actions.filter((a) => shown.includes(a.name))
}
