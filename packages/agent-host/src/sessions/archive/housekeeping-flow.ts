import { HIDDEN_CHARS, SessionId, type RpcResult, type SessionInfo } from '@cc/protocol'
import type { LookupTexts } from '../../apps/port.js'
import type { SessionProjects } from '../../projects/port.js'
import { projectPlace } from '../../kernel/place-labels.js'
import { issuesOf, type WindowCalls, type WindowPort, withWindow } from '../window-rpc.js'
import { refusedReason } from '../../kernel/rpc-error.js'

export type HousekeepingAnswer = { ok: true; text: string } | { ok: false; error: string }

/** The window's calls the housekeeping commands make, and no others */
export type HousekeepingMethod =
  | 'sessions.list'
  | 'sessions.rename'
  | 'sessions.setStarred'
  | 'agents.clearBackgroundTasks'
  | 'agents.detect'
  | 'agents.usage'
  | 'agents.models'
  | 'projects.list'
  | 'machines.list'
  | 'projects.gitStatus'
  | 'projects.origin'
  | 'files.search'
type Calls = WindowCalls<HousekeepingMethod>

/** What the housekeeping commands reach of the session manager: the window, and how a project is found by name */
export type HousekeepingFlowHost = { readonly window: WindowPort<HousekeepingMethod>; readonly projects: Pick<SessionProjects, 'readProjects' | 'findProject'> }

/** A session as the answers name it */
type Named = Pick<SessionInfo, 'id' | 'name'>
/** One agent CLI as `agents.detect` lists it, with its limits when it is installed and logged in */
export type AgentStatusRow = { status: RpcResult<'agents.detect'>[number]; usage: RpcResult<'agents.usage'> | null }
/** A project's git state, as `projects.gitStatus` and `projects.origin` read it */
export type GitFacts = { label: string; path: string; status: RpcResult<'projects.gitStatus'>; origin: string | null }

/**
 * The words of the housekeeping commands' answers, which the MCP module writes (design §10: the sessions, updates and projects areas
 * of tools/centralu); the flow passes the facts
 */
export type HousekeepingTexts = LookupTexts & {
  noWindow: string
  askingSelf: string
  notListed(id: string): string
  unreachable(row: Named): string
  nameMissing: string
  nameHidden: string
  nameCentralu: string
  nameTooLong(max: number): string
  alreadyNamed(row: Named): string
  renamed(row: Named, name: string): string
  alreadyStarred(row: Named, starred: boolean): string
  assistantNotStarred: string
  starred(row: Named, starred: boolean): string
  noEndedTasks(row: Named): string
  tasksCleared(row: Named, ended: number): string
  noAgent(only: string | undefined): string
  agentStatus(rows: readonly AgentStatusRow[]): string
  toolMissing: string
  models(name: string, r: RpcResult<'agents.models'>): string
  git(f: GitFacts): string
  queryMissing: string
  queryHidden: string
  files(f: { label: string; query: string; paths: readonly string[] }): string
}

/** The longest session name the command sets (the sidebar shows one line) */
const NAME_MAX = 120

/**
 * The Assistant's housekeeping and reads of the window (#1219, fourth slice): renaming a session, taking ended
 * background tasks off its list, and reading how the agent CLIs stand (installed, logged in, their limits, their models),
 * a project's git state, and its files by name. Each is the call the window makes (`sessions.rename`,
 * `agents.clearBackgroundTasks`, `agents.detect`, `agents.usage`, `agents.models`, `projects.gitStatus`, `files.search`) through
 * the router, so a linked machine's session or project is reached the way the window reaches it. None asks: a name is
 * restored by setting the old one (the answer quotes it), ended tasks are the tool's finished work, and the rest read.
 *
 * What the window can do here and this does not: stopping a session's background task ends a process the session started
 * and cannot be undone, marking a session read hides a notice the person has not seen, and reordering the sidebar is the
 * person's arrangement of their own screen (docs/agent-host/assistant/window-parity.md "The inventory behind #1219").
 */
export class HousekeepingFlow {
  constructor(
    private readonly texts: HousekeepingTexts,
    private readonly host: HousekeepingFlowHost,
  ) {}

  /** A command against the window: refused without one, a thrown error answered with its message */
  private windowed(run: (call: Calls) => Promise<HousekeepingAnswer>): Promise<HousekeepingAnswer> {
    return withWindow(this.host.window(), this.texts.noWindow, run)
  }

  /** A session the command may act on: one the caller is not, on a machine that answers; or the sentence that says why not */
  private async session(call: Calls, caller: string, id: string): Promise<{ error: string } | { row: SessionInfo }> {
    const checked = SessionId.safeParse(id.trim())
    if (!checked.success) return { error: issuesOf(checked.error) }
    if (checked.data === caller) return { error: this.texts.askingSelf }
    const row = (await call('sessions.list', {})).find((s) => s.id === checked.data)
    if (!row) return { error: this.texts.notListed(checked.data) }
    if (row.unreachable) return { error: this.texts.unreachable(row) }
    return { row }
  }

