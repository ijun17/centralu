import type { AttachRefused } from '../miniapps/port.js'
import type { AgentDifficulty, Interruption, MachineInfo, SessionInfo, WorktreeChoice } from '@cc/protocol'
import type { SessionAppTools, SessionToolCalls } from '../adapters/contract.js'
import type { SessionArchive } from './archive/port.js'
import type { SessionAssistant } from './assistant/port.js'
import type { HookPart } from './hooks.js'
export type { MiniappHookPort, HookPort } from './hooks.js'
import type { FolderEnd, WorktreeStatus } from './worktree/port.js'
import type { SessionCards } from './cards/port.js'
import type { SessionHandoff } from './handoff/port.js'
import type { LevelsAllowed } from './levels.js'
import type { LinkedProject } from './remote/port.js'
import type { SessionCore } from './session-core.js'
import type { RoleName } from '../adapters/contract/tool-contract.js'
import type { AcrossFact } from '../kernel/across-fact.js'
import type { ListedSession, ProjectRow, SessionDirectory } from '../kernel/session-ref.js'
import type { CompactOutcome } from './context/port.js'
import type { TurnProgress } from './transcript-view.js'
import type { Started } from './start-facts.js'
import type { OrchestratedSession, RecallMatch } from '../kernel/linked-sessions.js'

export type ChildRunResult =
  | ({
      ok: true
      sessionId: string
      sessionName: string
      tool: string
      notice?: string
      taskMail?: string
    } & (
      | { state: 'done'; answer: string; readable: string[]; outside: string[]; cleanUp?: boolean }
      | { state: 'working'; progress?: TurnProgress }
      | { state: 'at_rest'; answer: string; sessionState: string; interruption?: Interruption; cleanUp?: boolean }
      | { state: 'stopped' }
      | { state: 'deleted'; branch?: undefined; setAside?: undefined; warning?: undefined; note?: undefined }
      | { state: 'deleted'; branch: string; warning?: string; note?: string; setAside: { changedFiles: number; commits: number } }
    ))
  | { ok: false; error: string }

export type SessionReads = {
  listSessions(opts?: { project?: string }): Promise<OrchestratedSession[]>
  readSession(
    sessionId: string,
    limit?: number,
    opts?: {
      around?: number
      tools?: boolean | 'none' | 'titles' | 'full'
      maxChars?: number
      before?: number
      from?: number
    },
  ): Promise<{
    ok: boolean
    error?: string
    lines?: string[]
    state?: string
    untrusted?: boolean
    predecessor?: string
    name?: string
  }>
  recall(
    query: string,
    limit?: number,
  ): Promise<{
    hits: RecallMatch[]
    notSearched?: AcrossFact[]
  }>
}


export type StagedRemoval = { commit: () => Promise<void>; abort: () => Promise<void> }

export type StartOpts = { task: string; project?: string; worktree?: boolean; tool?: string; model?: string; effort?: string; difficulty?: AgentDifficulty; machine?: string; name?: string; lsp?: boolean }

export type AskedStart = { startTexts?: HookPart[] }

export type SessionRead = Awaited<ReturnType<SessionReads['readSession']>> & { said?: AcrossFact }

export type SessionReadOpts = { turns?: number; before?: number; around?: number; from?: number; full?: boolean }

export type StartOutcome =
  | ({ state: 'started' } & Started)
  | { state: 'refused'; text: string; like?: string[] }

export type ArchiveHere = { state: 'done'; worktree?: FolderEnd } | { state: 'refused'; text: string } | { state: 'starred' }
export type ArchiveOutcome =
  | ArchiveHere
  | { state: 'refused'; said: AcrossFact }

export type ActOutcome = Exclude<ArchiveOutcome, { state: 'done' }> | { state: 'done'; session: { id: string; name: string }; worktree?: FolderEnd }

export type ActRefused = Extract<ActOutcome, { state: 'refused' }>

export type StartPlace = { here: { id: string; name: string } | null; there?: LinkedProject }

export type Sidebar = { projects: ProjectRow[]; sessions: ListedSession[] }

export type SettingsChange = { model?: string | null; effort?: string | null; verbosity?: string | null; serviceTier?: string | null }
export type SettingsHand = 'person' | AgentHand
export type AgentHand = 'assistant' | { session: string }
export type SettingsChanged = { ok: boolean; error?: string; deferred?: boolean; said?: AcrossFact }

export type SessionsImpl = Pick<SessionsPort, 'read' | 'stop' | 'archive' | 'archiveLosses' | 'updateSettings' | 'worktreeStatus'> & {
  sidebar(): Promise<Sidebar>
  recall(caller: string, text: string, limit?: number): Promise<{ lists: RecallMatch[][]; notSearched?: AcrossFact[] }>
  start(caller: string, opts: StartOpts & AskedStart, place: StartPlace): Promise<StartOutcome>
}

export type SessionsPort = {
  directory: SessionDirectory
  recall(caller: string, text: string, limit?: number): Promise<{ hits: RecallMatch[]; notSearched?: AcrossFact[] }>
  read(caller: string, sessionId: string, opts: SessionReadOpts): Promise<SessionRead>
  start(caller: string, opts: StartOpts): Promise<StartOutcome>
  callerRefusal(caller: string): string | null
  stop(caller: string, sessionId: string): Promise<ActOutcome>
  archive(caller: string, sessionId: string, worktree?: WorktreeChoice): Promise<ActOutcome>
  archiveLosses(sessionId: string): Promise<string[] | ActRefused>
  worktreeStatus(sessionId: string): Promise<WorktreeStatus | null | ActRefused>
  compact(caller: string, focus?: string, then?: string): CompactOutcome
  updateSettings(sessionId: string, s: SettingsChange, hand: AgentHand): Promise<SettingsChanged>
}

export type AppsFound =
  | { ok: true; apps: { ref: string; name: string; project: string | null; machine?: string; description: string; tools: string[] | null }[]; away?: { name: string; why: string }[] }
  | { ok: false; error: string }

export type AppChecked = {
  app: string
  restarted: boolean
  findings: { level: 'problem' | 'warning'; where: string; message: string }[]
  notes: string[]
}

export type AppsPort = {
  live(caller: string): SessionAppTools | null
  find(caller: string, words?: readonly string[]): Promise<AppsFound>
  reach(caller: string, app: string): Promise<{ ok: true; server: string } | AttachRefused>
  check(caller: string, app?: string): Promise<{ ok: true; checked: AppChecked } | { ok: false; text: string; notEditable?: true }>
}

export type ToolsHost = Pick<SessionCore, 'meta' | 'rowOf'> & { machineList(): MachineInfo[] }

export type ToolsOwn = {
  readonly archive: Pick<SessionArchive, 'housekeepingFlow' | 'trashFlow'>
  readonly assistantSlot: Pick<SessionAssistant, 'proposals'>
  readonly cards: Pick<SessionCards, 'hostCards'>
  readonly handoffs: Pick<SessionHandoff, 'handoffSession'>
  readonly levelsAllowed: LevelsAllowed
}

export type AgentTools = {
  roleOf(sessionId: string): RoleName | null
  roleOfRow(m: Pick<SessionInfo, 'kind'>): RoleName
  calls(m: Pick<SessionInfo, 'id' | 'kind'> & Partial<Pick<SessionInfo, 'level' | 'appId' | 'askedBy'>>): SessionToolCalls
  roleText(m: Pick<SessionInfo, 'kind'>, parts: { skills: () => readonly { name: string; content: string }[]; past: string }): string | undefined
}
