import type {
  QuestionAnswer,
  StoredMessage,
} from '@cc/protocol/client'
import type { ChatAttachment, ChatItem } from '../transcript.js'

export type AnswerOutcome = 'sent' | 'unsure' | 'failed'

export type Draft = { text: string; attachments: ChatAttachment[] }
export type OwnDraft = Draft & { called?: { back: number; text: string } }
export const EMPTY_DRAFT: OwnDraft = { text: '', attachments: [] }

export type KeptDraft = { sessionId: string; name: string | null; text: string }

export type SubagentSteps = { open: boolean; rows: StoredMessage[]; more: boolean; loading: boolean; error: string | null; trashed?: number }

export type HistoryGap = { after: number; before: number }
export type Stretch = { from: number; to: number }
export type MissingPlace = 'top' | 'gap'
export type LoadFailure = { reason: string | null; raw: string }

export type ConversationSlice = {
  chat: Record<string, ChatItem[]>
  drafts: Record<string, OwnDraft>
  keptDrafts: KeptDraft[]
  stickToBottom: Record<string, boolean>
  scrollAnchor: Record<string, { seq: number; offset: number }>
  workingSince: Record<string, number>
  stopping: Record<string, { turn: number | undefined; failed?: string }>
  heardAside: Record<string, ChatItem>
  held: Record<string, readonly Stretch[]>
  history: Record<string, { loading: boolean }>
  filling: Record<string, LoadFailure | null>
  askBefore: Record<string, { beforeSeq: number; row: ChatItem | null }>
  subagentSteps: Record<string, Record<string, SubagentSteps>>
  foldOpen: Record<string, Record<string, true>>
  setFoldOpen(sessionId: string, keys: readonly string[], open: boolean): void
  toggleSubagentSteps(sessionId: string, callId: string): void
  loadMoreSubagentSteps(sessionId: string, callId: string): Promise<void>
  trashSubagentSteps(sessionId: string): Promise<string | null>
  restoreSubagentSteps(sessionId: string): Promise<string | null>
  approvalsInFlight: Record<string, true>
  uploading: Record<string, number>
  settingsMenuRequest: { sessionId: string; at: number } | null
  composerFocusFor: { sessionId: string; caret?: number } | null
  loadHistory(sessionId: string, opts?: { rowsChanged?: boolean }): Promise<void>
  loadHistoryAt(sessionId: string, seq: number): Promise<void>
  loadOlder(sessionId: string, gapEdge?: keyof HistoryGap): Promise<void>
  keepFilled(sessionId: string, place: MissingPlace, load: () => Promise<void>): () => void
  loadAskBefore(sessionId: string, beforeSeq: number): Promise<void>
  askComposerFocus(sessionId: string | null, caret?: number): void
  requestSettingsMenu(sessionId: string): void
  setDraft: (sessionId: string, draft: OwnDraft) => void
  dismissKeptDraft(sessionId: string): void
  setStickToBottom(sessionId: string, sticking: boolean): void
  setScrollAnchor(sessionId: string, anchor: { seq: number; offset: number } | null): void
  send(sessionId: string, text: string, attachments?: ChatAttachment[]): Promise<void>
  attachFile: (sessionId: string, file: File, countedBy?: string) => Promise<ChatAttachment | null>
  respondApproval(sessionId: string, requestId: string, decision: 'allow' | 'deny'): Promise<void>
  answerQuestion(sessionId: string, requestId: string, answers: QuestionAnswer[]): Promise<AnswerOutcome>
  interrupt(sessionId: string): Promise<void>
  stopBackgroundTask(sessionId: string, taskId: string): Promise<void>
  clearBackgroundTasks(sessionId: string): Promise<void>
}
