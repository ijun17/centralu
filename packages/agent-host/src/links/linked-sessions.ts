import { BackgroundTask, HostReadSessionResult, RpcMethods, HostRecallHit, HostSessionRow, Interruption, oneLineText, SessionId, ToolName, isAssistantKind, errorMessage } from '@cc/protocol'
import { type AcrossRefusal, type LinkedProject, type LinkedSessions, type OrchestratedSession, type ProjectNeed, type RecallHit } from '../adapters/contract.js'
import type { AcrossFact } from '../mail/across-fact.js'
import { budgetOf, fitMachineLines, toolLinesOf } from '../sessions/session-lines.js'
import type { SessionTexts } from '../sessions/session-texts.js'
import { askHubAuto } from './hub-auto.js'
import { findMachine, qualifiedMachine } from './machine-ids.js'
import { listedProject } from '../sessions/listed-project.js'
import { LOOKUP_MS, settleForCall } from './machine-reach.js'
import type { RoutedMachine, RpcHandler } from './router.js'
import { asObj, isObj, tryParseJson, trustedJsonText } from '../json-value.js'
import { durationText, withTimeout } from '../timing.js'
import { reasonWord, refusedReason, rpcError, sessionNotFound } from '../rpc-error.js'
import { isStarred } from '../sessions/starred.js'
import { projectRefusalOf } from '../dev-services/project-refusals.js'

/** A machine's last-known session row's project id, which arrives unchecked */
const projectIdOf = (s: Record<string, unknown>): string | null => (typeof s.projectId === 'string' ? s.projectId : null)

/** Without a router (the reading tests), nothing that acts is reachable */
const notRouted: RpcHandler = async (method) => {
  throw rpcError(`${method} cannot reach a linked machine here`)
}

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

/** Long enough for any name a person or the auto-namer gives (60 characters plus a suffix), short enough to stay a label */
const LABEL_MAX = 200

/** What breaks a line, or is not text, as `oneLineText` reads it: control and format characters, and the line separators */
const NOT_ONE_LINE = /[\p{Cc}\p{Cf}\u2028\u2029]/u

/** One line of a machine's text (`oneLineText`, #428), cut to a label's length */
function oneLine(value: unknown, max = LABEL_MAX): string {
  return oneLineText(value, max)
}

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
  return oneLine(errorMessage(err), Infinity)
}

/** A machine that is down, as a fact (`AcrossFact` away) */
const awayFact = (m: RoutedMachine): AcrossFact => ({ fact: 'away', computer: m.name, ...(m.waitsForPerson ? { waitsForPerson: true as const } : m.connectAttempt ? { attempt: m.connectAttempt } : {}) })

/**
 * A call to a machine that failed, as a fact. The router's unreachable machine is away; an error with a code of its own (the machine's answer, or
 * the hub's own check on its behalf) is refused by that code, or by its reason for `refused` (protocol.md §5), never its sentence (design §10).
 * Anything else (coded `internal`, or no code: a git or OS error there, the link dropping mid-call, no answer in time) has no word for why, so its
 * cause is what the agent needs (owner 12-05 Q2: a failure answers the error as it is): the one the machine's error carries (`data.cause`, a
 * start's), else the error's own text
 */
function failed(m: RoutedMachine, err: unknown): AcrossFact {
  const e = asObj(err)
  const data = asObj(e.data)
  const reason = refusedReason(err)
  if (reason === 'unreachable' || reason === 'closed') return awayFact(m)
  if (reason === 'no_answer') return { fact: 'no_answer', computer: m.name, within: typeof data.within === 'number' ? data.within : null }
  if (reason === 'dropped') return { fact: 'dropped', computer: m.name }
  const why = e.code === 'refused' ? (reason ?? 'refused') : e.code === 'internal' ? null : reasonWord(e.code)
  // A refusal's fact is the one the machine sent (`data`), checked where the call's owner reads it (`projectRefusalOf`)
  if (why) return e.code === 'refused' && reason ? { fact: 'refused', computer: m.name, why, data: e.data } : { fact: 'refused', computer: m.name, why }
  return { fact: 'failed', computer: m.name, cause: typeof data.cause === 'string' ? oneLine(data.cause, Infinity) : cause(err) }
}

