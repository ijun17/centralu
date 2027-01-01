import type { FolderEnd, SessionCards, SessionChildren, SessionHandoff, SessionWorktree } from '../sub-modules.js'
import type { SessionRecord } from '../session-record.js'
import type { RestartPolicy, SessionAppWiring, SessionEvents, SessionProcesses, TurnContinue, TurnInputs } from '../port.js'
import type { InterruptionWatch } from '../interruption-watch.js'
import type { MergeChecks } from '../merge-checks.js'
import { plainQuoted } from '../../kernel/tool-answers.js'
import {
  atRest,
  type StoredMessage,
  type TrashedRun,
  type SubagentStepsHeld,
  type TrashedSession,
  type TrashedSubagentSteps,
  type ToolName,
  type WorktreeChoice,
} from '@cc/protocol'
import { conversationRemover, SessionPurge, type SessionPurgeHost, type SessionPurgeOwn } from './session-purge.js'
import { noteSeat } from '../session-facts.js'
import { attachmentBytes } from '../../dev-services/attachments.js'
import { isThere } from '../../dev-services/is-there.js'
import { rpcError, Starred } from '../../kernel/rpc-error.js'
import type { SubagentStepsRow } from '../../dev-services/store/subagent-steps.js'
import type { SessionCore } from '../session-core.js'
import type { SessionsModules } from '../other-modules.js'

export type SessionTrashHost = SessionPurgeHost & Pick<SessionCore, 'dropSession' | 'emit' | 'meta'>

export type SessionTrashOwn = SessionPurgeOwn & {
  readonly apps: Pick<SessionAppWiring, 'appsHub'>
  readonly cards: Pick<SessionCards, 'hostCards'>
  readonly children: Pick<SessionChildren, 'children'>
  readonly events: Pick<SessionEvents, 'line'>
  readonly handoffs: Pick<SessionHandoff, 'handoffChildren' | 'handoffNotes' | 'noteBytes'>
  readonly inputs: Pick<TurnInputs, 'turnObservers'>
  readonly interruptions: Pick<InterruptionWatch, 'stopWatchingReconnect'>
  readonly merges: Pick<MergeChecks, 'prCheckedAt'>
  readonly processes: Pick<SessionProcesses, 'closeProcess' | 'resuming' | 'untilWakeWithdrawn'>
  readonly record: Pick<SessionRecord, 'closeStream' | 'loadMessages'>
  readonly restartPolicy: Pick<RestartPolicy, 'clearBackgroundHold' | 'deferredRestarts' | 'restartAfterTurn' | 'trustRestartNotice'>
  readonly turnContinue: Pick<TurnContinue, 'forget'>
  readonly worktree: Pick<SessionWorktree, 'folders' | 'worktreeRecoveryBytes' | 'worktrees'>
}

type Archived = { moved: boolean; end: FolderEnd | null }

export class SessionTrash {
  readonly purge: SessionPurge

  constructor(
    private readonly host: SessionTrashHost,
    private readonly own: () => SessionTrashOwn,
    private readonly modules: () => Pick<SessionsModules, 'mail' | 'updates' | 'usage' | 'projects'>,
  ) {
    this.purge = new SessionPurge(host, own, modules, (sessionId, run) => this.trashOp(sessionId, run))
  }

  readonly trashing = new Map<string, Promise<Archived>>()
  async trashSession(sessionId: string, worktree?: WorktreeChoice, removeExternal = false): Promise<FolderEnd | null> {
    return (await this.trashShared(sessionId, worktree, removeExternal)).end
  }

  keptByStar(sessionId: string): boolean {
    return this.host.meta.get(sessionId)?.starred === true
  }

  async trashWithProject(sessionId: string): Promise<void> {
    await this.trashShared(sessionId, undefined, false, undefined, 'ignore', true)
  }

  private async trashShared(
    sessionId: string,
    worktree: WorktreeChoice | undefined,
    removeExternal: boolean,
    onlyIf?: () => boolean,
    star: 'refuse' | 'ignore' = 'refuse',
    deleted = false,
  ): Promise<Archived> {
    if (this.trashBusy.has(sessionId)) throw rpcError('That session is already being deleted', 'refused', { data: { reason: 'busy' } })
    const pending = this.trashing.get(sessionId)
    if (pending) return { moved: false, end: onlyIf ? null : (await pending).end }
    if (star !== 'ignore' && this.keptByStar(sessionId)) throw new Starred()
    const folder = this.host.meta.get(sessionId)?.folder
    const archived = this.trashSessionOnce(sessionId, removeExternal, onlyIf, deleted).then(async (moved) => ({ moved, end: moved ? await this.own().worktree.folders.end(folder, worktree) : null }))
    this.trashing.set(sessionId, archived)
    try {
      return await archived
    } finally {
      this.trashing.delete(sessionId)
    }
  }

