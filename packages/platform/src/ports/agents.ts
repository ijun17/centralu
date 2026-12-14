import type {
  UsageHistory,
  UsageHistoryBy,
  AdapterCapabilities,
  ApprovalDecision,
  ApprovalScope,
  Attachment,
  CreateSessionParams,
  CommandInfo,
  ExternalSession,
  UpdateSettingsParams,
  UpdateSettingsResult,
  GridPanel,
  NormalizedEvent,
  SessionInfo,
  StoredMessage,
  MessageImage,
  UsageSnapshot,
  CacheStats,
  ToolName,
  ToolSetup,
  ToolStatus,
  ModelOption,
  QuestionAnswer,
  AgentVersions,
  SleepPolicy,
} from '@cc/protocol/client'

export type UsageAnswer = {
  supported: boolean
  reason?: string
  notReported?: boolean
  provisional?: boolean
  usage: UsageSnapshot | null
  cache?: CacheStats
  sameAccountAsHub?: boolean
}
import type { Unsubscribe, ConnectionState, MachineRef } from './common.js'

export interface AgentPort {
  createSession(params: CreateSessionParams): Promise<SessionInfo>
  send(sessionId: string, text: string, attachments?: Attachment[]): Promise<void>
  saveAttachment(sessionId: string, name: string, mime: string, dataBase64: string): Promise<Attachment>
  respondApproval(
    sessionId: string,
    requestId: string,
    decision: ApprovalDecision,
    scope?: ApprovalScope,
    matcher?: string,
  ): Promise<void>
  answerQuestion(sessionId: string, requestId: string, answers: QuestionAnswer[]): Promise<void>
  interrupt(sessionId: string): Promise<void>
  stopBackgroundTask(sessionId: string, taskId: string): Promise<void>
  clearBackgroundTasks(sessionId: string): Promise<void>
  reorderSessions(projectId: string, orderedIds: string[]): Promise<SessionInfo[]>
  assistant(): Promise<SessionInfo>
  assistantPeek(): Promise<SessionInfo | null>
  configureAssistant(tool: ToolName): Promise<void>
  resetAssistant(): Promise<SessionInfo>
  grid(): Promise<GridPanel[]>
  setGridView(panels: GridPanel[]): Promise<GridPanel[]>
  models(tool: ToolName, machine?: MachineRef): Promise<{ supported: boolean; reason?: string; models: ModelOption[] }>
  restartSession(sessionId: string): Promise<{ session: SessionInfo; resumed: boolean; reason?: string }>
  deleteSession(sessionId: string, deleteWorktree?: boolean, deleteExternal?: boolean): Promise<void>
  archiveIfAtRest(sessionId: string, deleteExternal?: boolean): Promise<{ archived: true } | { archived: false; asks: string[] }>
  archiveLosses(sessionId: string): Promise<string[]>
  autoCompact(sessionId: string): Promise<{ controlled: boolean; share: number; tokens: number | null }>
  worktreeStatus(
    sessionId: string,
  ): Promise<{ path: string; branch: string; dirty: boolean; changedFiles: number; more?: boolean; unknown?: boolean } | null>
  exportHandoffRecord(sessionId: string, toTool?: ToolName): Promise<{ text: string; path: string }>
  handoff(sessionId: string, opts: { tool: ToolName; deleteOld: boolean }): Promise<{ heir: SessionInfo }>
  mcpProposals(): Promise<{ proposals: { name: string; command: string; args: string[]; why?: string }[] }>
  resolveMcpProposal(name: string, approve: boolean): Promise<void>
  skillProposals(): Promise<{ proposals: { name: string; content: string; why?: string }[] }>
  resolveSkillProposal(name: string, approve: boolean): Promise<void>
  assistantSkills(): Promise<{ skills: { name: string; content: string }[] }>
  deleteAssistantSkill(name: string): Promise<void>
  listExternalSessions(
    projectId: string,
    tool: ToolName,
    limit?: number,
  ): Promise<{ supported: boolean; reason?: string; sessions: ExternalSession[] }>
  resumeSession(
    sessionId: string,
  ): Promise<{ session: SessionInfo; resumed: boolean; reason?: string; lockedElsewhere?: boolean }>
  switchTool(sessionId: string, tool: ToolName): Promise<SessionInfo>
  updateSettings(sessionId: string, settings: Omit<UpdateSettingsParams, 'sessionId'>): Promise<UpdateSettingsResult>
  rename(sessionId: string, name: string): Promise<void>
  setStarred(sessionId: string, starred: boolean): Promise<void>
  markRead(sessionId: string, seq: number): Promise<void>
  clearError(sessionId: string, seq: number): Promise<{ cleared: boolean; newer: boolean }>
  stopContinue(sessionId: string): Promise<{ stopped: boolean }>
  listSessions(): Promise<SessionInfo[]>
  loadMessages(sessionId: string, limit?: number, beforeSeq?: number, role?: StoredMessage['role']): Promise<StoredMessage[]>
  loadSubagentMessages(sessionId: string, parentCallId: string, afterSeq?: number, limit?: number): Promise<StoredMessage[]>
  subagentTrashed(sessionId: string, parentCallId: string): Promise<{ steps: number }>
  messageImage(sessionId: string, path: string): Promise<MessageImage>
  capabilities(tool: ToolName, machine?: MachineRef): Promise<AdapterCapabilities>
  commands(sessionId: string): Promise<{ ready: boolean; commands: CommandInfo[] }>
  usage(tool: ToolName, machine?: MachineRef, opts?: { settle?: boolean; poll?: boolean }): Promise<UsageAnswer>
  usageHistory(
    range: { from: string; to: string; groupBy: 'day' | 'hour'; by: UsageHistoryBy; tool?: ToolName },
    machine?: MachineRef,
  ): Promise<UsageHistory>
  detect(machine?: MachineRef): Promise<ToolStatus[]>
  installTool(tool: ToolName, machine?: MachineRef): Promise<ToolSetup>
  cancelInstallTool(tool: ToolName, machine?: MachineRef): Promise<ToolSetup>
  signInTool(tool: ToolName): Promise<ToolSetup>
  cancelSignInTool(tool: ToolName): Promise<ToolSetup>
  versions(force?: boolean, machine?: MachineRef): Promise<AgentVersions>
  setAutoApplyVersions(enabled: boolean, machine?: MachineRef): Promise<AgentVersions>
  applyVersions(machine?: MachineRef): Promise<{ restarted: string[]; busy: string[] }>
  sleepPolicy(): Promise<SleepPolicy>
  setSleepPolicy(afterMinutes: number | null): Promise<SleepPolicy>
  subscribe(handler: (event: NormalizedEvent, id?: string) => void): Unsubscribe
  onConnectionChange(handler: (state: ConnectionState) => void): Unsubscribe
}
