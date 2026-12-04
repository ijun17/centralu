import type { SessionInfo } from '@cc/protocol'
import type { ChildRunResult, CentraluTools } from '../adapters/contract.js'
import type { SessionDirectory } from '../session-ref.js'
import type { AppAccess } from './app-access.js'
import type { DelegationHost } from './delegation-host.js'
import { projectNamed } from './project-lookup.js'
import type { SelfCompaction } from './self-compaction.js'
import type { SessionAppWiring } from './session-app-wiring.js'
import { startedByKey } from './starter.js'
import type { ActOutcome, AppsPort, SessionsPort, StartOutcome } from './ports.js'
import { toolLinesOf } from './session-lines.js'
import { notStartedLine, startedLine } from '../start-texts.js'
import { randomUUID } from 'node:crypto'
import { agentBranch, agentChoice } from './start-agent.js'

/*
 * The sessions and apps ports on this computer (design §10), over the session manager: each call runs for its caller's session
 * on the host's own operations for it.
 */

export type LocalPortsHost = Pick<DelegationHost, 'meta' | 'store' | 'ensureProjectAccess' | 'projectAccessGiven' | 'linkedReader' | 'projectTrusted' | 'notice' | 'mailTask' | 'stoppedBy' | 'uiPreferences' | 'firstTool'> & {
  /** The operations the host runs for a session (assistant-seat.ts) */
  centraluToolsFor: (sessionId: string, hubView?: boolean) => CentraluTools
  readonly apps: Pick<SessionAppWiring, 'requireAppAccess' | 'appsHub'>
  readonly selfCompaction: Pick<SelfCompaction, 'request'>
  /** Stops a session's turn, as the person's Stop does */
  interrupt: (sessionId: string) => void
  /** `SessionTrash.keptByStar`: the one rule an archive reads */
  keptByStar: (sessionId: string) => boolean
  /** The session that started a child on a linked machine (`RemoteAgents.of`), which archives it the child's way */
  remoteStarter: (sessionId: string) => string | undefined
}

export function localSessions(host: LocalPortsHost, directory: SessionDirectory): SessionsPort {
  const ops = (caller: string) => host.centraluToolsFor(caller)
  return {
    directory,
    recall: (caller, word, limit) => ops(caller).recall(word, limit),
    read: (caller, sessionId, o) =>
      ops(caller).readSession(sessionId, o.turns === undefined ? undefined : o.turns * 2, {
        tools: toolLinesOf(o.full === true),
        ...(o.around !== undefined ? { around: o.around } : {}),
        ...(o.before !== undefined ? { before: o.before } : {}),
        ...(o.from !== undefined ? { from: o.from } : {}),
      }),
    start: async (caller, o, consent) => {
      const me = host.meta.get(caller)
      const ref = o.project?.trim()
      const named = ref ? await projectNamed(ref, host.store.projects.listProjects(), host.linkedReader) : null
      if (named && !named.ok) return { state: 'refused', text: named.error, ...(named.like ? { like: named.like } : {}) }
      const projectId = named?.ok ? ('here' in named ? named.here.id : named.there.id) : (me?.projectId ?? null)
      // W20 names the project the session went to, as the person's sidebar does
      const projectName = named?.ok ? ('here' in named ? named.here.name : named.there.name) : (host.store.projects.listProjects().find((p) => p.id === projectId)?.name ?? null)
      if (projectId === (me?.projectId ?? null) || projectId === null) {
        const r = await ops(caller).startAgent({ task: o.task, ...(o.worktree ? { worktree: true } : {}), ...(o.tool ? { tool: o.tool } : {}), ...(o.difficulty ? { difficulty: o.difficulty } : {}), ...(o.machine ? { machine: o.machine } : {}), ...(o.name ? { name: o.name } : {}), ...(o.lsp ? { lsp: true } : {}) })
        return startOutcome(r, { project: projectName, machine: o.machine ?? null, worktree: o.worktree === true })
      }
      if (o.machine) return { state: 'refused', text: 'machine is for a session in your own project.' }
      const there = named?.ok && 'there' in named ? named.there : undefined
      // The link carries no worktree for a session it makes there
      if (there && o.worktree) return { state: 'refused', text: `a worktree is made only in a project on this computer; ${JSON.stringify(there.name)} is on ${there.machine}.` }
      const machine = there ? { name: there.machine, project: there.name } : undefined
      // The difficulty's model the person chose in Settings, and code intelligence off unless asked, as for a child in the caller's own project
      const tool = o.tool ?? (there ? there.defaultTool : host.firstTool(host.store.projects.listProjects().find((p) => p.id === projectId)?.defaultTool))
      const { model, effort } = o.difficulty && tool ? agentChoice({ difficulty: o.difficulty }, undefined, host.uiPreferences().agentModels?.[tool], tool) : {}
      const choice = { ...(o.tool ? { tool: o.tool } : {}), ...(o.name ? { name: o.name } : {}), ...(model ? { model } : {}), ...(effort ? { effort } : {}), ...(there ? {} : { lsp: o.lsp === true }), ...(o.worktree ? { worktree: { branch: agentBranch(o.name ?? o.task, randomUUID()) } } : {}) }
      return startIn(host, ops(caller), caller, { projectId, task: o.task, consent: consent(projectId), ...(machine ? { machine } : {}), choice }, projectName)
    },
    stop: (caller, sessionId) => act(host, ops(caller), caller, sessionId, 'stop'),
    archive: (caller, sessionId) => act(host, ops(caller), caller, sessionId, 'delete'),
    compact: (caller, focus, then) => host.selfCompaction.request(caller, focus, then),
  }
}

