import { HOST_DEFAULT_PRESET, HostReadSessionResult, RpcMethods, HostRecallHit, HostSessionRow, Interruption, oneLineText, SessionId, ToolName, isAssistantKind, errorMessage } from '@cc/protocol'
import type { GitSource, PermissionPreset, RpcResult, SessionInfo } from '@cc/protocol'
import type { OrchestratedSession, RecallHit } from '../ports.js'
import type { AcrossFact } from '../../kernel/across-fact.js'
import { budgetOf, fitMachineLines, toolLinesOf } from '../session-lines.js'
import type { SessionTexts } from '../session-texts.js'
import type { SessionProjects } from '../../projects/port.js'
import type { ReadHubAuto } from '../../machines/port.js'
import { LOOKUP_MS, awayFact, findMachine, qualifiedMachine, type LinkPort, type MachineRead, type MirroredMachine } from '../../links/link-port.js'
import { asObj, isObj, tryParseJson, trustedJsonText } from '../../kernel/json-value.js'
import { durationText, withTimeout } from '../../timing.js'
import { isStarred, reasonWord, refusedReason, rpcError } from '../../kernel/rpc-error.js'

/** What an act that looks projects up needs: the project it names (`ref`, as `matchProjects` reads it), or the machine it is about */
export type ProjectNeed = {
  ref?: string
  machineId?: string
  /**
   * `ref` matched no project the caller can see, here or on a machine that is up (#1547): try every machine that is down,
   * as the mirror of one may lack a project made since. Not for a name that is qualified with a machine. A down machine is
   * waited for once per window, so a later call inside it is answered at once and names the machine as not asked
   */
  anyDown?: boolean
  /** With `anyDown`: the answer of the lookup that found nothing, so only the machines that are down are tried now */
  prior?: ProjectLookup
}

/**
 * What a lookup of projects answers: the projects, the machines it could not ask (`away`), and every machine it saw, up
 * or not and with projects or not (`machines`), which a name qualified with a machine's id is told from a bare name by (#1547)
 */
type ProjectLookup = {
  projects: LinkedProject[]
  away: { machine: string; machineId: string; said: AcrossFact }[]
  machines: { machine: string; machineId: string }[]
}

/** A project on a linked machine, as the hub's Assistant names it (#82 phase 4) */
export type LinkedProject = {
  id: string
  name: string
  path: string
  defaultTool: ToolName | null
  /** The machine's name as the person gave it, and its id (what a qualified project name starts with) */
  machine: string
  machineId: string
  /** Whether the person trusts the project on that machine (#382). Absent from a machine that predates it: not saying, which is not "not trusted" */
  trusted?: boolean
  /** Set when the machine cannot be asked just now: why, as a fact the tools word. The project is then what the headers mirror last held */
  away?: AcrossFact
}

/**
 * Done, or why not as facts (`AcrossFact`): the machine away, not linked, older, its refusal's code, no such session or project there. The tools word
 * them (design §10); a machine's own sentence never reaches an agent as the answer
 */
export type Outcome<T = object> = ({ ok: true } & T) | AcrossRefusal

export type AcrossRefusal = { ok: false; said: AcrossFact }

/**
 * The sessions of the machines this host links to, for its Assistant (#82, docs/plans/remote-hub.md §12;
 * sessions/remote/linked-sessions.ts). Every id it gives and takes is machine-qualified (`<machine>.<id>`). Only the hub's
 * Assistant reaches through it: a manager, a lead and an ordinary session keep their own machine's view
 */
