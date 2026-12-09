import type { AttachRefused } from '../apps/port.js'
import type { AgentDifficulty, SessionInfo } from '@cc/protocol'
import type { LinkedProject, RecallHit, SessionAppTools, SessionReads, SessionToolCalls } from '../adapters/contract.js'
import type { RoleName } from '../adapters/contract/tool-contract.js'
import type { AcrossFact } from '../kernel/across-fact.js'
import type { ListedSession, ProjectRow, SessionDirectory } from '../kernel/session-ref.js'
import type { CompactOutcome } from './context/port.js'

/*
 * The sessions and the apps as the MCP module calls them (design §10): interfaces only. The local implementations are
 * local-ports.ts. Every call is for `caller`, a session id; the role table's rules are the MCP module's, what a start, a stop
 * or an archive rests on (level, trust, consent, star) is checked once inside it.
 */

/** A removal staged to be finished or undone (a purge's recovery folder, #647): `commit` once what it waits for is done, `abort` puts it back */
export type StagedRemoval = { commit: () => Promise<void>; abort: () => Promise<void> }

export type StartOpts = { task: string; project?: string; worktree?: boolean; tool?: string; difficulty?: AgentDifficulty; machine?: string; name?: string; lsp?: boolean }

/** `said`: why a linked machine's session could not be read, as facts (`AcrossRefusal`), which the tools word */
export type SessionRead = Awaited<ReturnType<SessionReads['readSession']>> & { said?: AcrossFact }

export type SessionReadOpts = { turns?: number; before?: number; around?: number; from?: number; full?: boolean }

/** What a start did: it never waits (design §3); one that waits on a card or a worktree's setup is told later by a notice */
export type StartOutcome =
  | { state: 'started'; session: { id: string; name: string }; taskMail: string; project: string | null; machine: string | null; worktree: boolean; note?: string }
  | { state: 'waiting' }
  /** `like`: the projects named like the word given, when none was named by it */
  | { state: 'refused'; text: string; like?: string[] }

/** What an archive came to, the one fact each caller words (`ArchiveHere`: this host's, `TrashFlow.archive`); `starred`: the person's star keeps it (design §6 "별") */
export type ArchiveHere = { state: 'done' } | { state: 'refused'; text: string } | { state: 'starred' }
export type ArchiveOutcome =
  | ArchiveHere
  /** Why a call on a linked machine's session did not go (`AcrossRefusal`): the facts, which the tools word */
  | { state: 'refused'; said: AcrossFact }

/** What a stop or an archive did */
export type ActOutcome = Exclude<ArchiveOutcome, { state: 'done' }> | { state: 'done'; session: { id: string; name: string }; note?: string }

/**
 * Where a start goes, looked up once (sessions-across.ts): a project here (null: none) or a linked machine's. `anywhere`: the caller's role
 * starts in any project (the Assistant); any other caller's `here` is its own project, and a `there` must be a checkout of it
 */
export type StartPlace = { here: { id: string; name: string } | null; there?: LinkedProject; anywhere: boolean }

/** The facts a sidebar lists: projects and their sessions placed as the sidebar places them */
export type Sidebar = { projects: ProjectRow[]; sessions: ListedSession[] }

/** One implementation of the sessions (design §10): local-ports.ts or remote-sessions.ts, made one port by sessions-across.ts */
export type SettingsChange = { model?: string | null; effort?: string | null; verbosity?: string | null; serviceTier?: string | null }
export type SettingsChanged = { ok: boolean; error?: string; deferred?: boolean; said?: AcrossFact }

export type SessionsImpl = Pick<SessionsPort, 'read' | 'stop' | 'archive' | 'updateSettings'> & {
  sidebar(): Promise<Sidebar>
  /** Its hits, one list per store, each in its own rank: ranks of two stores do not compare */
  recall(caller: string, text: string, limit?: number): Promise<{ lists: RecallHit[][]; notSearched?: AcrossFact[] }>
  start(caller: string, opts: StartOpts, place: StartPlace): Promise<StartOutcome>
}

export type SessionsPort = {
  /** Where names and ids resolve, and the sidebar `sessions find` lists */
  directory: SessionDirectory
  recall(caller: string, text: string, limit?: number): Promise<{ hits: RecallHit[]; notSearched?: AcrossFact[] }>
  read(caller: string, sessionId: string, opts: SessionReadOpts): Promise<SessionRead>
  /** `anywhere`: the caller's role starts in any project, not only its own (the role table) */
  start(caller: string, opts: StartOpts, anywhere: boolean): Promise<StartOutcome>
  stop(caller: string, sessionId: string): Promise<ActOutcome>
  archive(caller: string, sessionId: string): Promise<ActOutcome>
  compact(caller: string, focus?: string, then?: string): CompactOutcome
  /** A session's settings (#30), here or on its machine; no preset in `SettingsChange`, so none approves for another; never the caller's own */
  updateSettings(caller: string, sessionId: string, s: SettingsChange): Promise<SettingsChanged>
}

export type AppsFound =
  | { ok: true; apps: { ref: string; name: string; project: string | null; machine?: string; description: string; tools: string[] | null }[]; away?: { name: string; why: string }[] }
  | { ok: false; error: string }

/** What `app` check found of an app the caller can edit: the facts its answer words (design §13 W24) */
export type AppChecked = {
  app: string
  restarted: boolean
  findings: { level: 'problem' | 'warning'; where: string; message: string }[]
  notes: string[]
}

export type AppsPort = {
  /** The caller's live apps: what it lists and calls; null when it has no live agent or the host runs no apps */
  live(caller: string): SessionAppTools | null
  /** The apps it can use besides its own: other projects' shared apps and the person's */
  find(caller: string, words?: readonly string[]): Promise<AppsFound>
  /** Reaches one of those, so it is among its live apps from then on */
  /** `unknown`: no app has that name, so the caller is shown the names like it */
  reach(caller: string, app: string): Promise<{ ok: true; server: string } | AttachRefused>
  check(caller: string, app?: string): Promise<{ ok: true; checked: AppChecked } | { ok: false; text: string; notEditable?: true }>
}

/** What the sessions module reaches of the MCP module (tools/session-tools.ts): a session's role, and the door its tool calls go through */
export type AgentTools = {
  /** The role of a session here, stored or starting, or null when there is no such session */
  roleOf(sessionId: string): RoleName | null
  /** A session's row while its process starts, before it is stored (a bridge asks its tools in `session/new`); the call returned lets go */
  starting(m: Pick<SessionInfo, 'id' | 'kind'> & Partial<Pick<SessionInfo, 'level' | 'appId' | 'askedBy'>>): () => void
  /** The role of a session row that may not be stored yet */
  roleOfRow(m: Pick<SessionInfo, 'kind'>): RoleName
  /** Whether a session directs others, for provenance (#90): the Assistant does */
  directs(sessionId: string): boolean
  /** A session's tools as an adapter serves them */
  calls(m: Pick<SessionInfo, 'id' | 'kind'> & Partial<Pick<SessionInfo, 'level' | 'appId' | 'askedBy'>>): SessionToolCalls
  roleText(m: Pick<SessionInfo, 'kind'>, parts: { skills: () => readonly { name: string; content: string }[]; past: string }): string | undefined
  /** The hash of the tools a session's process starts with, or null when there is no such session */
  prefixHash(sessionId: string): string | null
}