/** What a session in another project starts on: the caller's tool and name, the difficulty's model, and code intelligence here */
type StartChoice = Pick<Parameters<CentraluTools['createSession']>[0], 'tool' | 'name' | 'model' | 'effort' | 'lsp' | 'worktree'>

function startOutcome(r: ChildRunResult, where: { project: string | null; machine: string | null; worktree: boolean }): StartOutcome {
  if (!r.ok) return { state: 'refused', text: r.error }
  if (r.state === 'pending') return { state: 'waiting', ...(r.lowMemory ? { lowMemory: { available: r.lowMemory.available, floor: r.lowMemory.floor } } : {}), ...(r.settingUp ? { settingUp: true } : {}) }
  return { state: 'started', session: { id: r.sessionId, name: r.sessionName }, ...(r.taskMail ? { taskMail: r.taskMail } : {}), ...(r.notice ? { note: r.notice } : {}), ...where }
}

/**
 * A session started on a task in another project, recorded as the caller's start. A child there is level 1 there (design §6), so no level
 * is checked. Behind a card it answers at once (design §3), and the caller hears how it ended by a notice (design §12)
 */
async function startIn(
  host: LocalPortsHost,
  base: CentraluTools,
  caller: string,
  o: { projectId: string; task: string; consent: boolean; choice: StartChoice; machine?: { name: string; project: string } },
  ref: string | null,
): Promise<StartOutcome> {
  const refused = (text: string): StartOutcome => ({ state: 'refused', text })
  const machine = o.machine
  let make: () => Promise<StartOutcome>
  if (machine) {
    make = async () => {
      const r = await base.createSession({ project: o.projectId, firstMessage: o.task, reportBack: true, ...o.choice })
      return r.ok && r.sessionId ? { state: 'started', session: { id: r.sessionId, name: r.name ?? o.choice.name ?? '' }, project: ref, machine: machine.name, worktree: false } : refused(r.error ?? 'the session could not be made there.')
    }
  } else {
    const project = host.store.projects.listProjects().find((p) => p.id === o.projectId)
    if (!project) return refused('that project is not on this computer.')
    if (!host.projectTrusted(o.projectId)) return refused(`the project ${JSON.stringify(project.name)} is not trusted, and no session starts in an untrusted project. The person can trust it in Centralu.`)
    make = () => makeIn(host, base, caller, o, ref)
  }
  const told = (r: StartOutcome) => host.notice(caller, r.state === 'started' ? startedLine(r) : notStartedLine(o.task, r.state === 'refused' ? r.text : 'No session was created.'))
  if (!o.consent || host.projectAccessGiven(caller, o.projectId, 'delegate', !!machine)) {
    if (!o.choice.worktree) return make()
    // A new worktree is set up before its session starts: the call answers now (design §3) and the caller hears how it ended
    void make().then(told)
    return { state: 'waiting', settingUp: true }
  }
  void host.ensureProjectAccess(caller, o.projectId, 'delegate', { text: o.task, ...(machine ? { machine } : {}) }).then(async (asked) => told(asked.ok ? await make() : refused(asked.error)))
  return { state: 'waiting' }
}