export type LinkedSessions = {
  /** The machines' sessions as their mirrors hold them, ids qualified `<machine>.<id>`: what a short id of another machine resolves among */
  mirrored(): { id: string; name: string; project: string | null; state: string; machine: string; isAssistant: boolean; startedBy: string | null; parentSessionId: string | null; starred?: boolean; lastActive?: number }[]
  /** A machine's session's model, effort or verbosity (`agents.updateSettings` there); the answer in the hub's terms */
  updateSettings(
    sessionId: string,
    s: { model?: string | null; effort?: string | null; verbosity?: string | null },
  ): Promise<Outcome<{ info: SessionInfo & { applied?: string } }>>
  /**
   * Every linked machine's projects (#700), for a start or an app that names one. A machine that cannot be asked contributes what the headers
   * mirror last held, each project marked `away` with why, and is named in `away` whether or not the mirror held
   * anything: a project there is reported as unreachable, never as missing. `need` is what the act is about (#1532): a
   * machine it needs that is down is tried to connect, bounded, before it is listed; one it does not need is never waited for
   */
  projects(need?: ProjectNeed): Promise<ProjectLookup>
  /**
   * A new session in a machine's project, under `preset` (`ask` when none is given; the caller caps it, #838), named
   * if a name is given. For start_agent's child there (#1038): its model and effort, a new worktree on `worktreeBranch`,
   * and the agent depth it is kept at (`CreateSessionParams.agentDepth`); `callerPreset`, the preset its caller carries
   * there (#1273, `CreateSessionParams.fromHub`), `auto` only once the machine said it takes it (`hubAuto`). `preset` in
   * the answer: what the machine started it under, as it says; `worktreeBase`: where its new worktree forked from, in the
   * words of a local start's answer (#1488), left out by a machine from before it
   */
  createSession(
    project: LinkedProject,
    opts: { tool?: ToolName; name?: string; preset?: PermissionPreset; model?: string; effort?: string; worktreeBranch?: string; agentDepth?: number; callerPreset?: PermissionPreset },
  ): Promise<Outcome<{ sessionId: string; name: string; preset?: PermissionPreset; worktreeBase?: string }>>
  /**
   * Whether a machine runs an `auto` caller's child under `auto` too (#1273, `host.hubAuto` there): its "Allow auto from
   * a linked computer" switch
   */
  hubAuto(machineId: string): Promise<Outcome<{ allowed: boolean }>>
  /**
   * A machine project's `origin` remote, as git there has it (`projects.origin`, #1038); null with none
   */
  origin(project: LinkedProject): Promise<Outcome<{ origin: string | null }>>
  /** Stops a machine's session's running turn (`agents.interrupt` there, #1038); `by`: the mail address of the session that stops it */
  interrupt(sessionId: string, by?: string): Promise<Outcome>
  /** Moves a machine's session to that machine's session archive, its worktree left in place (`agents.deleteSession` there, #1038); `starred`: the person's star there kept it */
  deleteSession(sessionId: string): Promise<Outcome | { ok: false; starred: true }>
  /** A linked machine by its id or the name the person gave it, case aside */
  machineNamed(ref: string): { id: string; name: string } | null
  /** Whether the machine with this id is still linked: a removed machine is not (#723) */
  machineLinked(machineId: string): boolean
  /**
   * Where `projects.create` would make the folder on that machine, or why it would refuse: `refusal` is that machine's fact
   * (`projects.createPreview`'s `refusal`; from a machine that sends none, its `error` as the cause)
   */
  previewProject(machineId: string, spec: { name: string; parent?: string; source?: GitSource }): Promise<Outcome<{ name: string; path: string }> | { ok: false; error: string }>
  createProject(machineId: string, spec: { name: string; parent?: string; source?: GitSource }): Promise<Outcome<{ projectId: string; name: string; path: string }>>
  /**
   * What a folder on that machine is, as its host reads it (`projects.inspect` there, #1220). A machine on a Centralu
   * from before it is named as too old
   */
  inspectFolder(machineId: string, path: string): Promise<Outcome<{ facts: RpcResult<'projects.inspect'> }>>
  /** Registers an existing folder there as a project: that machine's `projects.add`, as its group's Add project calls it (#1220) */
  addProject(machineId: string, path: string): Promise<Outcome<{ projectId: string; name: string; path: string }>>
  /**
   * What an ordinary session's reader view needs of a machine's session (#984, #1941), from the headers mirror and the
   * sessions the hub keeps without showing them: whether its project is trusted there (one with no project is). Null
   * for the machine's assistant, and when the hub holds no row of it, which the reader treats as not readable.
   */
  readerFacts(sessionId: string): { trusted: boolean } | null
  /** A machine's session as the hub last knew it (the headers mirror): its name, its project's as shown (`<name> on <machine>`), and its project's own (`projectName`) */
  describe(sessionId: string): { name: string; project: string; projectName: string } | null
  /** Every linked machine's sessions, the hub's view of each (its Assistant left out) */
  list(): Promise<OrchestratedSession[]>
  /** The name of the linked machine a qualified id names, or null for an id of this host */
  machineOf(sessionId: string): string | null
  read(
    sessionId: string,
    limit?: number,
    opts?: { around?: number; tools?: boolean | 'none' | 'titles' | 'full'; maxChars?: number; before?: number; from?: number },
  ): Promise<Outcome<{ lines: string[]; state: string; name?: string; trusted?: boolean }>>
  /** Each machine's hits in its own rank order, one list per machine, and the machines that could not be searched, as `<name> (<why>)` */
  recall(query: string, limit?: number): Promise<{ hits: RecallHit[][]; notSearched: AcrossFact[] }>
}

/** A machine's last-known session row's project id, which arrives unchecked */
const projectIdOf = (s: Record<string, unknown>): string | null => (typeof s.projectId === 'string' ? s.projectId : null)

