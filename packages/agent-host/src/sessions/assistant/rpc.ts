import { declare, ack, type Declaration } from '../../rpc/declare.js'
import type { SessionTools } from '../../tools/session-tools.js'
import type { SessionAssistant } from './port.js'
import type { SessionTable } from '../session-core.js'
import { HUB, INTERNAL } from '../../links/routes.js'
import { rpcError } from '../../kernel/rpc-error.js'
import { servedTools } from '../../tools/runner.js'

/** The RPC methods of sessions/assistant (docs/architecture.md §2): what the limited credential may do with each, how it reaches a linked machine, and its handler */

/** What the handlers reach: the Assistant, the bridge's tool calls, and a session's role and row for the tools it is offered */
type AssistantContext = {
  readonly assistantSlot: Pick<
    SessionAssistant,
    | 'mcpProposals' | 'resolveMcpProposal' | 'skillProposals' | 'resolveSkillProposal' | 'assistantSkills' | 'deleteAssistantSkill' | 'assistantPeek'
    | 'configureAssistant' | 'assistant' | 'runCentraluTool'
  >
  readonly tools: Pick<SessionTools, 'roleOf' | 'standingOf'>
  readonly table: Pick<SessionTable, 'listSessions'>
}

/** The Centralu tools the bridge offers a session (`assistant.tools`): its role's, nothing for a session that is not here */
const sessionToolSchemas = ({ tools, table }: AssistantContext, sessionId: string | undefined) => {
  const role = sessionId ? tools.roleOf(sessionId) : null
  const m = sessionId ? table.listSessions().find((s) => s.id === sessionId) : undefined
  return role ? servedTools(role, tools.standingOf(m ?? {})).map(({ name, description, inputSchema }) => ({ name, description, inputSchema })) : []
}

export const DECLARATIONS: readonly Declaration<AssistantContext>[] = [
  declare('agents.mcpProposals', {
    rights: 'everyday',
    route: HUB,
    raw: true,
    handler: async (_p: unknown, { assistantSlot }) => ({ proposals: assistantSlot.mcpProposals() }),
  }),
  declare('agents.resolveMcpProposal', {
    rights: 'window',
    route: HUB,
    handler: async ({ name, approve }, { assistantSlot }) => {
      const r = await assistantSlot.resolveMcpProposal(name, approve)
      if (!r.ok) throw rpcError(r.error ?? 'unknown proposal')
      return { ok: true as const }
    },
  }),
  declare('agents.skillProposals', {
    rights: 'everyday',
    route: HUB,
    raw: true,
    handler: async (_p: unknown, { assistantSlot }) => ({ proposals: assistantSlot.skillProposals() }),
  }),
  declare('agents.resolveSkillProposal', {
    rights: 'window',
    route: HUB,
    handler: async ({ name, approve }, { assistantSlot }) => {
      const r = await assistantSlot.resolveSkillProposal(name, approve)
      if (!r.ok) throw rpcError(r.error ?? 'unknown proposal')
      return { ok: true as const }
    },
  }),
  declare('agents.assistantSkills', {
    rights: 'everyday',
    route: HUB,
    raw: true,
    handler: async (_p: unknown, { assistantSlot }) => ({ skills: assistantSlot.assistantSkills() }),
  }),
  declare('agents.deleteAssistantSkill', {
    rights: 'asks',
    route: HUB,
    handler: async ({ name }, { assistantSlot }) => {
      const r = await assistantSlot.deleteAssistantSkill(name)
      if (!r.ok) throw rpcError(r.error ?? 'unknown skill')
      return { ok: true as const }
    },
  }),
  declare('assistant.get', {
    rights: 'everyday',
    route: HUB,
    raw: true,
    handler: async (_p: unknown, { assistantSlot }) => assistantSlot.assistant(),
  }),
  declare('assistant.peek', {
    rights: 'everyday',
    route: HUB,
    raw: true,
    handler: async (_p: unknown, { assistantSlot }) => assistantSlot.assistantPeek(),
  }),
  declare('assistant.configure', {
    rights: 'everyday',
    route: HUB,
    handler: async (p, { assistantSlot }) => ack(assistantSlot.configureAssistant(p.tool)),
  }),
  declare('assistant.tools', {
    rights: 'bridge',
    route: INTERNAL,
    handler: async ({ sessionId }, host) => sessionToolSchemas(host, sessionId),
  }),
  declare('assistant.tool', {
    rights: 'bridge',
    route: INTERNAL,
    handler: async ({ sessionId, name, args }, { assistantSlot }) => {
      return assistantSlot.runCentraluTool(sessionId, name, args)
    },
  }),
]
