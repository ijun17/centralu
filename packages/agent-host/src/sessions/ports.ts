import type { AttachRefused } from '../apps/port.js'
import type { AgentDifficulty, Interruption, SessionInfo } from '@cc/protocol'
import type { SessionAppTools, SessionToolCalls } from '../adapters/contract.js'
import type { LinkedProject } from './remote/port.js'
import type { RoleName } from '../adapters/contract/tool-contract.js'
import type { AcrossFact } from '../kernel/across-fact.js'
import type { ListedSession, ProjectRow, SessionDirectory } from '../kernel/session-ref.js'
import type { CompactOutcome } from './context/port.js'
import type { TurnProgress } from './transcript-view.js'
import type { Started } from './start-facts.js'
import type { OrchestratedSession, RecallHit } from '../kernel/linked-sessions.js'

// The sessions and the apps as the MCP module calls them (design §10), implemented here by local-ports.ts. Every call is for `caller`, a session id;
// the role table's rules are the MCP module's, what a start, a stop or an archive rests on (level, trust, consent, star) is checked once inside it

/** What start_agent and agent_session come back with (#561), rendered for the model by runCentraluTool:
 *   done      the turn the caller gave it ended; `answer` is its final text, cut in the middle when long
 *   working   still running past the wait's bound (or not waited on)
 *   at_rest   nothing the caller gave it is running (agent_session status/wait); `answer` is its last final text
 *   asking    the turn the caller gave it waits on a card, which only the person answers (#2633)
 *   busy      the session is busy with a turn that is not the caller's: nothing was sent, the choices are listed (#677)
 *   stopped   agent_session stop ended the turn
 *   deleted   agent_session delete put a child in the session archive; worktree children also report branch cleanup
 *   pending   no session yet (#673): the start waits on the person's card; `sessionId` is the request's handle, which agent_session
 *             follows (status, wait) or withdraws (stop) until the person answers */
export type ChildRunResult =
  | ({
      ok: true
      sessionId: string
      sessionName: string
      tool: string
      notice?: string
      /** The mail a start gave the child its task as (#2633), which needs the child's reply */
      taskMail?: string
    } & (
      /** `cleanUp` (#690): the caller's own child, its work over, so the answer names its delete. Not for a session it only observes
       * or reads under `auto`, a turn cut short, or a report still owed over its background work */
      | { state: 'done'; answer: string; readable: string[]; outside: string[]; cleanUp?: boolean }
      | { state: 'working'; progress?: TurnProgress }
      | { state: 'at_rest'; answer: string; sessionState: string; interruption?: Interruption; cleanUp?: boolean }
      | { state: 'stopped' }
      | { state: 'deleted'; branch?: undefined; setAside?: undefined; warning?: undefined; note?: undefined }
      | { state: 'deleted'; branch: string; warning?: string; note?: string; setAside: { changedFiles: number; commits: number } }
    ))
  | { ok: false; error: string }

/** What a session reads of the others (sessions/session-reads.ts): the sessions port's reads, and what a hub's window reads of a linked machine */
export type SessionReads = {
  /** Sessions this app manages, as a hub's window lists a linked machine's (`LinkedHost`; no tool lists them so): the Assistant and archived ones left out; `project` narrows by name or id */
  listSessions(opts?: { project?: string }): Promise<OrchestratedSession[]>
  /** A session's recent conversation (FR-11): the one check of a report against what was said, which `sessions` find cannot be */
  readSession(
    sessionId: string,
    limit?: number,
    opts?: {
      /** A seq given by recall: reads around the found passage */
      around?: number
      /** Tool calls (#1480): `none` leaves them out, `titles` (default, `false`) one line each, `full` (`true`) the body too, which can bury the conversation */
      tools?: boolean | 'none' | 'titles' | 'full'
      /** The most characters the lines come to in all (12,000 by default, 2,000 to 40,000): the newest lines that fit (#1480) */
      maxChars?: number
      /** Lines older than this seq, back from it: the read on a budget's note names for what it left out before its first line (#1480) */
      before?: number
      /** Lines from this seq on, forward: the read on a budget's note names for what it left out after its last line (#1480) */
      from?: number
    },
  ): Promise<{
    ok: boolean
    error?: string
    lines?: string[]
    state?: string
    /** Its project is not trusted, told to a trusted reader that reached it (#984): its text may be planted */
    untrusted?: boolean
    /** The session read is the reader's handoff predecessor, or one before it (#1487): its lines are not the reader's own */
    predecessor?: string
    /** Its name as its machine has it: a linked machine's session the hub does not mirror (one archived there) */
    name?: string
  }>
  /** Past conversations across projects: no memory is kept apart, since a distilled summary freezes while its original changes */
  recall(
    query: string,
    limit?: number,
  ): Promise<{
    hits: RecallHit[]
    /** Linked machines that could not be searched just now, each with why (#82: one that is off says so instead of finding nothing) */
    notSearched?: AcrossFact[]
  }>
}


