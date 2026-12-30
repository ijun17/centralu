import type { PendingProposal } from '@cc/core'
import type {
  ToolName,
} from '@cc/protocol/client'

export type AssistantSlice = {
  mcpProposals: { name: string; command: string; args: string[]; why?: string; at?: number }[]
  refreshMcpProposals(first?: boolean): Promise<void>
  skillProposals: { name: string; content: string; why?: string; at?: number }[]
  refreshSkillProposals(first?: boolean): Promise<void>
  resolveProposal(proposal: Pick<PendingProposal, 'kind' | 'name'>, approve: boolean): Promise<void>
  assistantId: string | null
  assistantWaking: boolean
  introSeen: boolean
  openAssistant(): Promise<void>
  askAssistant(text: string): Promise<boolean>
  assistantTool: ToolName | null
  completeIntro(tool: ToolName): Promise<void>
  chooseAssistantTool: (tool: ToolName) => Promise<boolean>
}
