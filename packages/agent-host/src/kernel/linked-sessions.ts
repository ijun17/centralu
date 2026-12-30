import type { CardFacts, GitSource, Interruption, RpcResult, SessionInfo, ToolName, WorktreeChoice } from '@cc/protocol'
import type { AcrossFact } from './across-fact.js'

export type OrchestratedSession = {
  sessionId: string
  name: string
  project: string
  state: string
  merged?: boolean
  pr?: { number: number; state: string }
  tool: ToolName | (string & {})
  preview: string
  lastActive?: string
  machine?: string
  interruption?: Interruption
  waitingOn?: 'question'
}

export type RecallHit = {
  sessionId: string
  session: string
  project: string
  snippet: string
  seq: number
  at?: string
  machine?: string
  predecessor?: true
}

export type RecallMatch = Pick<RecallHit, 'sessionId' | 'seq'> & { read(): RecallHit }

export type ProjectNeed = {
  ref?: string
  machineId?: string
  anyDown?: boolean
  prior?: ProjectLookup
}

type ProjectLookup = {
  projects: LinkedProject[]
  away: { machine: string; machineId: string; said: AcrossFact }[]
  machines: { machine: string; machineId: string }[]
}

export type LinkedProject = {
  id: string
  name: string
  path: string
  defaultTool: ToolName | null
  machine: string
  machineId: string
  trusted?: boolean
  away?: AcrossFact
  placeOf?: string
}

export type Outcome<T = object> = ({ ok: true } & T) | AcrossRefusal

export type AcrossRefusal = { ok: false; said: AcrossFact }

export type LinkedSessions = {
  mirrored(): (CardFacts & { id: string; name: string; project: string | null; state: string; machine: string; isAssistant: boolean; startedBy: string | null; parentSessionId: string | null; starred?: boolean; lastActive?: number })[]
  updateSettings(
    sessionId: string,
    s: { model?: string | null; effort?: string | null; verbosity?: string | null },
    bySession?: string,
  ): Promise<Outcome<{ info: SessionInfo & { applied?: string } }>>
  projects(need?: ProjectNeed): Promise<ProjectLookup>
  createSession(
    project: LinkedProject,
    opts: { tool?: ToolName; name?: string; model?: string; effort?: string; agentDepth?: number; startTexts?: { miniapp: string; name: string; text: string }[] },
  ): Promise<Outcome<{ sessionId: string; name: string }>>
  makePlace(
    machineId: string,
    spec: { project: { id: string; name: string }; git: string; branch: string },
  ): Promise<Outcome<{ project: LinkedProject; base: string }>>
  interrupt(sessionId: string, by?: string): Promise<Outcome>
  deleteSession(sessionId: string, worktree?: WorktreeChoice): Promise<Outcome<{ end: RpcResult<'agents.deleteSession'> | null }> | { ok: false; starred: true }>
  worktreeStatus(sessionId: string): Promise<RpcResult<'agents.worktreeStatus'>>
  machineNamed(ref: string): { id: string; name: string } | null
  machineLinked(machineId: string): boolean
  previewProject(machineId: string, spec: { name: string; parent?: string; source?: GitSource }): Promise<Outcome<{ name: string; path: string; insideUntrusted?: boolean }> | { ok: false; error: string }>
  createProject(machineId: string, spec: { name: string; parent?: string; source?: GitSource }): Promise<Outcome<{ projectId: string; name: string; path: string }>>
  inspectFolder(machineId: string, path: string): Promise<Outcome<{ facts: RpcResult<'projects.inspect'> }>>
  addProject(machineId: string, path: string): Promise<Outcome<{ projectId: string; name: string; path: string }>>
  readerFacts(sessionId: string): { trusted: boolean } | null
  describe(sessionId: string): { name: string; project: string; projectName: string } | null
  list(): Promise<OrchestratedSession[]>
  machineOf(sessionId: string): string | null
  read(
    sessionId: string,
    limit?: number,
    opts?: { around?: number; tools?: boolean | 'none' | 'titles' | 'full'; maxChars?: number; before?: number; from?: number },
  ): Promise<Outcome<{ lines: string[]; state: string; name?: string; trusted?: boolean }>>
  recall(query: string, limit?: number): Promise<{ hits: RecallHit[][]; notSearched: AcrossFact[] }>
}