  isQuiet(sessionId: string): boolean {
    const m = this.host.meta.get(sessionId)
    if (!m) return false
    if (!atRest(m)) return false
    return !(this.own().processes.resuming.has(sessionId) || this.own().restartPolicy.deferredRestarts.has(sessionId) || this.own().events.line.waits(sessionId))
  }

  async trashIfQuiet(sessionId: string, also: () => boolean = () => true, removeExternal = false): Promise<boolean> {
    return (await this.trashShared(sessionId, 'keep', removeExternal, () => this.isQuiet(sessionId) && also())).moved
  }

  lossesOf(sessionId: string): string[] {
    const name = (id: string) => plainQuoted(this.host.meta.get(id)?.name ?? id, 60)
    const out: string[] = []
    const heir = this.own().handoffs.handoffNotes.handoffHeir(sessionId)
    const plan = heir ? this.modules().mail.view.mailHandOverPreview(sessionId, heir) : null
    const mail = heir && plan ? null : this.modules().mail.view.mailWork(sessionId)
    const subjects = (list: string[]) => list.slice(0, 3).map((x) => plainQuoted(x, 60)).join(', ') + (list.length > 3 ? ', …' : '')
    if (heir && plan) {
      if (plan.length) {
        out.push(`It holds ${plan.length === 1 ? 'a message' : `${plan.length} messages`} waiting for it (${subjects(plan.map((m) => m.firstLine))}); ${plan.length === 1 ? 'it goes' : 'they go'} to ${name(heir)}, which took over from it.`)
      }
    } else if (!mail) out.push('Its mailbox could not be read, so what it holds there is not known.')
    else {
      if (mail.length) {
        out.push(`${mail.length === 1 ? 'A message waits for its answer' : `${mail.length} messages wait for its answer`} (${subjects(mail)}); ${mail.length === 1 ? 'its sender is' : 'their senders are'} told it is gone.`)
      }
    }
    const { questions, schedules } = heir ? { questions: [], schedules: [] } : this.modules().mail.view.lostWith(sessionId)
    if (questions.length) out.push(`${questions.length === 1 ? 'A question it asked is' : `${questions.length} questions it asked are`} not answered yet (${subjects(questions)}); ${questions.length === 1 ? 'it leaves' : 'they leave'} the Inbox.`)
    if (schedules.length) out.push(`${schedules.length === 1 ? 'A schedule belongs' : `${schedules.length} schedules belong`} to it (${subjects(schedules)}); ${schedules.length === 1 ? 'it ends' : 'they end'}.`)
    return out
  }

  archiveLosses(sessionId: string): string[] {
    return this.host.meta.get(sessionId) ? this.lossesOf(sessionId) : []
  }

  async archiveIfAtRest(sessionId: string, deleteExternal = false): Promise<{ archived: true } | { archived: false; asks: string[] }> {
    const m = this.host.meta.get(sessionId)
    if (!m) return { archived: false, asks: [] }
    const lost = this.lossesOf(sessionId)
    if (lost.length > 0) return { archived: false, asks: lost }
    const moved = await this.trashIfQuiet(sessionId, () => this.lossesOf(sessionId).length === 0, deleteExternal)
    return moved ? { archived: true } : { archived: false, asks: [] }
  }

  private async trashSessionOnce(
    sessionId: string,
    removeExternal: boolean,
    onlyIf?: () => boolean,
    deleted = false,
  ): Promise<boolean> {
    const m = this.host.meta.get(sessionId)
    if (!m) {
      this.host.emit({ type: 'session_deleted', sessionId })
      return false
    }
    const { externalId } = m
    const external = removeExternal && !!externalId && !!this.host.adapters.get(m.tool)?.deleteExternalConversation
    if (!onlyIf) await this.own().processes.untilWakeWithdrawn(sessionId, { why: 'deleted' })
    if (onlyIf && !onlyIf()) return false
    const heir = this.own().handoffs.handoffNotes.handoffHeir(sessionId)
    if (heir) this.own().handoffs.handoffChildren.moveChildren(sessionId, heir, 'removed')
    for (const observer of this.own().inputs.turnObservers.get(sessionId) ?? []) observer.fail(new Error('the person deleted the session before it answered'))
    this.own().children.children.forgetHandedOver(sessionId)
    this.own().cards.hostCards.endHostAsks(sessionId)
    await this.own().processes.closeProcess(sessionId, () => {
      this.own().restartPolicy.clearBackgroundHold(sessionId)
      this.own().record.closeStream(sessionId)
      let project: { name: string; path: string } | undefined
      if (m.projectId) project = this.host.store.projects.listProjects().find((p) => p.id === m.projectId)
      this.own().restartPolicy.restartAfterTurn.delete(sessionId)
      this.own().restartPolicy.trustRestartNotice.delete(sessionId)
      this.own().merges.prCheckedAt.delete(sessionId)
      this.own().interruptions.stopWatchingReconnect(sessionId)
      this.own().turnContinue.forget(sessionId)
      this.host.dropSession(sessionId)
      this.host.store.trash.moveToTrash(sessionId, {
        projectId: m.projectId,
        projectName: project?.name ?? null,
        projectPath: project?.path ?? null,
        removeExternal: external,
        removeWorktree: false,
      })
      this.host.store.trash.keepSharedConversations()
      this.own().apps.appsHub?.sessionGone(sessionId)
      this.modules().mail.view.mailGone(sessionId, { deleted, heir: this.own().handoffs.handoffNotes.handoffHeir(sessionId) !== null })
      this.host.emit({ type: 'session_deleted', sessionId })
    })
    await this.host.store.trash.dropTrashedIndex(sessionId)
    return true
  }

