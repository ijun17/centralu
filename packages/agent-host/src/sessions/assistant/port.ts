import type { AssistantProposals } from './assistant-proposals.js'
import type { AssistantSlot, AssistantSlotHost, AssistantSlotOwn } from './assistant-slot.js'
import type { SessionsModules } from '../other-modules.js'

export type { AssistantSeatHost } from './assistant-seat.js'
export type { AssistantSlotHost } from './assistant-slot.js'
export type { ProposalAnswer, ProposalRefused } from './assistant-proposals.js'

export type SessionAssistant = Pick<
  AssistantSlot,
  | 'assistant'
  | 'assistantPeek'
  | 'configureAssistant'
  | 'renameFromOldName'
  | 'roleFollows'
  | 'runCentraluTool'
  | 'target'
  | 'mcpProposals'
  | 'resolveMcpProposal'
  | 'skillProposals'
  | 'resolveSkillProposal'
  | 'assistantSkills'
  | 'deleteAssistantSkill'
> & {
  readonly proposals: Pick<AssistantProposals, 'proposeMcpServer' | 'proposeSkill' | 'assistantSkills' | 'migrateApprovedMcpServers'>
}

export type AssistantDeps = { readonly host: AssistantSlotHost; readonly own: () => AssistantSlotOwn; readonly modules: () => SessionsModules }
