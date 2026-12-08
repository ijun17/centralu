import type { AssistantProposals } from './assistant-proposals.js'
import type { AssistantSlot, AssistantSlotHost } from './assistant-slot.js'

export type { AssistantSeatHost, SeatTexts } from './assistant-seat.js'
export type { AssistantSlotHost } from './assistant-slot.js'
export type { McpProposal, ProposalAnswer, ProposalRefused, Skill } from './assistant-proposals.js'

/** The app's one Assistant (docs/architecture.md §2), as the other modules take it from `wire()` */
export type SessionAssistant = Pick<
  AssistantSlot,
  | 'assistant'
  | 'assistantPeek'
  | 'configureAssistant'
  | 'renameFromOldName'
  | 'runCentraluTool'
  | 'centraluToolsFor'
  | 'target'
  | 'mcpProposals'
  | 'resolveMcpProposal'
  | 'skillProposals'
  | 'resolveSkillProposal'
  | 'assistantSkills'
  | 'deleteAssistantSkill'
> & {
  /** Its proposals as the seat's tools make them, the role text reads the approved skills and a start moves old approved servers */
  readonly proposals: Pick<AssistantProposals, 'proposeMcpServer' | 'proposeSkill' | 'assistantSkills' | 'migrateApprovedMcpServers'>
}

/** What the module is built from: the session manager's members it reaches, read when used */
export type AssistantDeps = { readonly host: AssistantSlotHost }