  rename(caller: string, id: string, name: string): Promise<HousekeepingAnswer> {
    return this.windowed(async (call) => {
      const next = name.trim()
      if (!next) return { ok: false, error: this.texts.nameMissing }
      if (HIDDEN_CHARS.test(next)) return { ok: false, error: this.texts.nameHidden }
      // A name is shown in the sidebar and in reports beside the host's own notices, which begin with [Centralu]: a worker's name must not pass for one
      if (/^\[\s*centralu\b/i.test(next)) return { ok: false, error: this.texts.nameCentralu }
      if (next.length > NAME_MAX) return { ok: false, error: this.texts.nameTooLong(NAME_MAX) }
      const found = await this.session(call, caller, id)
      if ('error' in found) return { ok: false, error: found.error }
      const { row } = found
      if (row.name === next) return { ok: true, text: this.texts.alreadyNamed(row) }
      await call('sessions.rename', { sessionId: row.id, name: next })
      return { ok: true, text: this.texts.renamed(row, next) }
    })
  }

  /** The person's star on a session (#2633): the same twice answers that it already is */
  star(caller: string, id: string, starred: boolean): Promise<HousekeepingAnswer> {
    return this.windowed(async (call) => {
      const found = await this.session(call, caller, id)
      if ('error' in found) return { ok: false, error: found.error }
      const { row } = found
      if ((row.starred ?? false) === starred) return { ok: true, text: this.texts.alreadyStarred(row, starred) }
      try {
        await call('sessions.setStarred', { sessionId: row.id, starred })
      } catch (e) {
        if (refusedReason(e) === 'assistant') return { ok: false, error: this.texts.assistantNotStarred }
        throw e
      }
      return { ok: true, text: this.texts.starred(row, starred) }
    })
  }

  clearTasks(id: string): Promise<HousekeepingAnswer> {
    return this.windowed(async (call) => {
      const found = await this.session(call, '', id)
      if ('error' in found) return { ok: false, error: found.error }
      const { row } = found
      const ended = (row.backgroundTasks ?? []).filter((t) => t.status !== 'running').length
      if (!ended) return { ok: true, text: this.texts.noEndedTasks(row) }
      await call('agents.clearBackgroundTasks', { sessionId: row.id })
      return { ok: true, text: this.texts.tasksCleared(row, ended) }
    })
  }

  agentStatus(tool?: string): Promise<HousekeepingAnswer> {
    return this.windowed(async (call) => {
      const only = tool?.trim()
      const statuses = (await call('agents.detect', {})).filter((s) => !only || s.name === only)
      if (!statuses.length) return { ok: true, text: this.texts.noAgent(only || undefined) }
      const rows: AgentStatusRow[] = []
      for (const status of statuses) {
        const usage = status.installed && status.loggedIn ? await call('agents.usage', { tool: status.name }).catch(() => null) : null
        rows.push({ status, usage })
      }
      return { ok: true, text: this.texts.agentStatus(rows) }
    })
  }

  agentModels(tool: string): Promise<HousekeepingAnswer> {
    return this.windowed(async (call) => {
      const name = tool.trim()
      if (!name) return { ok: false, error: this.texts.toolMissing }
      return { ok: true, text: this.texts.models(name, await call('agents.models', { tool: name })) }
    })
  }

  gitStatus(named: string): Promise<HousekeepingAnswer> {
    return this.windowed(async (call) => {
      const all = await this.host.projects.readProjects(call)
      const found = this.host.projects.findProject(all, named, this.texts)
      if ('error' in found) return { ok: false, error: found.error }
      const p = found.project
      const [status, origin] = await Promise.all([call('projects.gitStatus', { projectId: p.id }), call('projects.origin', { projectId: p.id }).catch(() => null)])
      return { ok: true, text: this.texts.git({ label: projectPlace(p, all.machines), path: p.path, status, origin: origin?.origin ?? null }) }
    })
  }

  searchFiles(named: string, query: string, limit?: number): Promise<HousekeepingAnswer> {
    return this.windowed(async (call) => {
      const q = query.trim()
      if (!q) return { ok: false, error: this.texts.queryMissing }
      if (HIDDEN_CHARS.test(q)) return { ok: false, error: this.texts.queryHidden }
      const all = await this.host.projects.readProjects(call)
      const found = this.host.projects.findProject(all, named, this.texts)
      if ('error' in found) return { ok: false, error: found.error }
      const n = Math.min(Math.max(Math.trunc(limit ?? 20), 1), 50)
      const hits = await call('files.search', { projectId: found.project.id, query: q, limit: n })
      return { ok: true, text: this.texts.files({ label: projectPlace(found.project, all.machines), query: q, paths: hits.map((h) => h.path) }) }
    })
  }
}