/**
 * The linked machines' sessions as the hub's Assistant reads them (#82 phase 4, docs/plans/remote-hub.md §12).
 *
 * Each machine answers for its own sessions with the Assistant's own code (`host.sessions`, `host.readSession`,
 * `host.recall`, `LinkedHost.hostReader`), so a row, a conversation and a hit read the same from any machine. This
 * side asks every machine at once, qualifies what comes back, and names the machine on it.
 *
 * **What a machine says is fenced here, not trusted.** The Assistant acts on this host, and a machine is the side
 * the plan treats as less trusted (§3.2): a name with a newline in it would otherwise read as one more list line of
 * ours, and an id that is not id-shaped would go back into a tool call the model makes. So names and states come as one
 * line, ids must be ids, and a conversation line that is not already one line is quoted as one. Previews and snippets
 * are JSON-quoted by the renderer, as a worker's text already is (#121).
 */

/** What breaks a line, or is not text, as `oneLineText` reads it: control and format characters, and the line separators */
const NOT_ONE_LINE = /[\p{Cc}\p{Cf}\u2028\u2029]/u

/** The longest path a machine's answer is read with */
const PATH_MAX = 4096

/**
 * A machine's path on one line, otherwise as the machine wrote it (#428): only what breaks a line goes (control
 * characters, U+2028, U+2029). A path is not a label: its runs of spaces and its joiners (a ZWJ in a folder's emoji
 * name) are part of the name, and `oneLineText` would show the Assistant a folder that does not exist.
 */
function onePath(value: unknown): string {
  const text = String(value ?? '').replace(/[\p{Cc}\u2028\u2029]+/gu, ' ')
  return text.length > PATH_MAX ? `${text.slice(0, PATH_MAX)}…` : text
}

/** Whether a line of a conversation is a tool call's (#1480): left out of a `none` read whatever the machine sent */
function isToolLine(line: string): boolean {
  const parsed = tryParseJson(line)
  return isObj(parsed) && parsed.role === 'tool'
}

/** A machine's line of a conversation: kept when it is one line, as the machine's code makes it; quoted as one otherwise */
function fencedLine(line: string): string {
  return NOT_ONE_LINE.test(line) ? trustedJsonText(line) : line
}

/** A machine past its lookup bound, as the fact failed() reads */
const notWithin = (ms: number) => rpcError(`did not answer within ${durationText(ms)}`, 'internal', { data: { reason: 'no_answer', within: ms } })

/** Why a machine could not be asked, as a list marks it (`away`): its own words for a refusal, a plain cause otherwise */
function cause(err: unknown): string {
  return oneLineText(errorMessage(err))
}

/**
 * A call to a machine that failed, as a fact. The router's unreachable machine is away; an error with a code of its own (the machine's answer, or
 * the hub's own check on its behalf) is refused by that code, or by its reason for `refused` (protocol.md §5), never its sentence (design §10).
 * Anything else (coded `internal`, or no code: a git or OS error there, the link dropping mid-call, no answer in time) has no word for why, so its
 * cause is what the agent needs (owner 12-05 Q2: a failure answers the error as it is): the one the machine's error carries (`data.cause`, a
 * start's), else the error's own text
 */
function acrossFailure(m: MirroredMachine, err: unknown): AcrossFact {
  const e = asObj(err)
  const data = asObj(e.data)
  const reason = refusedReason(err)
  if (reason === 'unreachable' || reason === 'closed') return awayFact(m)
  if (reason === 'no_answer') return { fact: 'no_answer', computer: m.name, within: typeof data.within === 'number' ? data.within : null }
  if (reason === 'dropped') return { fact: 'dropped', computer: m.name }
  const why = e.code === 'refused' ? (reason ?? 'refused') : e.code === 'internal' ? null : reasonWord(e.code)
  if (why) return { fact: 'refused', computer: m.name, why }
  return { fact: 'failed', computer: m.name, cause: typeof data.cause === 'string' ? oneLineText(data.cause) : cause(err) }
}

/**
 * The links through their port (`LinkPort`): the reads go to each machine directly, in its terms (`MirroredMachine.ask`); acting on
 * a session or a project goes through the router (`LinkPort.call`), so it is the same call, with the same rewriting, that the hub's
 * window makes.
 */