/** The session itself in a project on this computer: made, recorded as the caller's start, and given the task as mail */
async function makeIn(host: LocalPortsHost, base: CentraluTools, caller: string, o: { projectId: string; task: string; choice: StartChoice }, ref: string | null): Promise<StartOutcome> {
  const refused = (text: string): StartOutcome => ({ state: 'refused', text })
  const r = await base.createSession({ project: o.projectId, ...o.choice })
  const made: SessionInfo | undefined = r.ok && r.sessionId ? host.meta.get(r.sessionId) : undefined
  if (!made) return refused(r.error ?? 'the session could not be made.')
  // Its starter, which `askedBy` names only within one project: the role table's `acts` reads it
  host.store.settings.setAppSetting(startedByKey(made.id), caller)
  // The task is mail from the caller that needs the new session's reply, which the delivery gives it as its first input
  const mailed = host.mailTask(caller, made, o.task)
  if ('error' in mailed) return refused(`the session ${JSON.stringify(made.name)} was made, but its task could not be given: ${mailed.error}`)
  return { state: 'started', session: { id: made.id, name: made.name }, taskMail: mailed.messageId, project: ref, machine: null, worktree: !!o.choice.worktree }
}

/**
 * A stop or an archive. A stop is the person's Stop, with the caller named, so the senders of mail the session owed are told who stopped it
 * (W19, owner answer Q3). An archive of the caller's own child in its own project goes the child's way (a worktree's branch is set aside), any
 * other the general way
 */
async function act(host: LocalPortsHost, base: CentraluTools, caller: string, sessionId: string, action: 'stop' | 'delete'): Promise<ActOutcome> {
  if (action === 'delete' && host.keptByStar(sessionId)) return { state: 'starred' }
  const target = host.meta.get(sessionId)
  const named = { id: sessionId, name: target?.name ?? sessionId }
  const own = (target?.askedBy === caller && target.projectId === host.meta.get(caller)?.projectId) || host.remoteStarter(sessionId) === caller
  if (action === 'delete' && own) {
    const r = await base.agentSession({ sessionId, action })
    if (!r.ok) return { state: 'refused', text: r.error }
    const session = { id: r.sessionId, name: r.sessionName }
    const kept = r.state === 'deleted' && r.setAside && r.setAside.commits + r.setAside.changedFiles > 0 ? { branch: r.branch, commits: r.setAside.commits, changedFiles: r.setAside.changedFiles } : undefined
    const note = r.state === 'deleted' ? [r.warning, r.note].filter(Boolean).join(' ') : ''
    return { state: 'done', session, ...(kept ? { kept } : {}), ...(note ? { note } : {}) }
  }
  if (action === 'stop') {
    const linked = host.linkedReader
    if (linked?.machineOf(sessionId)) {
      const r = await linked.interrupt(sessionId)
      return r.ok ? { state: 'done', session: named } : { state: 'refused', text: r.error ?? 'it could not be stopped.' }
    }
    if (!target) return { state: 'refused', text: 'it is not running here.' }
    host.stoppedBy(sessionId, caller)
    host.interrupt(sessionId)
    return { state: 'done', session: named }
  }
  const r = await base.trash?.({ action: 'delete_session', sessionId })
  if (!r) return { state: 'refused', text: 'this session cannot do that here.' }
  return r.ok ? { state: 'done', session: named, note: r.text } : { state: 'refused', text: r.error }
}

export function localApps(host: LocalPortsHost): AppsPort {
  const access = (): AppAccess => host.apps.requireAppAccess()
  return {
    live: (caller) => host.apps.appsHub?.liveFor(caller) ?? null,
    find: async (caller, words) => {
      // A linked machine's apps are asked for first (#1938): the list names them, and one that could not be asked is said
      const away = await access().refreshLinked(caller)
      const r = access().find(caller, words)
      return r.ok && away.length ? { ...r, away } : r
    },
    reach: async (caller, app) => {
      const r = await access().attach(caller, app)
      return r.ok ? { ok: true, server: r.server } : r
    },
    check: (caller, app) => host.centraluToolsFor(caller).checkApp(app),
  }
}
