import type { CentraluTools } from '../adapters/contract.js'
import type { ToolOutput } from '../apps/contract.js'
import { roleOf } from '../tools/roles.js'
import { runTool } from '../tools/runner.js'
import type { SessionDirectory, SessionRow } from '../tools/session-ref.js'
import type { MailOps } from './session-mail.js'

/** A session as a test's table holds it */
export type ToolSession = { id: string; name: string; projectId: string | null; askedBy?: string | null; assistant?: boolean }

/**
 * The real `mail` tool (tools/mail-tool.ts) for a host a test wires without a manager: each session's mailbox from the host's hooks, and the
 * sessions a call names read from the test's table
 */
export function mailToolOver(sessions: () => readonly ToolSession[], mailbox: (sessionId: string) => MailOps | undefined) {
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
    const ops = { mailbox: () => mailbox(sessionId) } as unknown as CentraluTools
    return runTool({ sessionId, role: roleOf(me?.assistant === true), me: { id: sessionId, projectId: me?.projectId ?? null }, ops, dir, guide: () => ({ assistant: [], session: [] }), building: () => null }, 'mail', { action, args })
  }
}

/**
 * A call written in the mail tool's arguments before #2633 (`thread`, `kind: "note"`, `inbox`), as the tool takes it now: for the link tests
 * that step 8 of #2633 rewrites with the remote mailbox. A send needs a reply unless it was a note
 */
export function mailInput(args: Record<string, unknown>): { action: string; args: Record<string, unknown> } {
  const { action, thread, kind, urgent: _urgent, cite: _cite, subject: _subject, ...rest } = args
  const a = typeof action === 'string' ? action : ''
  if (a === 'inbox') return { action: 'find', args: {} }
  const out: Record<string, unknown> = { ...rest, ...(typeof thread === 'string' ? { mailId: thread } : {}) }
  if (a === 'send') out.needsReply = kind !== 'note'
  return { action: a, args: out }
}
