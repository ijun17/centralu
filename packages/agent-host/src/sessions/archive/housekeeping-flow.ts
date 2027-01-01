import { HIDDEN_CHARS, SessionId, canStart, type ReportEntry, type RpcResult, type SessionInfo } from '@cc/protocol'
import type { LookupTexts } from '../../miniapps/port.js'
import { projectPlace } from '../../kernel/place-labels.js'
import { issuesOf, type WindowCalls, type WindowPort, mergedRows, withWindow } from '../window-rpc.js'
import { refusedReason } from '../../kernel/rpc-error.js'
import type { FlowAnswer } from '../../kernel/tool-answers.js'
import type { SessionsModules } from '../other-modules.js'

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
  | 'reports.list'
type Calls = WindowCalls<HousekeepingMethod>

export type HousekeepingFlowHost = { readonly window: WindowPort<HousekeepingMethod> }

type Named = Pick<SessionInfo, 'id' | 'name'>
export type AgentStatusRow = { status: RpcResult<'agents.detect'>[number]; usage: RpcResult<'agents.usage'> | null }
export type ReportRow = Pick<ReportEntry, 'title' | 'path' | 'modifiedAt'> & { machine: string | null }
export type GitFacts = { label: string; path: string; status: RpcResult<'projects.gitStatus'>; origin: string | null }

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
  gitUntrusted(label: string): string
  git(f: GitFacts): string
  queryMissing: string
  queryHidden: string
  files(f: { label: string; query: string; paths: readonly string[] }): string
  reports(rows: readonly ReportRow[], more: number, away: readonly string[]): string
}

const NAME_MAX = 120
const REPORTS_SHOWN = 20

export class HousekeepingFlow {
  constructor(
    private readonly texts: HousekeepingTexts,
    private readonly host: HousekeepingFlowHost,
    private readonly modules: () => Pick<SessionsModules, 'projects'>,
  ) {}

  private windowed(run: (call: Calls) => Promise<FlowAnswer>): Promise<FlowAnswer> {
    return withWindow(this.host.window(), this.texts.noWindow, run)
  }

  private async session(call: Calls, caller: string, id: string): Promise<{ error: string } | { row: SessionInfo }> {
    const checked = SessionId.safeParse(id.trim())
    if (!checked.success) return { error: issuesOf(checked.error) }
    if (checked.data === caller) return { error: this.texts.askingSelf }
    const row = (await call('sessions.list', {})).find((s) => s.id === checked.data)
    if (!row) return { error: this.texts.notListed(checked.data) }
    if (row.unreachable) return { error: this.texts.unreachable(row) }
    return { row }
  }

  rename(caller: string, id: string, name: string): Promise<FlowAnswer> {
    return this.windowed(async (call) => {
      const next = name.trim()
      if (!next) return { ok: false, error: this.texts.nameMissing }
      if (HIDDEN_CHARS.test(next)) return { ok: false, error: this.texts.nameHidden }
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

  star(caller: string, id: string, starred: boolean): Promise<FlowAnswer> {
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

  clearTasks(id: string): Promise<FlowAnswer> {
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

  agentStatus(tool?: string): Promise<FlowAnswer> {
    return this.windowed(async (call) => {
      const only = tool?.trim()
      const statuses = (await call('agents.detect', {})).filter((s) => !only || s.name === only)
      if (!statuses.length) return { ok: true, text: this.texts.noAgent(only || undefined) }
      const rows: AgentStatusRow[] = []
      for (const status of statuses) {
        const usage = canStart(status) ? await call('agents.usage', { tool: status.name }).catch(() => null) : null
        rows.push({ status, usage })
      }
      return { ok: true, text: this.texts.agentStatus(rows) }
    })
  }

  agentModels(tool: string): Promise<FlowAnswer> {
    return this.windowed(async (call) => {
      const name = tool.trim()
      if (!name) return { ok: false, error: this.texts.toolMissing }
      return { ok: true, text: this.texts.models(name, await call('agents.models', { tool: name })) }
    })
  }

  gitStatus(named: string): Promise<FlowAnswer> {
    return this.windowed(async (call) => {
      const all = await this.modules().projects.readProjects(call)
      const found = this.modules().projects.findProject(all, named, this.texts)
      if ('error' in found) return { ok: false, error: found.error }
      const p = found.project
      const label = projectPlace(p, all.machines)
      if (!p.trusted) return { ok: true, text: this.texts.gitUntrusted(label) }
      const [status, origin] = await Promise.all([call('projects.gitStatus', { projectId: p.id }), call('projects.origin', { projectId: p.id }).catch(() => null)])
      return { ok: true, text: this.texts.git({ label, path: p.path, status, origin: origin?.origin ?? null }) }
    })
  }

  searchFiles(named: string, query: string, limit?: number): Promise<FlowAnswer> {
    return this.windowed(async (call) => {
      const q = query.trim()
      if (!q) return { ok: false, error: this.texts.queryMissing }
      if (HIDDEN_CHARS.test(q)) return { ok: false, error: this.texts.queryHidden }
      const all = await this.modules().projects.readProjects(call)
      const found = this.modules().projects.findProject(all, named, this.texts)
      if ('error' in found) return { ok: false, error: found.error }
      const n = Math.min(Math.max(Math.trunc(limit ?? 20), 1), 50)
      const hits = await call('files.search', { projectId: found.project.id, query: q, limit: n })
      return { ok: true, text: this.texts.files({ label: projectPlace(found.project, all.machines), query: q, paths: hits.map((h) => h.path) }) }
    })
  }

  listReports(): Promise<FlowAnswer> {
    return this.windowed(async (call) => {
      const { list: all, away } = await mergedRows(call('reports.list', { unreached: true }))
      const machines = all.some((r) => r.machine) ? await call('machines.list', {}) : []
      const machineName = (id: string) => machines.find((m) => m.id === id)?.name ?? id
      const rows = all.slice(0, REPORTS_SHOWN).map((r) => ({ title: r.title, path: r.path, modifiedAt: r.modifiedAt, machine: r.machine ? machineName(r.machine) : null }))
      return { ok: true, text: this.texts.reports(rows, all.length - rows.length, away) }
    })
  }
}
