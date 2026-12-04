/*
 * The role table (docs/agent-host/tool-profiles.md "Roles"): what each kind of session is shown and may do, in one place.
 * The tool list a session is served and every permission an action checks read this table and nothing else; no check
 * anywhere is keyed on a tool's name. A future role is one more row.
 */

import type { Standing } from '../apps/contract.js'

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
  /** A start in this project: at once, or the first time for a pair of projects behind the person's consent card */
  startsIn(me: Seat, projectId: string | null): 'yes' | 'consent'
}

const EVERY_TOOL = { mail: 'all', sessions: 'all', app: 'all' } as const

export const ROLES: Record<RoleName, Role> = {
  assistant: {
    tools: { ...EVERY_TOOL, centralu: 'all' },
    reads: () => true,
    acts: () => true,
    startsIn: () => 'yes',
  },
  session: {
    tools: EVERY_TOOL,
    // The Assistant's conversation is the person's own talk with it
    reads: (_me, t) => !t.isAssistant,
    acts: (me, t) => t.startedBy === me.id,
    startsIn: (me, projectId) => (projectId === me.projectId ? 'yes' : 'consent'),
  },
}

/** Which role a session has: the Assistant's, or every other session's */
export const roleOf = (isAssistant: boolean): RoleName => (isAssistant ? 'assistant' : 'session')

/** The actions of `tool` this role is shown, out of all of them; none when it is not shown the tool */
export function shownActions<A extends { name: string }>(role: RoleName, tool: CentraluToolName, actions: readonly A[]): A[] {
  const shown = ROLES[role].tools[tool]
  if (!shown) return []
  return shown === 'all' ? [...actions] : actions.filter((a) => shown.includes(a.name))
}