export function linkedSessions(
  port: LinkPort,
  /**
   * How long resolving a project name waits for one machine's project list (`lookupMs`; tests shorten it), and the words of a read cut to fit,
   * which the host plugs in (design §10: the lower modules get their texts from the host's wiring), and how a session's project is listed
   */
  options: { lookupMs?: number; texts: Pick<SessionTexts, 'machineReadStopped'>; listedProject: SessionProjects['listedProject']; readHubAuto: ReadHubAuto },
): LinkedSessions {
  const lookupMs = options.lookupMs ?? LOOKUP_MS
  const machines = () => port.mirror()
  const machineById = (id: string): MirroredMachine | null => findMachine(machines(), id)
  /** The machine a qualified id names, with the id inside it; null for the hub's own */
  const at = (qualifiedId: string): { machine: MirroredMachine; id: string } | null => qualifiedMachine(machines(), qualifiedId)
  const owner = (qualifiedId: string): MirroredMachine | null => at(qualifiedId)?.machine ?? null
  const refusal = (said: AcrossFact): AcrossRefusal => ({ ok: false, said })
  /** The router's call on a machine tried first if it is down (`LinkPort.reach`); its failure as a fact */
  const attempt = async <T>(m: MirroredMachine, run: () => Promise<T>): Promise<({ ok: true } & T) | AcrossRefusal> => {
    const reached = await port.reach(m.id)
    // Unlinked since it was found: refused as away, as a machine that went down is
    if (!reached) return refusal(awayFact(m))
    if ('away' in reached) return refusal(reached.away)
    try {
      return { ok: true, ...(await run()) }
    } catch (err) {
      return refusal(acrossFailure(m, err))
    }
  }
  /**
   * The machine an id names, or the refusal that none of the linked machines does (by a session's id, a project's id, or a
   * machine's own): `find` for a method that checks at its top, `via` to make the call as an `attempt`
   */
  const reaching = (find: (id: string) => MirroredMachine | null, none: (id: string) => AcrossFact) => {
    const found = (id: string): readonly [MirroredMachine, null] | readonly [null, AcrossRefusal] => {
      const m = find(id)
      return m ? [m, null] : [null, refusal(none(id))]
    }
    const via = async <T>(id: string, run: (m: MirroredMachine) => Promise<T>) => {
      const [m, refused] = found(id)
      return m ? attempt(m, () => run(m)) : refused
    }
    return [found, via] as const
  }
  /*
   * A call on a machine's session: a machine that answers it shares no such session (`session_not_found`: one it keeps from a hub, archived or
   * deleted there; `LinkedHost`) is refused by that code, as any answered error
   */
  const [, viaSession] = reaching(owner, () => ({ fact: 'no_session' }))
  const [findProject, viaProject] = reaching(owner, () => ({ fact: 'no_project' }))
  const [findMachineRef, viaMachine] = reaching(machineById, (id) => ({ fact: 'unlinked', computer: id }))
  /** A project a machine made or added, read with the method's result schema: an answer that does not parse is `unreadable` */
  const projectMade = (method: 'projects.create' | 'projects.add', r: ({ ok: true; raw: unknown; m: MirroredMachine }) | AcrossRefusal) => {
    if (!r.ok) return r
    const p = RpcMethods[method].result.safeParse(r.raw)
    if (!p.success) return refusal({ fact: 'unreadable', computer: r.m.name })
    return { ok: true as const, projectId: p.data.id, name: oneLineText(p.data.name), path: onePath(p.data.path) }
  }
  /** A machine's answer within `lookupMs` (#700): past it, an error that says so (`notWithin`) */
  const boundedAsk = (m: MirroredMachine, method: MachineRead, params: unknown): Promise<unknown> => withTimeout(m.ask(method, params), lookupMs, notWithin)
  /** A project row a machine answered, in the hub's terms; null when it is not a project row */
  const projectOf = (m: MirroredMachine, raw: unknown): LinkedProject | null => {
    const p = m.q.project(raw)
    if (!isObj(p) || typeof p.id !== 'string' || typeof p.path !== 'string' || !SessionId.safeParse(p.id).success) return null
    const tool = ToolName.nullable().safeParse(p.defaultTool ?? null)
    if (!tool.success) return null
    return {
      id: p.id,
      name: oneLineText(p.name),
      path: onePath(p.path),
      defaultTool: tool.data,
      machine: m.name,
      machineId: m.id,
      ...(typeof p.trusted === 'boolean' ? { trusted: p.trusted } : {}),
    }
  }

  /** A machine's projects as the headers mirror last held them, in the hub's terms */
  const lastProjects = (m: MirroredMachine): LinkedProject[] =>
    (m.lastKnown('projects') ?? []).map((raw) => projectOf(m, raw)).filter((p): p is LinkedProject => p !== null)

  /** The machine's rows as it answered them, in the hub's terms. A row that does not parse, or whose id is not an id, is left out */
  const rows = (m: MirroredMachine, answer: unknown): OrchestratedSession[] => {
    if (!Array.isArray(answer)) return []
    const out: OrchestratedSession[] = []
    // How a turn was cut short is not in a row the machine answers; the headers it pushed carry it
    const cut = interruptions(m)
    for (const raw of answer) {
      const r = HostSessionRow.safeParse(raw)
      if (!r.success || !SessionId.safeParse(r.data.sessionId).success) continue
      const s = r.data
      out.push({
        sessionId: m.q.id(s.sessionId),
        name: oneLineText(s.name),
        project: oneLineText(s.project),
        state: oneLineText(s.state, 40),
        tool: oneLineText(s.tool, 40),
        ...(s.merged ? { merged: true } : {}),
        ...(s.pr ? { pr: { number: s.pr.number, state: oneLineText(s.pr.state, 20) } } : {}),
        preview: s.preview,
        ...(s.lastActive ? { lastActive: oneLineText(s.lastActive, 40) } : {}),
        ...(cut.get(s.sessionId) ? { interruption: cut.get(s.sessionId) } : {}),
        machine: m.name,
      })
    }
    return out
  }

  /** Each session's `interruption` as the machine's headers last held it, by its own id (#2146) */
  const interruptions = (m: MirroredMachine): Map<string, Interruption> => {
    const out = new Map<string, Interruption>()
    for (const s of m.lastKnown('sessions') ?? []) {
      if (!isObj(s) || typeof s.id !== 'string') continue
      const i = Interruption.safeParse(s.interruption)
      if (i.success) out.set(s.id, i.data)
    }
    return out
  }

  /**
   * What the hub last knew of a machine it cannot ask: the headers mirror, the same rows its window keeps (§5). No
   * preview: the mirror holds headers only
   */
  const lastKnown = (m: MirroredMachine): OrchestratedSession[] => {
    const projects = new Map<string, string>()
    for (const p of m.lastKnown('projects') ?? []) if (isObj(p) && typeof p.id === 'string') projects.set(p.id, oneLineText(p.name))
    const out: OrchestratedSession[] = []
    for (const s of m.lastKnown('sessions') ?? []) {
      if (!isObj(s) || m.hides(s) || typeof s.id !== 'string' || !SessionId.safeParse(s.id).success) continue
      out.push({
        sessionId: m.q.id(s.id),
        name: oneLineText(s.name),
        project: options.listedProject(projectIdOf(s), (id) => projects.get(id)),
        state: oneLineText(s.state, 40),
        tool: oneLineText(s.tool, 40),
        preview: '',
        machine: m.name,
      })
    }
    return out
  }

  type Listed = { projects: LinkedProject[]; away: { machine: string; machineId: string; said: AcrossFact }[] }
  /**
   * One machine's projects, asked within `lookupMs` (#700). One that cannot be asked gives what the headers mirror last
   * held, each project marked `away` with why. `tried`: a call just tried to connect it, so one still connecting is away
   * too, with that said: the act that follows has waited for it already
   */
  const projectsOf = async (m: MirroredMachine, tried = false): Promise<Listed> => {
    const away: Listed['away'] = []
    /** What the headers mirror last held of the machine's projects, each marked with why it could not be asked */
    const mirrored = (said: AcrossFact): LinkedProject[] => {
      away.push({ machine: m.name, machineId: m.id, said })
      return lastProjects(m).map((p) => ({ ...p, away: said }))
    }
    // Not away while it is connecting: its projects stand as last listed, and the act that follows waits for the link
    if (!m.reachable && m.attemptUnderWay && !tried) return { projects: lastProjects(m), away }
    if (!m.reachable) return { projects: mirrored(awayFact(m)), away }
    try {
      const list = await boundedAsk(m, 'projects.list', {})
      return { projects: (Array.isArray(list) ? list : []).map((raw) => projectOf(m, raw)).filter((p): p is LinkedProject => p !== null), away }
    } catch (err) {
      return { projects: mirrored(acrossFailure(m, err)), away }
    }
  }
  /** Whether `ref` names machine `m`: `<machine>/<name>` by its name or id, or a qualified id (`<machine id>.<id>`) */
  const qualifiedWith = (m: MirroredMachine, ref: string): boolean => {
    const slash = ref.indexOf('/')
    const prefix = slash > 0 ? ref.slice(0, slash).trim().toLowerCase() : null
    return prefix === m.id || prefix === m.name.toLowerCase() || ref.startsWith(`${m.id}.`)
  }
  /** Whether the project wanted as `need` is on machine `m`, as far as the mirror tells: its machine is named, or a project of it by that id or name */
  const needs = (m: MirroredMachine, need: ProjectNeed): boolean => {
    if (need.machineId === m.id) return true
    const ref = need.ref?.trim()
    if (!ref) return false
    if (qualifiedWith(m, ref)) return true
    return lastProjects(m).some((p) => p.id === ref || p.name.toLowerCase() === ref.toLowerCase())
  }

  /**
   * A down machine tried for a name nobody could place (`anyDown`, #1547), when, and the wait that is still going. Inside the
   * machine's call window (`callWindowMs`) a call joins that wait or, once it is over, is answered at once, so a run of
   * unknown names waits on a machine once, not once each: `reachForCall` joins any attempt under way without a window of its
   * own. The window runs from the guess, whether the wait started an attempt or only joined one under way: a guess is a
   * wait, and what the person can do about a typo is the same either way
   */
  const guessed = new Map<string, { at: number; wait: Promise<void> | null }>()
  const guess = async (m: MirroredMachine): Promise<void> => {
    const g = guessed.get(m.id)
    if (g && Date.now() - g.at < m.callWindowMs) return g.wait ?? undefined
    const entry: { at: number; wait: Promise<void> | null } = { at: Date.now(), wait: null }
    entry.wait = port.reach(m.id).then(() => undefined).finally(() => {
      entry.wait = null
    })
    guessed.set(m.id, entry)
    return entry.wait
  }

  /**
   * Every machine's projects, each machine asked within `lookupMs` (#700). One that cannot be asked gives what the headers
   * mirror last held, each project marked `away` with why. A name looked up goes through this too, so a stalled link holds
   * it up no longer than it holds the list, and a project there is found as away, never as missing.
   *
   * With `need`, the machines the act needs that are down are tried first (#1532, `settleForCall`) and listed again after: only
   * those. A list does not wait on a machine the act does not need, nor on an attempt to one (it never did).
   * `need.anyDown` with `need.prior` (#1547): the caller found a bare name nowhere in its first answer, `prior`, so the mirror
   * cannot say where it is (it is empty after a restart, or older than the project): every down machine is a candidate,
   * once per window (`guess`). Nothing else is asked again: the machines that are up, and those that did not answer, stand
   * as `prior` held them, and a name that is qualified (`<machine or hub>/<name>`, a machine's id) is answered by `prior`
   * whole, its machine having been tried by the first lookup
   */
  const everyProject: LinkedSessions['projects'] = async (need) => {
    const all = [...machines()]
    const ref = need?.ref?.trim()
    const bare = !!ref && !ref.includes('/') && !all.some((m) => qualifiedWith(m, ref))
    const anyDown = !!need?.anyDown && bare
    const prior = need?.prior
    if (prior && !anyDown) return prior
    const named = (m: MirroredMachine): boolean => !!need && needs(m, need)
    const wanted = all.filter((m) => !m.reachable && (anyDown || named(m)))
    // A machine the act needs is listed after its attempt, once: the others are listed meanwhile
    const parts = await Promise.all(
      all.map(async (m): Promise<Listed> => {
        if (wanted.includes(m)) {
          await (anyDown && !named(m) ? guess(m) : port.reach(m.id))
          return projectsOf(m, true)
        }
        if (prior) return { projects: prior.projects.filter((p) => p.machineId === m.id), away: prior.away.filter((a) => a.machineId === m.id) }
        return projectsOf(m)
      }),
    )
    return { projects: parts.flatMap((p) => p.projects), away: parts.flatMap((p) => p.away), machines: all.map((m) => ({ machine: m.name, machineId: m.id })) }
  }

  return {

    async updateSettings(sessionId, s) {
      // The machine refuses a session it hides from the hub (its Assistant) as one it does not share (`directedFromHub`)
      const r = await viaSession(sessionId, async (m) => ({ raw: await port.call('agents.updateSettings', { sessionId, ...s, by: 'assistant' }), m }))
      if (!r.ok) return r
      // The machine's answer, read with the method's result schema (data from outside the process)
      const info = RpcMethods['agents.updateSettings'].result.safeParse(r.raw)
      return info.success ? { ok: true, info: info.data } : refusal({ fact: 'unreadable', computer: r.m.name })
    },

    projects: everyProject,

    async createSession(project, opts) {
      const [m, refused] = findProject(project.id)
      if (!m) return refused
      const tool = opts.tool ?? project.defaultTool
      if (!tool) return refusal({ fact: 'no_tool', computer: m.name })
      const made = await attempt(m, async () => ({
        raw: await port.call('agents.createSession', {
          projectId: project.id,
          cwd: project.path,
          tool,
          // The caller's cap (#838): never above the seat that asked, `HOST_DEFAULT_PRESET` when it says nothing
          permissionPreset: opts.preset ?? HOST_DEFAULT_PRESET,
          ...(opts.model ? { model: opts.model } : {}),
          ...(opts.effort ? { effort: opts.effort } : {}),
          ...(opts.worktreeBranch ? { worktree: true, worktreeBranch: opts.worktreeBranch } : {}),
          ...(opts.agentDepth ? { agentDepth: opts.agentDepth } : {}),
          // The caller's preset carried across (#1273): the machine starts it under `auto` only as its own switch allows
          ...(opts.callerPreset ? { fromHub: { callerPreset: opts.callerPreset } } : {}),
        }),
      }))
      if (!made.ok) return made
      const info = RpcMethods['agents.createSession'].result.safeParse(made.raw)
      if (!info.success) return refusal({ fact: 'unreadable', computer: m.name })
      const { id, name, permissionPreset, worktreeBase } = info.data
      return attempt(m, async () => {
        if (opts.name) await port.call('sessions.rename', { sessionId: id, name: opts.name })
        return { sessionId: id, name: opts.name ?? name, preset: permissionPreset, ...(worktreeBase ? { worktreeBase: oneLineText(worktreeBase) } : {}) }
      })
    },

    async hubAuto(machineId) {
      // Within the lookup bound like the reads here: a machine that never answers is a refusal, not a call that waits for the client's own limit
      const r = await viaMachine(machineId, async (m) => ({ state: await options.readHubAuto((method, params) => boundedAsk(m, method, params)), machine: m.name }))
      if (!r.ok) return r
      return { ok: true, allowed: r.state === 'on' }
    },

    origin(project) {
      return viaProject(project.id, async (m) => ({ raw: await port.call('projects.origin', { projectId: project.id }), m })).then((r) => {
        if (!r.ok) return r
        // The machine's answer, read with the method's result schema: one that does not parse is `unreadable`, not "no origin"
        const read = RpcMethods['projects.origin'].result.safeParse(r.raw)
        return read.success ? { ok: true as const, origin: read.data.origin } : refusal({ fact: 'unreadable', computer: r.m.name })
      })
    },

    interrupt(sessionId, by) {
      return viaSession(sessionId, async () => {
        await port.call('agents.interrupt', { sessionId, ...(by ? { by } : {}) })
        return {}
      })
    },

    async deleteSession(sessionId) {
      let starred = false
      const r = await viaSession(sessionId, async () => {
        try {
          await port.call('agents.deleteSession', { sessionId })
        } catch (e) {
          // The fact, not the machine's sentence: the hub words it (W24)
          if (!isStarred(e)) throw e
          starred = true
        }
        return {}
      })
      return starred ? { ok: false, starred: true } : r
    },

    machineLinked(machineId) {
      return !!machineById(machineId)
    },

    machineNamed(ref) {
      const wanted = ref.trim().toLowerCase()
      for (const m of machines()) if (m.id === wanted || m.name.toLowerCase() === wanted) return { id: m.id, name: m.name }
      return null
    },

    async previewProject(machineId, spec) {
      const [m, refused] = findMachineRef(machineId)
      if (!m) return refused
      const r = await attempt(m, async () => ({ raw: await port.call('projects.createPreview', { ...spec, machine: m.id }) }))
      if (!r.ok) return r
      const preview = RpcMethods['projects.createPreview'].result.safeParse(r.raw)
      if (!preview.success) return refusal({ fact: 'unreadable', computer: m.name })
      const { error } = preview.data
      if (error || !preview.data.path) return { ok: false, error: oneLineText(error ?? 'Give a name for the folder') }
      const path = onePath(preview.data.path)
      // A clone named by its repository: the folder the machine would make names it
      return { ok: true, name: spec.name.trim() || (path.split(/[\\/]/).pop() ?? path), path }
    },

    async createProject(machineId, spec) {
      return projectMade('projects.create', await viaMachine(machineId, async (m) => ({ raw: await port.call('projects.create', { ...spec, machine: m.id }), m })))
    },

    async inspectFolder(machineId, path) {
      const [m, refused] = findMachineRef(machineId)
      if (!m) return refused
      const r = await attempt(m, async () => ({ raw: await port.call('projects.inspect', { path, machine: m.id }) }))
      if (!r.ok) return r
      const facts = RpcMethods['projects.inspect'].result.safeParse(r.raw)
      if (!facts.success) return refusal({ fact: 'unreadable', computer: m.name })
      const project = facts.data.project
      return {
        ok: true,
        facts: { ...facts.data, path: onePath(facts.data.path), origin: facts.data.origin === null ? null : oneLineText(facts.data.origin, 500), project: project ? { id: project.id, name: oneLineText(project.name) } : null },
      }
    },

    async addProject(machineId, path) {
      return projectMade('projects.add', await viaMachine(machineId, async (m) => ({ raw: await port.call('projects.add', { path, machine: m.id }), m })))
    },

    readerFacts(sessionId) {
      const found = at(sessionId)
      if (!found) return null
      const m = found.machine
      // A session the window does not show is read too (`unshown`, #1941); an Assistant never
      const s = (m.lastKnown('sessions') ?? []).find((x) => isObj(x) && x.id === found.id) ?? m.unshown(found.id)
      if (!isObj(s) || isAssistantKind(s.kind)) return null
      const projectId = projectIdOf(s)
      if (projectId === null) return { trusted: true }
      const p = (m.lastKnown('projects') ?? []).find((x) => isObj(x) && x.id === projectId)
      return { trusted: isObj(p) && p.trusted === true }
    },

    mirrored() {
      return [...machines()].flatMap((m) =>
        [...(m.lastKnown('sessions') ?? []), ...(m.allUnshown())].flatMap((s) =>
          isObj(s) && typeof s.id === 'string'
            ? [{ id: m.q.id(s.id), name: oneLineText(s.name), project: typeof s.projectId === 'string' ? s.projectId : null, state: oneLineText(s.state, 40), machine: m.name, isAssistant: isAssistantKind(s.kind), startedBy: typeof s.askedBy === 'string' ? m.q.id(s.askedBy) : null, parentSessionId: typeof s.parentSessionId === 'string' ? m.q.id(s.parentSessionId) : null, ...(s.starred === true ? { starred: true } : {}), ...(typeof s.lastActive === 'number' ? { lastActive: s.lastActive } : {}) }]
            : [],
        ),
      )
    },

    describe(sessionId) {
      const found = at(sessionId)
      if (!found) return null
      const m = found.machine
      const s = (m.lastKnown('sessions') ?? []).find((x) => isObj(x) && x.id === found.id)
      if (!isObj(s)) return null
      const projectName = options.listedProject(projectIdOf(s), (id) => {
        const p = (m.lastKnown('projects') ?? []).find((x) => isObj(x) && x.id === id)
        return isObj(p) ? oneLineText(p.name) : undefined
      })
      return { name: oneLineText(s.name), project: `${projectName} on ${m.name}`, projectName }
    },

    async list() {
      const perMachine = await Promise.all(
        [...machines()].map(async (m) => {
          if (!m.reachable) return lastKnown(m)
          try {
            // Bounded like a lookup (#984): every session's list waits on the slowest machine otherwise
            return rows(m, await boundedAsk(m, 'host.sessions', {}))
          } catch {
            return lastKnown(m)
          }
        }),
      )
      return perMachine.flat()
    },

    machineOf(sessionId) {
      return owner(sessionId)?.name ?? null
    },

    async read(sessionId, limit, opts) {
      const toolMode = toolLinesOf(opts?.tools)
      const r = await viaSession(
        sessionId,
        async (m): Promise<{ state: string; lines: string[]; name?: string; trusted: boolean } | { unreadable: string }> => {
          const answer = await m.ask('host.readSession', {
            sessionId: m.q.strip(sessionId, 'The session'),
            ...(limit !== undefined ? { limit } : {}),
            ...(opts?.around !== undefined ? { around: opts.around } : {}),
            ...(opts?.tools !== undefined ? { toolLines: toolMode } : {}),
            ...(opts?.maxChars !== undefined ? { maxChars: budgetOf(opts.maxChars) } : {}),
            ...(opts?.before !== undefined ? { before: opts.before } : {}),
            ...(opts?.from !== undefined ? { from: opts.from } : {}),
          })
          const r = HostReadSessionResult.safeParse(answer)
          if (!r.success) return { unreadable: m.name }
          // The held bounds apply to every answer, a machine's own too: tool lines left out for `none`, then the budget
          const all = r.data.lines
          const kept = toolMode === 'none' ? all.filter((l) => !isToolLine(l)) : all
          // An `around` read: where the spot is in the machine's window, which it centres on it when lines come before it
          const spot = Math.min(Math.floor(Math.min(limit ?? 40, 200) / 2), all.length - 1)
          const around = opts?.around !== undefined && opts.before === undefined && opts.from === undefined
          const center = !around ? null : Math.min(toolMode === 'none' ? all.slice(0, spot).filter((l) => !isToolLine(l)).length : spot, kept.length - 1)
          const lines = fitMachineLines(kept, budgetOf(opts?.maxChars), center, options.texts)
          const { name, trusted } = r.data
          return { state: oneLineText(r.data.state, 40), lines: lines.map(fencedLine), ...(name !== undefined ? { name: oneLineText(name) } : {}), trusted }
        },
      )
      if (!r.ok) return r
      return 'unreadable' in r ? refusal({ fact: 'unreadable', computer: r.unreadable }) : r
    },

    async recall(query, limit) {
      const notSearched: AcrossFact[] = []
      const hits = await Promise.all(
        [...machines()].map(async (m): Promise<RecallHit[]> => {
          if (!m.reachable) {
            notSearched.push(awayFact(m))
            return []
          }
          try {
            const answer = await boundedAsk(m, 'host.recall', { query, ...(limit !== undefined ? { limit } : {}) })
            if (!Array.isArray(answer)) return []
            const out: RecallHit[] = []
            for (const raw of answer) {
              const h = HostRecallHit.safeParse(raw)
              if (!h.success || !SessionId.safeParse(h.data.sessionId).success || !Number.isSafeInteger(h.data.seq)) continue
              out.push({
                sessionId: m.q.id(h.data.sessionId),
                session: oneLineText(h.data.session),
                project: oneLineText(h.data.project),
                snippet: h.data.snippet,
                seq: h.data.seq,
                ...(h.data.at ? { at: oneLineText(h.data.at, 40) } : {}),
                machine: m.name,
              })
            }
            return limit === undefined ? out : out.slice(0, limit)
          } catch (err) {
            notSearched.push(acrossFailure(m, err))
            return []
          }
        }),
      )
      return { hits, notSearched }
    },
  }
}