/** A removal staged to be finished or undone (a purge's recovery folder, #647): `commit` once what it waits for is done, `abort` puts it back */
export type StagedRemoval = { commit: () => Promise<void>; abort: () => Promise<void> }

/**
 * create_sub's fields, or create's (#2677): only create names a `project`, and the role table shows it to the Assistant only. With none, the
 * session is the caller's child in its own project, here or in a new place of it on `machine`
 */
export type StartOpts = { task: string; project?: string; worktree?: boolean; tool?: string; model?: string; effort?: string; difficulty?: AgentDifficulty; machine?: string; name?: string; lsp?: boolean }

/** `said`: why a linked machine's session could not be read, as facts (`AcrossRefusal`), which the tools word */
export type SessionRead = Awaited<ReturnType<SessionReads['readSession']>> & { said?: AcrossFact }

export type SessionReadOpts = { turns?: number; before?: number; around?: number; from?: number; full?: boolean }

/** What a start did: it never waits (design §3) */
export type StartOutcome =
  | ({ state: 'started' } & Started)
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

/** Where a start goes, looked up once (sessions-across.ts): `here` a project of this computer, null for none; `there` create's linked machine's project */
export type StartPlace = { here: { id: string; name: string } | null; there?: LinkedProject }

export type Sidebar = { projects: ProjectRow[]; sessions: ListedSession[] }

export type SettingsChange = { model?: string | null; effort?: string | null; verbosity?: string | null; serviceTier?: string | null }
/** Whose hand changed a session's settings: the person's window, the Assistant, or a session above it (`sessions model`) */
export type SettingsHand = 'person' | AgentHand
/** An agent's hand: the Assistant, or a session above the one it changes */
export type AgentHand = 'assistant' | { session: string }
export type SettingsChanged = { ok: boolean; error?: string; deferred?: boolean; said?: AcrossFact }

/** One implementation of the sessions (design §10): local-ports.ts or remote-sessions.ts, made one port by sessions-across.ts */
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
  start(caller: string, opts: StartOpts): Promise<StartOutcome>
  /** Why the caller starts no session now, as a start of it is refused for what it rests on in the caller (`agentStartGateError`: gone, its project gone or untrusted), or null; its level is not read */
  callerRefusal(caller: string): string | null
  stop(caller: string, sessionId: string): Promise<ActOutcome>
  archive(caller: string, sessionId: string): Promise<ActOutcome>
  compact(caller: string, focus?: string, then?: string): CompactOutcome
  /**
   * A session's settings (#30), here or on its machine; no preset in `SettingsChange`, so none approves for another. Who
   * may change whose, never the caller's own, is the role table's alone (`Role.refusesChange`); `hand` is whose the screen
   * shows and whether the change is remembered as the project's choice. A linked machine's session is not checked against
   * a model list here
   */
  updateSettings(sessionId: string, s: SettingsChange, hand: AgentHand): Promise<SettingsChanged>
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
  /** Reaches one of those, among its live apps from then on; `unknown`: no app has that name, so the caller is shown the names like it */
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
