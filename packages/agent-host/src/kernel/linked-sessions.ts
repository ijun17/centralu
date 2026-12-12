import type { GitSource, Interruption, PermissionPreset, RpcResult, SessionInfo, ToolName } from '@cc/protocol'
import type { AcrossFact } from './across-fact.js'

// The sessions of this host and the machines it links to: a contract of the modules on both sides of a link, so it sits under all of them

export type OrchestratedSession = {
  sessionId: string
  name: string
  project: string
  state: string
  /** Its branch landed on trunk (#69): how the sessions module decides "finished" on its own */
  merged?: boolean
  /** Measured via gh (#76): tells "waiting on review" from "just in progress" */
  pr?: { number: number; state: string }
  /** A linked machine's is whatever that build calls its tool */
  tool: ToolName | (string & {})
  preview: string
  /** Decides which session is the "current conversation" */
  lastActive?: string
  /** The person's name for the linked machine it runs on (#82); absent for this computer's own */
  machine?: string
  /** Why its last turn did not run to its end (#698), until it works again */
  interruption?: Interruption
  /** Its card is a question, not an approval: `state` says waiting_approval for both (#428) */
  waitingOn?: 'question'
}

/** One `recall` hit. `seq`: `sessions` read's `around` to open that passage; `machine`: where it was said (#82), absent for this computer's own */
export type RecallHit = {
  sessionId: string
  session: string
  project: string
  snippet: string
  seq: number
  at?: string
  machine?: string
  /** Said in the reader's handoff predecessor or one before it (#1487), archived or not: not the reader's own words */
  predecessor?: true
}

/** What an act that looks projects up needs: the project it names (`ref`, as `matchProjects` reads it), or the machine it is about */
export type ProjectNeed = {
  ref?: string
  machineId?: string
  /** `ref` matched nothing visible here or on an up machine (#1547): try every down machine, whose mirror may lack a newer project. Not for a
   * machine-qualified name. A down machine is waited for once per window; a later call inside it is answered at once, naming it as not asked */
  anyDown?: boolean
  /** With `anyDown`: the lookup that found nothing, so only the down machines are tried */
  prior?: ProjectLookup
}

/** `away`: the machines it could not ask; `machines`: every machine it saw, up or not, which tells a machine-qualified name from a bare one (#1547) */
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
  /** The person's name for the machine, and its id, which a qualified project name starts with */
  machine: string
  machineId: string
  /** Whether the person trusts it there (#382); absent from an older machine, which is not saying, not "not trusted" */
  trusted?: boolean
  /** Set while the machine cannot be asked: why, as a fact the tools word; the project is then what the headers mirror last held */
  away?: AcrossFact
  /** A place of this computer's project (#2677): that project's id (`ProjectInfo.placeOf`, kept for this hub's own) */
  placeOf?: string
}

/** Done, or why not as facts (machine away, not linked, older, its refusal's code, no such session or project): the tools word them (design §10), never a machine's own sentence */
export type Outcome<T = object> = ({ ok: true } & T) | AcrossRefusal

export type AcrossRefusal = { ok: false; said: AcrossFact }