  private readonly trashBusy = new Set<string>()

  archiveBusy(sessionId: string): boolean {
    return this.trashBusy.has(sessionId)
  }

  deletingConversation(tool: ToolName, externalId: string): boolean {
    return [...this.trashBusy].some((id) => {
      const t = this.host.store.trash.trashedSession(id)
      if (t?.session.tool !== tool || t.session.externalId !== externalId) return false
      return this.purge.conversationFile(tool, externalId, t.record.removeExternal) === 'remove'
    })
  }

  private async trashOp<T>(sessionId: string, run: () => Promise<T>): Promise<T> {
    const archiving = this.trashing.get(sessionId)
    if (archiving) await archiving.catch(() => undefined)
    if (this.trashBusy.has(sessionId) || this.trashing.has(sessionId) || this.own().worktree.worktrees.worktreeCleanup.has(sessionId)) {
      throw rpcError('That session is already being deleted', 'refused', { data: { reason: 'busy' } })
    }
    this.trashBusy.add(sessionId)
    try {
      return await run()
    } finally {
      this.trashBusy.delete(sessionId)
    }
  }

  async listTrash(): Promise<{ sessions: TrashedSession[]; runs: TrashedRun[]; bytes: number; subagentSteps: TrashedSubagentSteps[] }> {
    const projects = new Map(this.host.store.projects.listProjects().map((p) => [p.id, p]))
    const { folders } = this.own().worktree
    const folderOf = new Map(this.host.store.sessions.folders().map((s) => [s.id, s.cwd ?? s.worktree]))
    const users = folders.users()
    const rows = await this.host.store.trash.listTrash()
    const removable = new Set([...new Set(rows.map((r) => r.tool))].filter((tool) => conversationRemover(this.host.adapters, tool)))
    const sessions = await Promise.all(
      rows.map(async (r): Promise<TrashedSession> => {
        const { record } = r
        const conversationFile = this.purge.conversationFile(r.tool, r.conversation, record.removeExternal, () => removable.has(r.tool))
        const made = folders.madeFor(folderOf.get(r.id))
        const live = record.projectId ? projects.get(record.projectId) : undefined
        const seat = noteSeat(record.projectId, r.isAssistant)
        const files =
          (await attachmentBytes(r.id).catch(() => 0)) +
          (await this.own().worktree.worktreeRecoveryBytes(r.id).catch(() => 0)) +
          (seat ? await this.own().handoffs.noteBytes(seat, r.id).catch(() => 0) : 0)
        return {
          id: r.id,
          name: r.name,
          tool: r.tool,
          project: record.projectId
            ? {
                id: record.projectId,
                name: live?.name ?? record.projectName ?? record.projectId,
                path: live?.path ?? record.projectPath,
                exists: !!live || made?.place === true,
              }
            : null,
          deletedAt: r.deletedAt,
          messages: r.messages,
          bytes: r.bytes + files,
          conversationFile,
          worktree: made && (await isThere(made.checkout)) && !folders.inUse(made, undefined, users) ? { path: made.checkout, branch: r.worktree?.branch ?? '', remove: record.removeWorktree } : null,
        }
      }),
    )
    const runs = (await this.host.store.keptRuns.listKeptRuns()).map((r): TrashedRun => ({
      runId: r.runId,
      app: { id: r.appId, name: r.appName, projectId: r.projectId, projectName: r.projectId ? (projects.get(r.projectId)?.name ?? r.projectName) : null },
      sessionName: r.sessionName,
      tool: r.tool,
      status: r.status,
      startedAt: r.startedAt,
      keptAt: r.keptAt,
      durationMs: r.durationMs,
      tokens: r.tokens,
      requestPreview: r.requestPreview,
      messages: r.messages,
      bytes: r.bytes,
    }))
    const subagentSteps = (await this.host.store.subagentSteps.listTrashed()).map((r) => ({ ...subagentStepsHeld(r), deletedAt: r.deletedAt }))
    const bytes = [...sessions, ...runs, ...subagentSteps].reduce((a, x) => a + x.bytes, 0)
    return { sessions, runs, bytes, subagentSteps }
  }

