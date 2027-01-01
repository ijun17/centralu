import { HostReadSessionResult, RpcMethods, HostRecallHit, HostSessionRow, Interruption, HIDDEN_CHARS, oneLineText, oneLinePath, SessionId, isAssistantKind, displayName, saidState, SessionInfo, unheard } from '@cc/protocol'
import type { AcrossRefusal, LinkedProject, LinkedSessions, OrchestratedSession, ProjectNeed, RecallHit } from '../../kernel/linked-sessions.js'
import type { AcrossFact } from '../../kernel/across-fact.js'
import { budgetOf, fitMachineLines, toolLinesOf } from '../session-lines.js'
import type { SessionTexts } from '../session-texts.js'
import type { SessionProjects } from '../../projects/port.js'
import { CAUSE_MAX, LOOKUP_MS, acrossFailure, awayFact, findMachine, qualifiedMachine, type LinkPort, type MachineRead, type MirroredMachine } from '../../links/link-port.js'
import { isObj, tryParseJson, trustedJsonText } from '../../kernel/json-value.js'
import { durationText, withTimeout } from '../../timing.js'
import { isStarred, rpcError } from '../../kernel/rpc-error.js'

const projectIdOf = (s: Record<string, unknown>): string | null => (typeof s.projectId === 'string' ? s.projectId : null)

const PATH_MAX = 4096

function onePath(value: unknown): string {
  const text = oneLinePath(String(value ?? ''))
  return text.length > PATH_MAX ? `${text.slice(0, PATH_MAX)}…` : text
}

function isToolLine(line: string): boolean {
  const parsed = tryParseJson(line)
  return isObj(parsed) && parsed.role === 'tool'
}

function fencedLine(line: string): string {
  return HIDDEN_CHARS.test(line) ? trustedJsonText(line) : line
}

const notWithin = (ms: number) => rpcError(`did not answer within ${durationText(ms)}`, 'internal', { data: { reason: 'no_answer', within: ms } })

const LOSS_LINES = 5
const LOSS_CHARS = 400