/**
 * `route` is the hub's router (`router.ts`): a call in the hub's terms, sent to the machine its ids name and answered
 * qualified. The reads go to each machine directly; acting on a session or a project goes through the router, so it is
 * the same call, with the same rewriting, that the hub's window makes.
 */
export function linkedSessions(
  machines: () => Iterable<RoutedMachine>,
  route: RpcHandler = notRouted,
  /**
   * How long resolving a project name waits for one machine's project list (`lookupMs`; tests shorten it), and the words of a read cut to fit,
   * which the host plugs in (design §10: the lower modules get their texts from the host's wiring)
   */
  options: { lookupMs?: number; texts: Pick<SessionTexts, 'machineReadStopped'> },
): LinkedSessions {
  const lookupMs = options.lookupMs ?? LOOKUP_MS
  const owner = (qualifiedId: string): RoutedMachine | null => qualifiedMachine(machines(), qualifiedId)?.machine ?? null
  const machineById = (id: string): RoutedMachine | null => findMachine(machines(), id)
  const refusal = (said: AcrossFact): AcrossRefusal => ({ ok: false, said })
  /** The router's call on a machine tried first if it is down (`settleForCall`); its failure as a fact */
  const attempt = async <T>(m: RoutedMachine, run: () => Promise<T>): Promise<({ ok: true } & T) | AcrossRefusal> => {
    await settleForCall(m)
    if (!m.reachable) return refusal(awayFact(m))
    try {
      return { ok: true, ...(await run()) }
    } catch (err) {
      return refusal(failed(m, err))
    }
  }
  /**
   * The machine an id names, or the refusal that none of the linked machines does (by a session's id, a project's id, or a
   * machine's own): `find` for a method that checks at its top, `via` to make the call as an `attempt`
   */
  const reaching = (find: (id: string) => RoutedMachine | null, none: (id: string) => AcrossFact) => {
    const found = (id: string): readonly [RoutedMachine, null] | readonly [null, AcrossRefusal] => {
      const m = find(id)
      return m ? [m, null] : [null, refusal(none(id))]
    }
    const via = async <T>(id: string, run: (m: RoutedMachine) => Promise<T>) => {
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
  const projectMade = (method: 'projects.create' | 'projects.add', r: ({ ok: true; raw: unknown; m: RoutedMachine }) | AcrossRefusal) => {
    if (!r.ok) return r
    const p = RpcMethods[method].result.safeParse(r.raw)
    if (!p.success) return refusal({ fact: 'unreadable', computer: r.m.name })
    return { ok: true as const, projectId: p.data.id, name: oneLine(p.data.name), path: onePath(p.data.path) }
  }
  /** What a machine answers to a list method, as an array: none when it did not answer with a list */
  const listOf = async (m: RoutedMachine, method: 'sessions.list' | 'projects.list'): Promise<unknown[]> => {
    const list = await m.call(method, {})
    return Array.isArray(list) ? (list as unknown[]) : []
  }
  /** The row of a machine's session list that `id` (the machine's own, stripped) names */
  const rowOf = async (m: RoutedMachine, id: string): Promise<unknown> => (await listOf(m, 'sessions.list')).find((s) => isObj(s) && s.id === id)
  /** A machine's answer within `lookupMs` (#700): past it, an error that says so (`notWithin`) */
  const boundedAsk = (m: RoutedMachine, method: string, params: unknown): Promise<unknown> => withTimeout(m.call(method, params), lookupMs, notWithin)
  /** A project row a machine answered, in the hub's terms; null when it is not a project row */
  const projectOf = (m: RoutedMachine, raw: unknown): LinkedProject | null => {
    const p = m.q.project(raw)
    if (!isObj(p) || typeof p.id !== 'string' || typeof p.path !== 'string' || !SessionId.safeParse(p.id).success) return null
    const tool = ToolName.nullable().safeParse(p.defaultTool ?? null)
    if (!tool.success) return null
    return {
      id: p.id,
      name: oneLine(p.name),
      path: onePath(p.path),
      defaultTool: tool.data,
      machine: m.name,
      machineId: m.id,
      ...(typeof p.trusted === 'boolean' ? { trusted: p.trusted } : {}),
    }
  }

  /** A machine's projects as the headers mirror last held them, in the hub's terms */
  const lastProjects = (m: RoutedMachine): LinkedProject[] =>
    (m.lastKnown('projects') ?? []).map((raw) => projectOf(m, raw)).filter((p): p is LinkedProject => p !== null)

  /** The machine's rows as it answered them, in the hub's terms. A row that does not parse, or whose id is not an id, is left out */
  const rows = (m: RoutedMachine, answer: unknown): OrchestratedSession[] => {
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
        name: oneLine(s.name),
        project: oneLine(s.project),
        state: oneLine(s.state, 40),
        tool: oneLine(s.tool, 40),
        ...(s.merged ? { merged: true } : {}),
        ...(s.pr ? { pr: { number: s.pr.number, state: oneLine(s.pr.state, 20) } } : {}),
        preview: s.preview,
        ...(s.lastActive ? { lastActive: oneLine(s.lastActive, 40) } : {}),
        ...(cut.get(s.sessionId) ? { interruption: cut.get(s.sessionId) } : {}),
        machine: m.name,
      })
    }
    return out
  }

  /** Each session's `interruption` as the machine's headers last held it, by its own id (#2146) */
  const interruptions = (m: RoutedMachine): Map<string, Interruption> => {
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
  const lastKnown = (m: RoutedMachine): OrchestratedSession[] => {
    const projects = new Map<string, string>()
    for (const p of m.lastKnown('projects') ?? []) if (isObj(p) && typeof p.id === 'string') projects.set(p.id, oneLine(p.name))
    const out: OrchestratedSession[] = []
    for (const s of m.lastKnown('sessions') ?? []) {
      if (!isObj(s) || m.hides(s) || typeof s.id !== 'string' || !SessionId.safeParse(s.id).success) continue
      out.push({
        sessionId: m.q.id(s.id),
        name: oneLine(s.name),
        project: listedProject(projectIdOf(s), (id) => projects.get(id)),
        state: oneLine(s.state, 40),
        tool: oneLine(s.tool, 40),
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
  const projectsOf = async (m: RoutedMachine, tried = false): Promise<Listed> => {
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
      return { projects: mirrored(failed(m, err)), away }
    }
  }
  /** Whether `ref` names machine `m`: `<machine>/<name>` by its name or id, or a qualified id (`<machine id>.<id>`) */
  const qualifiedWith = (m: RoutedMachine, ref: string): boolean => {
    const slash = ref.indexOf('/')
    const prefix = slash > 0 ? ref.slice(0, slash).trim().toLowerCase() : null
    return prefix === m.id || prefix === m.name.toLowerCase() || ref.startsWith(`${m.id}.`)
  }
  /** Whether the project wanted as `need` is on machine `m`, as far as the mirror tells: its machine is named, or a project of it by that id or name */
  const needs = (m: RoutedMachine, need: ProjectNeed): boolean => {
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
  const guess = async (m: RoutedMachine): Promise<void> => {
    const g = guessed.get(m.id)
    if (g && Date.now() - g.at < (m.callWindowMs ?? 0)) return g.wait ?? undefined
    const entry: { at: number; wait: Promise<void> | null } = { at: Date.now(), wait: null }
    entry.wait = settleForCall(m).finally(() => {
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
    const named = (m: RoutedMachine): boolean => !!need && needs(m, need)
    const wanted = all.filter((m) => !m.reachable && (anyDown || named(m)))
    // A machine the act needs is listed after its attempt, once: the others are listed meanwhile
    const parts = await Promise.all(
      all.map(async (m): Promise<Listed> => {
        if (wanted.includes(m)) {
          await (anyDown && !named(m) ? guess(m) : settleForCall(m))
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
      const r = await viaSession(sessionId, async (m) => {
        // Not a session the machine hides from the hub (its Assistant, a coordinator): a machine from before it refuses one too would change it
        if (m.hides(await rowOf(m, m.q.strip(sessionId, 'The session')))) throw sessionNotFound(sessionId)
        return { raw: await route('agents.updateSettings', { sessionId, ...s, by: 'assistant' }), m }
      })
      if (!r.ok) return r
      // The machine's answer, read with the method's result schema (data from outside the process)
      const info = RpcMethods['agents.updateSettings'].result.safeParse(r.raw)
      return info.success ? { ok: true, info: info.data } : refusal({ fact: 'unreadable', computer: r.m.name })
    },

    projects: everyProject,

    async lastActive() {
      // An older build, a slow or a failed answer lists no time; the machine's minute is UTC (transcript-view.ts lastActiveOf)
      const each = await Promise.all([...machines()].filter((m) => m.reachable).map((m) => boundedAsk(m, 'host.sessions', {}).then((a) => rows(m, a), () => [])))
      return Object.fromEntries(each.flat().flatMap((r) => {
        const at = r.lastActive ? Date.parse(`${r.lastActive.replace(' ', 'T')}:00Z`) : NaN
        return Number.isNaN(at) ? [] : [[r.sessionId, at]]
      }))
    },

    async createSession(project, opts) {
      const [m, refused] = findProject(project.id)
      if (!m) return refused
      const tool = opts.tool ?? project.defaultTool
      if (!tool) return refusal({ fact: 'no_tool', computer: m.name })
      const made = await attempt(m, async () => ({
        raw: await route('agents.createSession', {
          projectId: project.id,
          cwd: project.path,
          tool,
          // The caller's cap (#838): never above the seat that asked, `normal` when it says nothing
          permissionPreset: opts.preset ?? 'normal',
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
        if (opts.name) await route('sessions.rename', { sessionId: id, name: opts.name })
        return { sessionId: id, name: opts.name ?? name, preset: permissionPreset, ...(worktreeBase ? { worktreeBase: oneLine(worktreeBase, 600) } : {}) }
      })
    },

    async hubAuto(machineId) {
      // Within the lookup bound like the reads here: a machine that never answers is a refusal, not a call that waits for the client's own limit
      const r = await viaMachine(machineId, async (m) => ({ state: await askHubAuto((method, params) => boundedAsk(m, method, params)), machine: m.name }))
      if (!r.ok) return r
      return r.state === 'older' ? refusal({ fact: 'older', computer: r.machine }) : { ok: true, allowed: r.state === 'on' }
    },

    origin(project) {
      return viaProject(project.id, async (m) => ({ raw: await route('projects.origin', { projectId: project.id }), m })).then((r) => {
        if (!r.ok) return r
        // The machine's answer, read with the method's result schema: one that does not parse is `unreadable`, not "no origin"
        const read = RpcMethods['projects.origin'].result.safeParse(r.raw)
        return read.success ? { ok: true as const, origin: read.data.origin } : refusal({ fact: 'unreadable', computer: r.m.name })
      })
    },

    interrupt(sessionId, by) {
      return viaSession(sessionId, async () => {
        await route('agents.interrupt', { sessionId, ...(by ? { by } : {}) })
        return {}
      })
    },

    async deleteSession(sessionId) {
      let starred = false
      const r = await viaSession(sessionId, async () => {
        try {
          await route('agents.deleteSession', { sessionId })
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

    async backgroundTasks(machineId) {
      const m = machineById(machineId)
      if (!m || !m.reachable) return null
      try {
        const out: { sessionId: string; tasks: BackgroundTask[] }[] = []
        for (const raw of await listOf(m, 'sessions.list')) {
          if (!isObj(raw) || typeof raw.id !== 'string' || !SessionId.safeParse(raw.id).success) continue
          const tasks = (Array.isArray(raw.backgroundTasks) ? raw.backgroundTasks : []).flatMap((t) => {
            const parsed = BackgroundTask.safeParse(t)
            return parsed.success ? [parsed.data] : []
          })
          out.push({ sessionId: m.q.id(raw.id), tasks })
        }
        return out
      } catch {
        return null
      }
    },

    machineNamed(ref) {
      const wanted = ref.trim().toLowerCase()
      for (const m of machines()) if (m.id === wanted || m.name.toLowerCase() === wanted) return { id: m.id, name: m.name }
      return null
    },

    async previewProject(machineId, spec) {
      const [m, refused] = findMachineRef(machineId)
      if (!m) return refused
      const r = await attempt(m, async () => ({ raw: await route('projects.createPreview', { ...spec, machine: m.id }) }))
      if (!r.ok) return r
      const preview = RpcMethods['projects.createPreview'].result.safeParse(r.raw)
      if (!preview.success) return refusal({ fact: 'unreadable', computer: m.name })
      const { error, refusal: fact } = preview.data
      // The machine's fact; one from before it sent one gives its sentence as the cause
      if (fact) return { ok: false, refusal: projectRefusalOf(fact) }
      if (error) return { ok: false, refusal: { reason: 'failed', cause: oneLine(error, Infinity) } }
      if (!preview.data.path) return { ok: false, refusal: { reason: 'bad_name', name: '', problem: 'empty' } }
      const path = onePath(preview.data.path)
      // A clone named by its repository: the folder the machine would make names it
      return { ok: true, name: spec.name.trim() || (path.split(/[\\/]/).pop() ?? path), path }
    },

    async createProject(machineId, spec) {
      return projectMade('projects.create', await viaMachine(machineId, async (m) => ({ raw: await route('projects.create', { ...spec, machine: m.id }), m })))
    },

    async inspectFolder(machineId, path) {
      const [m, refused] = findMachineRef(machineId)
      if (!m) return refused
      const r = await attempt(m, async () => ({ raw: await route('projects.inspect', { path, machine: m.id }) }))
      if (!r.ok) return r
      const facts = RpcMethods['projects.inspect'].result.safeParse(r.raw)
      if (!facts.success) return refusal({ fact: 'unreadable', computer: m.name })
      const project = facts.data.project
      return {
        ok: true,
        facts: { ...facts.data, path: onePath(facts.data.path), origin: facts.data.origin === null ? null : oneLine(facts.data.origin, 500), project: project ? { id: project.id, name: oneLine(project.name) } : null },
      }
    },

    async addProject(machineId, path) {
      return projectMade('projects.add', await viaMachine(machineId, async (m) => ({ raw: await route('projects.add', { path, machine: m.id }), m })))
    },

    readerFacts(sessionId) {
      const at = qualifiedMachine(machines(), sessionId)
      if (!at) return null
      const m = at.machine
      // A coordinator is read too, though the window does not show it (#1941); an Assistant never
      const s = (m.lastKnown('sessions') ?? []).find((x) => isObj(x) && x.id === at.id) ?? m.unshown?.(at.id)
      if (!isObj(s) || isAssistantKind(s.kind)) return null
      const projectId = projectIdOf(s)
      if (projectId === null) return { trusted: true }
      const p = (m.lastKnown('projects') ?? []).find((x) => isObj(x) && x.id === projectId)
      return { trusted: isObj(p) && p.trusted === true }
    },

    mirrored() {
      return [...machines()].flatMap((m) =>
        [...(m.lastKnown('sessions') ?? []), ...(m.allUnshown?.() ?? [])].flatMap((s) =>
          isObj(s) && typeof s.id === 'string'
            ? [{ id: m.q.id(s.id), name: oneLine(s.name), project: typeof s.projectId === 'string' ? s.projectId : null, state: oneLine(s.state, 40), machine: m.name, isAssistant: isAssistantKind(s.kind), startedBy: typeof s.askedBy === 'string' ? m.q.id(s.askedBy) : null, ...(s.starred === true ? { starred: true } : {}) }]
            : [],
        ),
      )
    },

    describe(sessionId) {
      const at = qualifiedMachine(machines(), sessionId)
      if (!at) return null
      const m = at.machine
      const s = (m.lastKnown('sessions') ?? []).find((x) => isObj(x) && x.id === at.id)
      if (!isObj(s)) return null
      const projectName = listedProject(projectIdOf(s), (id) => {
        const p = (m.lastKnown('projects') ?? []).find((x) => isObj(x) && x.id === id)
        return isObj(p) ? oneLine(p.name) : undefined
      })
      return { name: oneLine(s.name), project: `${projectName} on ${m.name}`, projectName }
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
        async (m): Promise<{ state: string; lines: string[] } | { unreadable: string }> => {
          const answer = await m.call('host.readSession', {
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
          return { state: oneLine(r.data.state, 40), lines: lines.map(fencedLine) }
        },
      )
      if (!r.ok) return r
      return 'unreadable' in r ? refusal({ fact: 'unreadable', computer: r.unreadable }) : { ok: true, state: r.state, lines: r.lines }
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
                session: oneLine(h.data.session),
                project: oneLine(h.data.project),
                snippet: h.data.snippet,
                seq: h.data.seq,
                ...(h.data.at ? { at: oneLine(h.data.at, 40) } : {}),
                machine: m.name,
              })
            }
            return limit === undefined ? out : out.slice(0, limit)
          } catch (err) {
            notSearched.push(failed(m, err))
            return []
          }
        }),
      )
      return { hits, notSearched }
    },
  }
}
