import type { ToolOutput } from '../adapters/contract/tool-contract.js'
import { roleOf } from '../tools/roles.js'
import { runTool } from '../tools/runner.js'
import type { SessionDirectory, SessionRow } from '../kernel/session-ref.js'
import type { MailPort } from './port.js'
import { bodyRefusal } from './rules.js'
import { TOOL_APPS } from '../apps/apps.test-helpers.js'
import { osOf } from '../machines/machines.test-helpers.js'
import { TOOL_USAGE } from '../usage/usage.test-helpers.js'
import type { SessionsPort } from '../sessions/port.js'

/** A session as a test's table holds it */
export type ToolSession = { id: string; name: string; projectId: string | null; askedBy?: string | null; assistant?: boolean }

/**
 * The real `mail` tool (tools/mail-tool.ts) for a host a test wires without the sessions module: the host's mail port, and the
 * sessions a call names read from the test's table
 */
export function mailToolOver(sessions: () => readonly ToolSession[], mail: MailPort | null) {
  const rows = (): SessionRow[] => sessions().map((s) => ({ id: s.id, name: s.name, project: s.projectId, state: 'idle', isAssistant: s.assistant === true, startedBy: s.askedBy ?? null }))
  const dir: SessionDirectory = {
    here: rows,
    archived: () => [],
    remote: () => [],
    heir: () => null,
    sidebar: async () => ({ projects: [], sessions: rows().map((s) => ({ ...s, parent: s.startedBy, lastActive: 0, starred: false })) }),
  }
  return (sessionId: string, action: string, args: Record<string, unknown> = {}): Promise<ToolOutput> => {
    const me = sessions().find((s) => s.id === sessionId)
    const none = () => Promise.reject(new Error('the mail tool reaches no session'))
    const sessionsPort: SessionsPort = { directory: dir, recall: none, read: none, start: none, callerRefusal: () => { throw new Error('the mail tool reaches no session') }, stop: none, archive: none, updateSettings: none, compact: () => ({ state: 'no_command' }) }
    const ctx = { sessionId, role: roleOf(me?.assistant === true), me: { id: sessionId, projectId: me?.projectId ?? null }, mail, bodyRefusal, machines: { list: () => [], osOf }, usage: TOOL_USAGE, updates: {} as never, proposals: {} as never, handoff: {} as never, projects: {} as never, trust: {} as never, preferences: {} as never, appUpkeep: {} as never, archive: {} as never, housekeeping: {} as never, appsModule: TOOL_APPS, sessions: sessionsPort, apps: {} as never, machineFlow: {} as never, guide: () => ({ assistant: [], session: [] }), building: () => null }
    return runTool(ctx, 'mail', { action, args })
  }
}

/**
 * A call written in the mail tool's arguments before #2633 (`thread`, `kind: "note"`, `inbox`), as the tool takes it now: for the link tests
 * that step 8 of #2633 rewrites with the remote mailbox. A send is an ask unless it was a note; a reply an answer unless it names its kind
 */
export function mailInput(args: Record<string, unknown>): { action: string; args: Record<string, unknown> } {
  const { action, thread, kind, urgent: _urgent, cite: _cite, subject: _subject, ...rest } = args
  const a = typeof action === 'string' ? action : ''
  if (a === 'inbox') return { action: 'find', args: {} }
  const out: Record<string, unknown> = { ...rest, ...(typeof thread === 'string' ? { mailId: thread } : {}) }
  if (a === 'send') out.kind = kind === 'note' ? 'note' : 'ask'
  if (a === 'reply') out.kind = typeof kind === 'string' ? kind : 'answer'
  return { action: a, args: out }
}
