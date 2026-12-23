import { declare, ack, type Declaration } from '../../rpc/declare.js'
import type { SessionTools } from '../../tools/session-tools.js'
import type { SessionTable } from '../session-core.js'
import type { SessionAssistant } from './port.js'
import { HUB, INTERNAL } from '../../links/routes.js'
import { rpcError } from '../../kernel/rpc-error.js'
import { servedTools } from '../../tools/runner.js'

type AssistantContext = {
  readonly assistantSlot: Pick<
    SessionAssistant,
    | 'mcpProposals' | 'resolveMcpProposal' | 'skillProposals' | 'resolveSkillProposal' | 'assistantSkills' | 'deleteAssistantSkill' | 'assistantPeek'
    | 'configureAssistant' | 'assistant' | 'runCentraluTool'
  >
  readonly table: Pick<SessionTable, 'rowOf'>
  readonly tools: Pick<SessionTools, 'roleOfRow' | 'standingOf'>
}

const sessionToolSchemas = ({ table, tools }: AssistantContext, sessionId: string | undefined) => {
  const m = sessionId ? table.rowOf(sessionId) : null
  return m ? servedTools(tools.roleOfRow(m), tools.standingOf(m)).map(({ name, description, inputSchema }) => ({ name, description, inputSchema })) : []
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