export function linkedSessions(
  port: LinkPort,
  options: { lookupMs?: number; texts: Pick<SessionTexts, 'machineReadStopped'>; listedProject: SessionProjects['listedProject'] },
): LinkedSessions {
  const lookupMs = options.lookupMs ?? LOOKUP_MS
  const machines = () => port.mirror()
  const machineById = (id: string): MirroredMachine | null => findMachine(machines(), id)
  const listed = (m: MirroredMachine, kind: 'sessions' | 'projects', id: unknown): unknown => (m.lastKnown(kind) ?? []).find((x) => isObj(x) && x.id === id)
  const at = (qualifiedId: string): { machine: MirroredMachine; id: string } | null => qualifiedMachine(machines(), qualifiedId)
  const owner = (qualifiedId: string): MirroredMachine | null => at(qualifiedId)?.machine ?? null
  const refusal = (said: AcrossFact): AcrossRefusal => ({ ok: false, said })
  const attempt = async <T>(m: MirroredMachine, run: () => Promise<T>): Promise<({ ok: true } & T) | AcrossRefusal> => {
    const reached = await port.reach(m.id)
    if (!reached) return refusal(awayFact(m))
    if ('away' in reached) return refusal(reached.away)
    try {
      return { ok: true, ...(await run()) }
    } catch (err) {
      return refusal(acrossFailure(m, err))
    }
  }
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
  const [, viaSession] = reaching(owner, () => ({ fact: 'no_session' }))
  const [findMachineRef, viaMachine] = reaching(machineById, (id) => ({ fact: 'unlinked', computer: id }))
  const projectMade = (method: 'projects.create' | 'projects.add', r: ({ ok: true; raw: unknown; m: MirroredMachine }) | AcrossRefusal) => {
    if (!r.ok) return r
    const p = RpcMethods[method].result.safeParse(r.raw)
    if (!p.success) return refusal({ fact: 'unreadable', computer: r.m.name })
    return { ok: true as const, projectId: p.data.id, name: displayName(p.data.name), path: onePath(p.data.path) }
  }
  const boundedAsk = (m: MirroredMachine, method: MachineRead, params: unknown): Promise<unknown> => withTimeout(m.ask(method, params), lookupMs, notWithin)
  const projectOf = (m: MirroredMachine, raw: unknown): LinkedProject | null => {
    const p = m.q.project(raw)
    if (!isObj(p) || typeof p.id !== 'string' || typeof p.path !== 'string' || !SessionId.safeParse(p.id).success) return null
    return {
      id: p.id,
      name: displayName(p.name),
      path: onePath(p.path),
      machine: m.name,
      machineId: m.id,
      ...(typeof p.trusted === 'boolean' ? { trusted: p.trusted } : {}),
      ...(isObj(p.placeOf) && typeof p.placeOf.projectId === 'string' ? { placeOf: p.placeOf.projectId } : {}),
    }
  }

  const lastProjects = (m: MirroredMachine): LinkedProject[] =>
    (m.lastKnown('projects') ?? []).map((raw) => projectOf(m, raw)).filter((p): p is LinkedProject => p !== null)

  const rows = (m: MirroredMachine, answer: unknown): OrchestratedSession[] => {
    if (!Array.isArray(answer)) return []
    const out: OrchestratedSession[] = []
    const cut = interruptions(m)
    for (const raw of answer) {
      const r = HostSessionRow.safeParse(raw)
      if (!r.success || !SessionId.safeParse(r.data.sessionId).success) continue
      const s = r.data
      out.push({
        sessionId: m.q.id(s.sessionId),
        name: displayName(s.name),
        project: displayName(s.project),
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

  const interruptions = (m: MirroredMachine): Map<string, Interruption> => {
    const out = new Map<string, Interruption>()
    for (const s of m.lastKnown('sessions') ?? []) {
      if (!isObj(s) || typeof s.id !== 'string') continue
      const i = Interruption.safeParse(s.interruption)
      if (i.success) out.set(s.id, i.data)
    }
    return out
  }

  const lastKnown = (m: MirroredMachine): OrchestratedSession[] => {
    const projects = new Map<string, string>()
    for (const p of m.lastKnown('projects') ?? []) if (isObj(p) && typeof p.id === 'string') projects.set(p.id, displayName(p.name))
    const out: OrchestratedSession[] = []
    for (const s of m.lastKnown('sessions') ?? []) {
      if (!isObj(s) || m.hides(s) || typeof s.id !== 'string' || !SessionId.safeParse(s.id).success) continue
      out.push({
        sessionId: m.q.id(s.id),
        name: displayName(s.name),
        project: options.listedProject(projectIdOf(s), (id) => projects.get(id)),
        state: oneLineText(saidState({ ...s, state: s.state }), 40),
        tool: oneLineText(s.tool, 40),
        preview: '',
        machine: m.name,
      })
    }
    return out
  }

  type Listed = { projects: LinkedProject[]; away: { machine: string; machineId: string; said: AcrossFact }[] }
  const projectsOf = async (m: MirroredMachine, tried = false): Promise<Listed> => {
    const away: Listed['away'] = []
    const mirrored = (said: AcrossFact): LinkedProject[] => {
      away.push({ machine: m.name, machineId: m.id, said })
      return lastProjects(m).map((p) => ({ ...p, away: said }))
    }
    if (!m.reachable && m.attemptUnderWay && !tried) return { projects: lastProjects(m), away }
    if (!m.reachable) return { projects: mirrored(awayFact(m)), away }
    try {
      const list = await boundedAsk(m, 'projects.list', {})
      return { projects: (Array.isArray(list) ? list : []).map((raw) => projectOf(m, raw)).filter((p): p is LinkedProject => p !== null), away }
    } catch (err) {
      return { projects: mirrored(acrossFailure(m, err)), away }
    }
  }
  const qualifiedWith = (m: MirroredMachine, ref: string): boolean => {
    const slash = ref.indexOf('/')
    const prefix = slash > 0 ? ref.slice(0, slash).trim().toLowerCase() : null
    return prefix === m.id || prefix === m.name.toLowerCase() || ref.startsWith(`${m.id}.`)
  }
  const needs = (m: MirroredMachine, need: ProjectNeed): boolean => {
    if (need.machineId === m.id) return true
    const ref = need.ref?.trim()
    if (!ref) return false
    if (qualifiedWith(m, ref)) return true
    return lastProjects(m).some((p) => p.id === ref || p.name.toLowerCase() === ref.toLowerCase())
  }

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

  const everyProject: LinkedSessions['projects'] = async (need) => {
    const all = [...machines()]
    const ref = need?.ref?.trim()
    const bare = !!ref && !ref.includes('/') && !all.some((m) => qualifiedWith(m, ref))
    const anyDown = !!need?.anyDown && bare
    const prior = need?.prior
    if (prior && !anyDown) return prior
    const named = (m: MirroredMachine): boolean => !!need && needs(m, need)
    const wanted = all.filter((m) => !m.reachable && (anyDown || named(m)))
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

    async updateSettings(sessionId, s, bySession) {
      const r = await viaSession(sessionId, async (m) => ({ raw: await port.call('agents.updateSettings', { sessionId, ...s, by: 'assistant', ...(bySession ? { bySession } : {}) }), m }))
      if (!r.ok) return r
      const info = RpcMethods['agents.updateSettings'].result.safeParse(r.raw)
      return info.success ? { ok: true, info: info.data } : refusal({ fact: 'unreadable', computer: r.m.name })
    },

    projects: everyProject,

    async startAgent(machineId, params) {
      const r = await viaMachine(machineId, async (m) => {
        const where = 'projectId' in params.where ? { projectId: m.q.strip(params.where.projectId, 'The project') } : params.where
        return { raw: await port.call('agents.startForHub', { ...params, where, machine: m.id }), m }
      })
      if (!r.ok) return r
      const made = RpcMethods['agents.startForHub'].result.safeParse(r.raw)
      if (!made.success) return refusal({ fact: 'unreadable', computer: r.m.name })
      const { id, name, tool, note } = made.data
      return { ok: true, sessionId: id, name: displayName(name), tool, ...(note ? { note: oneLineText(note, CAUSE_MAX) } : {}) }
    },

    async handoff(sessionId, tool) {
      const r = await viaSession(sessionId, async (m) => ({ raw: await port.call('agents.handoff', { sessionId, tool, by: 'assistant' }), m }))
      if (!r.ok) return r
      const made = RpcMethods['agents.handoff'].result.safeParse(r.raw)
      if (!made.success) return refusal({ fact: 'unreadable', computer: r.m.name })
      return { ok: true, sessionId: made.data.heir.id, ...(made.data.notePath ? { notePath: onePath(made.data.notePath) } : {}) }
    },

    sessionRow(sessionId) {
      const found = at(sessionId)
      if (!found) return null
      const raw = listed(found.machine, 'sessions', found.id)
      if (!isObj(raw)) return null
      const { q, reachable } = found.machine
      const row = SessionInfo.safeParse(q.session(reachable ? raw : unheard(raw)))
      return row.success ? { ...row.data, unreachable: !reachable } : null
    },

    interrupt(sessionId, by) {
      return viaSession(sessionId, async () => {
        await port.call('agents.interrupt', { sessionId, ...(by ? { by } : {}) })
        return {}
      })
    },

    async deleteSession(sessionId, worktree) {
      let starred = false
      const r = await viaSession(sessionId, async () => {
        try {
          const end = await port.call('agents.deleteSession', { sessionId, ...(worktree ? { worktree, deleteWorktree: worktree === 'delete' } : {}) })
          return { end: RpcMethods['agents.deleteSession'].result.safeParse(end).data ?? null }
        } catch (e) {
          if (!isStarred(e)) throw e
          starred = true
          return { end: null }
        }
      })
      return starred ? { ok: false, starred: true } : r
    },

    async archiveLosses(sessionId) {
      const r = await viaSession(sessionId, async (m) => ({ raw: await port.call('agents.archiveLosses', { sessionId }), m }))
      if (!r.ok) return r
      const lost = RpcMethods['agents.archiveLosses'].result.safeParse(r.raw)
      return lost.success ? { ok: true, asks: lost.data.asks.slice(0, LOSS_LINES).map((line) => `${r.m.name} says: ${oneLineText(line, LOSS_CHARS)}`) } : refusal({ fact: 'unreadable', computer: r.m.name })
    },

    async worktreeStatus(sessionId) {
      const r = await viaSession(sessionId, async (m) => ({ raw: await port.call('agents.worktreeStatus', { sessionId }), m }))
      if (!r.ok) return r
      const at = RpcMethods['agents.worktreeStatus'].result.safeParse(r.raw)
      return at.success ? { ok: true, at: at.data } : refusal({ fact: 'unreadable', computer: r.m.name })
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
      const { error, insideUntrusted } = preview.data
      if (error || !preview.data.path) return { ok: false, error: oneLineText(error ?? 'Give a name for the folder') }
      const path = onePath(preview.data.path)
      return { ok: true, name: spec.name.trim() || (path.split(/[\\/]/).pop() ?? path), path, insideUntrusted }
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
        facts: { ...facts.data, path: onePath(facts.data.path), origin: facts.data.origin === null ? null : oneLineText(facts.data.origin, 500), project: project ? { id: project.id, name: displayName(project.name) } : null },
      }
    },

    async addProject(machineId, path) {
      return projectMade('projects.add', await viaMachine(machineId, async (m) => ({ raw: await port.call('projects.add', { path, machine: m.id }), m })))
    },

    readerFacts(sessionId) {
      const found = at(sessionId)
      if (!found) return null
      const m = found.machine
      const s = listed(m, 'sessions', found.id) ?? m.unshown(found.id)
      if (!isObj(s) || isAssistantKind(s.kind)) return null
      const projectId = projectIdOf(s)
      if (projectId === null) return { trusted: true }
      const p = listed(m, 'projects', projectId)
      return { trusted: isObj(p) && p.trusted === true }
    },

    mirrored() {
      return [...machines()].flatMap((m) =>
        [...(m.lastKnown('sessions') ?? []), ...(m.allUnshown())].flatMap((s) =>
          isObj(s) && typeof s.id === 'string'
            ? [{ id: m.q.id(s.id), name: displayName(s.name), project: typeof s.projectId === 'string' ? s.projectId : null, state: oneLineText(s.state, 40), pendingApproval: s.pendingApproval, pendingQuestions: s.pendingQuestions, machine: m.name, isAssistant: isAssistantKind(s.kind), startedBy: typeof s.askedBy === 'string' ? m.q.id(s.askedBy) : null, parentSessionId: typeof s.parentSessionId === 'string' ? m.q.id(s.parentSessionId) : null, ...(s.starred === true ? { starred: true } : {}), ...(typeof s.lastActive === 'number' ? { lastActive: s.lastActive } : {}) }]
            : [],
        ),
      )
    },

    describe(sessionId) {
      const found = at(sessionId)
      if (!found) return null
      const m = found.machine
      const s = listed(m, 'sessions', found.id)
      if (!isObj(s)) return null
      const projectName = options.listedProject(projectIdOf(s), (id) => {
        const p = listed(m, 'projects', id)
        return isObj(p) ? displayName(p.name) : undefined
      })
      return { name: displayName(s.name), project: `${projectName} on ${m.name}`, projectName }
    },

    async list() {
      const perMachine = await Promise.all(
        [...machines()].map(async (m) => {
          if (!m.reachable) return lastKnown(m)
          try {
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
          const all = r.data.lines
          const kept = toolMode === 'none' ? all.filter((l) => !isToolLine(l)) : all
          const spot = Math.min(Math.floor(Math.min(limit ?? 40, 200) / 2), all.length - 1)
          const around = opts?.around !== undefined && opts.before === undefined && opts.from === undefined
          const center = !around ? null : Math.min(toolMode === 'none' ? all.slice(0, spot).filter((l) => !isToolLine(l)).length : spot, kept.length - 1)
          const lines = fitMachineLines(kept, budgetOf(opts?.maxChars), center, options.texts)
          const { name, trusted } = r.data
          return { state: oneLineText(r.data.state, 40), lines: lines.map(fencedLine), ...(name !== undefined ? { name: displayName(name) } : {}), trusted }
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
                session: displayName(h.data.session),
                project: displayName(h.data.project),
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
