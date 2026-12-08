import type { MachineInfo } from '@cc/protocol'
import type { CentraluTools } from '../adapters/contract.js'
import type { MailPort } from '../mail/port.js'
import { bodyRefusal } from '../mail/mail.test-helpers.js'
import { TOOL_APPS } from '../apps/apps.test-helpers.js'
import { osOf } from '../machines/machines.test-helpers.js'
import { TOOL_USAGE } from '../usage/usage.test-helpers.js'
import type { AppsPort, SessionsPort } from '../sessions/port.js'
import type { ToolContext } from './context.js'
import { roleOf } from './roles.js'
import type { SessionDirectory, SessionRow } from '../kernel/session-ref.js'

/*
 * A small world for the tools' own tests: sessions as the directory holds them and operations that record what they were
 * asked. An operation the test did not give fails the test when called, so "nothing ran" is checked, not assumed.
 */

export const ASSISTANT = 'a0000000-0000-4000-8000-000000000001'
export const PARENT = 'b1000000-0000-4000-8000-000000000002'
export const CHILD = 'c2000000-0000-4000-8000-000000000003'
export const SIBLING = 'c3000000-0000-4000-8000-000000000004'
export const OTHER = 'd4000000-0000-4000-8000-000000000005'
export const ARCHIVED = 'e5000000-0000-4000-8000-000000000006'
export const HEIR = 'f6000000-0000-4000-8000-000000000007'

const row = (id: string, name: string, o: Partial<SessionRow> = {}): SessionRow => ({ id, name, project: 'p1', state: 'idle', isAssistant: false, startedBy: null, ...o })

/** The Assistant; a parent with two children; another session of the same name as a child; an archived one handed off to its heir */
export function world(o: { remote?: SessionRow[]; starred?: readonly string[]; more?: readonly SessionRow[] } = {}) {
  const here = [
    row(ASSISTANT, 'Assistant', { isAssistant: true, project: null }),
    row(PARENT, 'parent'),
    row(CHILD, 'fix tests', { startedBy: PARENT, state: 'working' }),
    row(SIBLING, 'docs', { startedBy: PARENT }),
    row(OTHER, 'fix tests', { project: 'p2' }),
    row(HEIR, 'release notes'),
    ...(o.more ?? []),
  ].map((s) => (o.starred?.includes(s.id) ? { ...s, starred: true } : s))
  const archived = [row(ARCHIVED, 'release notes', { archived: true })]
  const dir: SessionDirectory = {
    here: () => here,
    archived: (prefix) => archived.filter((s) => s.id.startsWith(prefix)),
    remote: () => o.remote ?? [],
    heir: (id) => (id === ARCHIVED ? HEIR : null),
    sidebar: async () => ({
      projects: [
        { id: 'p1', name: 'web-shop', machine: null, machineId: null, trusted: true },
        { id: 'p2', name: 'notes', machine: null, machineId: null, trusted: true },
      ],
      sessions: here.map((s, at) => ({ ...s, parent: s.startedBy, lastActive: at, starred: s.starred === true })),
    }),
  }
  return { here, archived, dir }
}

export type Calls = { name: string; args: unknown[] }[]

/** The operations given, each recording its calls in `calls`; any other one throws */
export function ops(given: Partial<Record<keyof CentraluTools, (...a: never[]) => unknown>>, calls: Calls): CentraluTools {
  return recorded<CentraluTools>(given, calls)
}

/** A port whose given calls record into `calls`; any other call throws */
export function recorded<T extends object>(given: Partial<Record<keyof T, (...a: never[]) => unknown>>, calls: Calls): T {
  return new Proxy({} as T, {
    get(_t, key) {
      if (typeof key !== 'string') return undefined
      const f = (given as Record<string, ((...a: unknown[]) => unknown) | undefined>)[key]
      if (!f) return (...args: unknown[]) => {
        throw new Error(`unexpected call: ${key}(${JSON.stringify(args)})`)
      }
      return (...args: unknown[]) => {
        calls.push({ name: key, args })
        return f(...(args as never[]))
      }
    },
    has: (_t, key) => typeof key === 'string' && key in given,
  })
}

/** The ports a call runs on: the world's directory, and what each test gives; anything else throws when called */
export type GivenPorts = {
  ops?: CentraluTools
  sessions?: Partial<Record<Exclude<keyof SessionsPort, 'directory'>, (...a: never[]) => unknown>>
  mail?: MailPort | null
  apps?: Partial<Record<keyof AppsPort, (...a: never[]) => unknown>>
  usage?: Pick<ToolContext['usage'], 'historyFor'>
  updates?: ToolContext['updates']
  proposals?: ToolContext['proposals']
  machines?: MachineInfo[]
  handoff?: ToolContext['handoff']
  projects?: ToolContext['projects']
}

/** A call's context for `sessionId`, its role read from the world's row */
export function contextFor(sessionId: string, w: ReturnType<typeof world>, given: GivenPorts, calls: Calls = [], projectId: string | null = 'p1'): ToolContext {
  const me = w.here.find((s) => s.id === sessionId)
  const sessions = recorded<SessionsPort>(given.sessions ?? {}, calls)
  return {
    sessionId,
    role: roleOf(me?.isAssistant === true),
    me: { id: sessionId, projectId },
    mail: given.mail ?? null,
    bodyRefusal,
    machines: { list: () => given.machines ?? [], osOf },
    usage: { ...TOOL_USAGE, ...given.usage },
    updates: given.updates ?? recorded<ToolContext['updates']>({}, calls),
    proposals: given.proposals ?? recorded<ToolContext['proposals']>({}, calls),
    handoff: given.handoff ?? recorded<ToolContext['handoff']>({}, calls),
    projects: given.projects ?? recorded<ToolContext['projects']>({}, calls),
    trust: recorded<ToolContext['trust']>({}, calls),
    preferences: recorded<ToolContext['preferences']>({}, calls),
    appUpkeep: recorded<ToolContext['appUpkeep']>({}, calls),
    archive: recorded<ToolContext['archive']>({}, calls),
    housekeeping: recorded<ToolContext['housekeeping']>({}, calls),
    appsModule: TOOL_APPS,
    sessions: { ...sessionsOf(sessions), directory: w.dir },
    apps: recorded<AppsPort>(given.apps ?? {}, calls),
    ops: given.ops ?? recorded<CentraluTools>({}, calls),
    guide: () => ({ assistant: [], session: [] }),
  }
}

/** A recorded sessions port as an object its directory can be set on */
const sessionsOf = (p: SessionsPort): SessionsPort => ({
  directory: p.directory,
  recall: (...a) => p.recall(...a),
  read: (...a) => p.read(...a),
  start: (...a) => p.start(...a),
  stop: (...a) => p.stop(...a),
  archive: (...a) => p.archive(...a),
  updateSettings: (...a) => p.updateSettings(...a),
  compact: (...a) => p.compact(...a),
})