  readTrashedRun(runId: string, limit: number, beforeSeq?: number): { request: string; answer: string; output?: unknown; messages: StoredMessage[] } {
    const r = this.host.store.keptRuns.readKeptRun(runId, limit, beforeSeq)
    if (!r) throw rpcError(`Not in the session archive: ${runId}`, 'session_not_found')
    const output = r.output === null ? undefined : (() => { try { return JSON.parse(r.output) as unknown } catch { return r.output } })()
    return { request: r.request, answer: r.answer, ...(output !== undefined ? { output } : {}), messages: r.messages }
  }

  purgeTrashedRuns(runIds: readonly string[]): { purged: number } {
    return { purged: this.host.store.keptRuns.purgeKeptRuns(runIds) }
  }

  async readTrashed(sessionId: string, limit: number, beforeSeq?: number): Promise<StoredMessage[]> {
    if (!this.host.store.trash.isTrashed(sessionId)) {
      throw rpcError(`Not in the session archive: ${sessionId}`, 'session_not_found')
    }
    return this.own().record.loadMessages(sessionId, limit, beforeSeq)
  }

  purgeSession(sessionId: string): Promise<void> {
    return this.purge.purgeSession(sessionId)
  }

  async deleteWorktree(sessionId: string): Promise<FolderEnd | null> {
    const archived = this.host.store.trash.trashedSession(sessionId)
    if (!archived) throw rpcError(`Not in the session archive: ${sessionId}`, 'session_not_found')
    return this.own().worktree.folders.end(archived.session.folder, 'delete')
  }

  private readonly subagentBusy = new Set<string>()

  private async subagentOp<T>(sessionId: string, run: () => Promise<T>): Promise<T> {
    if (this.subagentBusy.has(sessionId)) throw rpcError("That session's subagent steps are already being moved")
    this.subagentBusy.add(sessionId)
    try {
      return await run()
    } finally {
      this.subagentBusy.delete(sessionId)
    }
  }

  async subagentUsage(): Promise<{ sessions: SubagentStepsHeld[] }> {
    return { sessions: (await this.host.store.subagentSteps.listHeld()).map(subagentStepsHeld) }
  }

  async trashSubagentSteps(sessionId: string): Promise<{ steps: number; bytes: number }> {
    if (!this.host.meta.has(sessionId) || this.trashing.has(sessionId)) throw sessionGone()
    return this.subagentOp(sessionId, async () => {
      const moved = await this.host.store.subagentSteps.trash(sessionId)
      if (!moved) throw sessionGone()
      return moved
    })
  }

  async restoreSubagentSteps(sessionId: string): Promise<void> {
    return this.subagentOp(sessionId, async () => {
      if (!(await this.host.store.subagentSteps.restore(sessionId))) throw this.notInTrash(sessionId)
    })
  }

  async purgeSubagentSteps(sessionId: string, upTo: number): Promise<void> {
    return this.subagentOp(sessionId, async () => {
      if (!(await this.host.store.subagentSteps.purge(sessionId, upTo))) throw this.host.meta.has(sessionId) ? this.notInTrash(sessionId) : sessionGone()
    })
  }

  private notInTrash(sessionId: string) {
    const name = this.host.meta.get(sessionId)?.name
    return rpcError(`No subagent steps of ${name ? `“${name}”` : 'that session'} are in the session archive`, 'session_not_found')
  }

  subagentTrashed(sessionId: string, parentCallId: string): { steps: number } {
    return { steps: this.host.store.subagentSteps.trashedOf(sessionId, parentCallId) }
  }
}

function sessionGone() {
  return rpcError('That session is no longer here: it was deleted, or is in the session archive', 'session_not_found')
}

function subagentStepsHeld(r: SubagentStepsRow): SubagentStepsHeld {
  return {
    sessionId: r.sessionId,
    name: r.name,
    tool: r.tool as ToolName,
    project: r.projectId ? { id: r.projectId, name: r.projectName ?? r.projectId } : null,
    runs: r.runs,
    steps: r.steps,
    bytes: r.bytes,
  }
}