/** The linked machines' sessions (docs/plans/remote-hub.md §12), ids qualified `<machine>.<id>`. Only the hub's Assistant reaches through it; others keep their machine's view */
export type LinkedSessions = {
  /** As their mirrors hold them: what a short id of another machine resolves among */
  mirrored(): { id: string; name: string; project: string | null; state: string; machine: string; isAssistant: boolean; startedBy: string | null; parentSessionId: string | null; starred?: boolean; lastActive?: number }[]
  updateSettings(
    sessionId: string,
    s: { model?: string | null; effort?: string | null; verbosity?: string | null },
    /** The hub's session that changes it (`sessions model`, #2749); absent: the hub's Assistant */
    bySession?: string,
  ): Promise<Outcome<{ info: SessionInfo & { applied?: string } }>>
  /** Every machine's projects (#700). One that cannot be asked gives its mirror's last ones, each marked `away`, and is named in `away`: unreachable, never missing.
   * `need` (#1532): a down machine the act needs is tried to connect, bounded, before it is listed; one it does not need is never waited for */
  projects(need?: ProjectNeed): Promise<ProjectLookup>
  /** `preset` is `ask` when none is given; the caller caps it (#838). For start_agent's child (#1038): `agentDepth` as `CreateSessionParams.agentDepth`;
   * `callerPreset` (#1273, `CreateSessionParams.fromHub`) is `auto` only once the machine said it takes it (`hubAuto`). The answer's `preset` is what the
   * machine started it under, as it says. A child's worktree there is its place (#2677, `makePlace`), so none is asked here */
  createSession(
    project: LinkedProject,
    opts: { tool?: ToolName; name?: string; preset?: PermissionPreset; model?: string; effort?: string; agentDepth?: number; callerPreset?: PermissionPreset },
  ): Promise<Outcome<{ sessionId: string; name: string; preset?: PermissionPreset }>>
  /** Whether a machine runs an `auto` caller's child under `auto` too: its "Allow auto from a linked computer" switch (#1273) */
  hubAuto(machineId: string): Promise<Outcome<{ allowed: boolean }>>
  /**
   * A place of this hub's project `project` on that machine (#2677, `places.make`): a new clone of `git` on the new branch `branch`;
   * `base`, where it forked. `older`: that machine's build has no places
   */
  makePlace(
    machineId: string,
    spec: { project: { id: string; name: string }; git: string; branch: string },
  ): Promise<Outcome<{ project: LinkedProject; base: string }> | { ok: false; older: true }>
  /** Stops its running turn; `by`: the mail address of the session that stops it */
  interrupt(sessionId: string, by?: string): Promise<Outcome>
  /** Archives it on its machine, its worktree left in place; `starred`: the person's star there kept it */
  deleteSession(sessionId: string): Promise<Outcome | { ok: false; starred: true }>
  /** By id or the person's name for it, case aside */
  machineNamed(ref: string): { id: string; name: string } | null
  /** A removed machine is not linked (#723) */
  machineLinked(machineId: string): boolean
  /** Where `projects.create` would make the folder there, or that machine's `refusal` (`projects.createPreview`); one that sends none gives its `error` */
  previewProject(machineId: string, spec: { name: string; parent?: string; source?: GitSource }): Promise<Outcome<{ name: string; path: string }> | { ok: false; error: string }>
  createProject(machineId: string, spec: { name: string; parent?: string; source?: GitSource }): Promise<Outcome<{ projectId: string; name: string; path: string }>>
  /** `projects.inspect` there (#1220); a machine without it is named as too old */
  inspectFolder(machineId: string, path: string): Promise<Outcome<{ facts: RpcResult<'projects.inspect'> }>>
  /** Registers an existing folder there as a project (`projects.add`, #1220) */
  addProject(machineId: string, path: string): Promise<Outcome<{ projectId: string; name: string; path: string }>>
  /** What an ordinary session's reader view needs (#984, #1941), from the mirror and the hidden sessions the hub keeps; one with no project is trusted.
   * Null for the machine's assistant and when the hub holds no row of it, which the reader treats as not readable */
  readerFacts(sessionId: string): { trusted: boolean } | null
  /** As the headers mirror last held it: `project` as shown (`<name> on <machine>`), `projectName` its own */
  describe(sessionId: string): { name: string; project: string; projectName: string } | null
  /** The hub's view of each, the machines' Assistants left out */
  list(): Promise<OrchestratedSession[]>
  /** Null for an id of this host */
  machineOf(sessionId: string): string | null
  read(
    sessionId: string,
    limit?: number,
    opts?: { around?: number; tools?: boolean | 'none' | 'titles' | 'full'; maxChars?: number; before?: number; from?: number },
  ): Promise<Outcome<{ lines: string[]; state: string; name?: string; trusted?: boolean }>>
  /** Each machine's hits in its own rank order, one list per machine; `notSearched`: the machines that could not be searched, as `<name> (<why>)` */
  recall(query: string, limit?: number): Promise<{ hits: RecallHit[][]; notSearched: AcrossFact[] }>
}
