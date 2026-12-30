import { ASSISTANT_CHANGE, errorMessage, SessionId, type TrashedRun, type TrashedSession, type TrashedSubagentSteps, type SessionInfo, type WorktreeChoice } from '@cc/protocol'
import { askChange, type ChangeAsker } from '../change-card.js'
import { bytesText } from '../../kernel/bytes-text.js'
import { type FlowAnswer, counted } from '../../kernel/tool-answers.js'
import { shown } from '../../kernel/place-labels.js'
import { issuesOf, type WindowCalls, type WindowPort, withWindow } from '../window-rpc.js'
import { isStarred, refusedReason } from '../../kernel/rpc-error.js'
import type { SessionTrash } from './session-trash.js'
import type { ArchiveHere } from '../ports.js'

export type Trash = { sessions: TrashedSession[]; runs: TrashedRun[]; steps: TrashedSubagentSteps[]; bytes: number; unreached: { name: string }[] }
export type HeldSteps = { sessions: { name: string; sessionId: string; machine?: string | null; steps: number; runs: number; bytes: number }[] }
export type EmptyFailure = { what: 'session' | 'steps'; name: string; error: string } | { what: 'runs'; machine?: string; error: string }

export type ArchiveTexts = {
  noWindow: string
  listed(trash: Trash, held: HeldSteps | null): string
  stepsArchived(f: { sessionId: string; steps: number; bytes: number }): string
  notListed(id: string): string
  cannotArchive: string
  notArchived(f: { id: string; name: string }, reason: string): string
  stepsRestored(id: string): string
  noStepsToDelete(id: string): string
  stepsDeleted(name: string): string
  notToDelete(id: string): string
  deleted(f: { name: string; id: string }): string
  alreadyEmpty(unreached: readonly { name: string }[]): string
  emptied(f: { sessions: number; runs: number; steps: number; gone: readonly string[]; failed: readonly EmptyFailure[]; left: Trash | null }): string
  denied(notDone: string): string
  withdrawn(notDone: string): string
  goesWith(s: TrashedSession): string[]
  where(m: { machine?: string | null }): string
  archivesUnreached(names: readonly string[]): string
}

export type TrashMethod = 'trash.list' | 'trash.restoreSubagentSteps' | 'subagents.usage' | 'subagents.trash' | 'trash.purge' | 'trash.purgeSubagentSteps' | 'trash.purgeRuns'
type Calls = WindowCalls<TrashMethod>

export type TrashFlowHost = { readonly archiveTexts: ArchiveTexts; readonly meta: ReadonlyMap<string, Pick<SessionInfo, 'name'>>; readonly window: WindowPort<TrashMethod> }

export type TrashFlowOwn = {
  readonly cards: { readonly hostCards: ChangeAsker }
}

function sameRow(a: TrashedSession, b: TrashedSession): boolean {
  return a.deletedAt === b.deletedAt && a.messages === b.messages && a.conversationFile === b.conversationFile && a.worktree?.path === b.worktree?.path && a.worktree?.remove === b.worktree?.remove
}

export class TrashFlow {
  constructor(
    private readonly host: TrashFlowHost,
    private readonly own: () => TrashFlowOwn,
    private readonly trash?: Pick<SessionTrash, 'trashSession'>,
  ) {}

  private get texts(): ArchiveTexts {
    return this.host.archiveTexts
  }

  private windowed(run: (call: Calls) => Promise<FlowAnswer>): Promise<FlowAnswer> {
    return withWindow(this.host.window(), this.texts.noWindow, run)
  }

  private badId(id: string): FlowAnswer | null {
    const checked = SessionId.safeParse(id)
    return checked.success ? null : { ok: false, error: issuesOf(checked.error) }
  }

  private async read(call: Calls): Promise<Trash> {
    const t = await call('trash.list', {})
    return { sessions: t.sessions, runs: t.runs, steps: t.subagentSteps ?? [], bytes: t.bytes, unreached: t.unreached ?? [] }
  }

  list(): Promise<FlowAnswer> {
    return this.windowed(async (call) => {
      const [trash, held] = await Promise.all([this.read(call), call('subagents.usage', {}).catch(() => null)])
      return { ok: true, text: this.texts.listed(trash, held) }
    })
  }

  restoreSteps(sessionId: string): Promise<FlowAnswer> {
    return this.windowed(async (call) => {
      const bad = this.badId(sessionId)
      if (bad) return bad
      await call('trash.restoreSubagentSteps', { sessionId })
      return { ok: true, text: this.texts.stepsRestored(sessionId) }
    })
  }

  archiveSteps(sessionId: string): Promise<FlowAnswer> {
    return this.windowed(async (call) => {
      const r = await call('subagents.trash', { sessionId })
      return { ok: true, text: this.texts.stepsArchived({ sessionId, steps: r.steps, bytes: r.bytes }) }
    })
  }

  async archive(id: string, worktree?: WorktreeChoice): Promise<ArchiveHere> {
    const here = this.host.meta.get(id)
    if (!here) return { state: 'refused', text: this.texts.notListed(id) }
    const trash = this.trash
    if (!trash) return { state: 'refused', text: this.texts.cannotArchive }
    try {
      const end = await trash.trashSession(id, worktree)
      return { state: 'done', ...(end ? { worktree: end } : {}) }
    } catch (e) {
      if (isStarred(e)) return { state: 'starred' }
      const reason = refusedReason(e)
      if (!reason) throw e
      return { state: 'refused', text: this.texts.notArchived({ id, name: here.name }, reason) }
    }
  }

  deleteArchived(caller: string, id: string, what: 'session' | 'steps', signal?: AbortSignal): Promise<FlowAnswer> {
    return this.windowed(async (call) => this.badId(id) ?? (await this.delete(call, caller, id, what, signal)))
  }

  emptyArchive(caller: string, signal?: AbortSignal): Promise<FlowAnswer> {
    return this.windowed((call) => this.empty(call, caller, signal))
  }

  private async delete(call: Calls, caller: string, id: string, what: 'session' | 'steps', signal?: AbortSignal): Promise<FlowAnswer> {
    const trash = await this.read(call)
    if (what === 'steps') {
      const t = trash.steps.find((x) => x.sessionId === id)
      if (!t) return { ok: false, error: this.texts.noStepsToDelete(id) }
      const refused = await this.ask(
        caller,
        `Delete the archived subagent steps of ${shown(t.name)}${this.texts.where(t)} for good? ${counted(t.steps, 'step')} in ${counted(t.runs, 'run')} (${bytesText(t.bytes)}) leave this computer. ` +
          'The session, its conversation and the steps not in the session archive stay. This cannot be undone.',
        signal,
      )
      if (refused) return { ok: false, error: refused }
      await call('trash.purgeSubagentSteps', { sessionId: id, upTo: t.deletedAt })
      return { ok: true, text: this.texts.stepsDeleted(t.name) }
    }
    const s = trash.sessions.find((x) => x.id === id)
    if (!s) return { ok: false, error: this.texts.notToDelete(id) }
    const goes = this.texts.goesWith(s)
    const refused = await this.ask(
      caller,
      `Delete the archived session ${shown(s.name)}${this.texts.where(s)} for good? Its ${counted(s.messages, 'message')} (${bytesText(s.bytes)}), attachments and handoff note leave this computer${goes.length ? `, and so do ${goes.join(' and ')}` : ''}. ` +
        `${s.conversationFile === 'keep' ? "The tool's own conversation file stays. " : ''}This cannot be undone.`,
      signal,
    )
    if (refused) return { ok: false, error: refused }
    await call('trash.purge', { sessionId: id })
    return { ok: true, text: this.texts.deleted({ name: s.name, id }) }
  }

  private async empty(call: Calls, caller: string, signal?: AbortSignal): Promise<FlowAnswer> {
    const named = await this.read(call)
    if (!named.sessions.length && !named.runs.length && !named.steps.length) {
      return { ok: true, text: this.texts.alreadyEmpty(named.unreached) }
    }
    const files = named.sessions.filter((s) => s.conversationFile === 'remove').length
    const trees = named.sessions.filter((s) => s.worktree).length
    const listed = named.sessions.map((s) => `${shown(s.name)}${this.texts.where(s)}`)
    const refused = await this.ask(
      caller,
      `Delete everything in the session archive: delete ${counted(named.sessions.length, 'session')}${named.runs.length ? `, ${counted(named.runs.length, 'kept mini app run')}` : ''}${named.steps.length ? ` and the archived subagent steps of ${counted(named.steps.length, 'session')}` : ''} ` +
        `for good (${bytesText(named.bytes)})? ${listed.length ? `Sessions: ${listed.join(', ')}. ` : ''}Their conversations, attachments and handoff notes leave this computer` +
        `${files ? `, with ${counted(files, 'tool conversation file')}` : ''}${trees ? `${files ? ' and' : ', with'} ${counted(trees, 'worktree')}` : ''}. ` +
        `${named.unreached.length ? `${this.texts.archivesUnreached(named.unreached.map((m) => shown(m.name)))} and is left alone. ` : ''}` +
        'What reaches the session archive after this card is not deleted. This cannot be undone.',
      signal,
    )
    if (refused) return { ok: false, error: refused }

    const now = await this.read(call)
    const nowById = new Map(now.sessions.map((s) => [s.id, s]))
    const gone: string[] = []
    const failed: EmptyFailure[] = []
    let deleted = 0
    for (const s of named.sessions) {
      const current = nowById.get(s.id)
      if (!current || !sameRow(s, current)) {
        gone.push(s.name)
        continue
      }
      try {
        await call('trash.purge', { sessionId: s.id })
        deleted++
      } catch (e) {
        failed.push({ what: 'session', name: s.name, error: errorMessage(e) })
      }
    }
    let runsDeleted = 0
    const nowRuns = new Set(now.runs.map((r) => r.runId))
    const byMachine = new Map<string | undefined, string[]>()
    for (const r of named.runs) if (nowRuns.has(r.runId)) byMachine.set(r.machine ?? undefined, [...(byMachine.get(r.machine ?? undefined) ?? []), r.runId])
    for (const [machine, runIds] of byMachine) {
      try {
        await call('trash.purgeRuns', { runIds, ...(machine ? { machine } : {}) })
        runsDeleted += runIds.length
      } catch (e) {
        failed.push({ what: 'runs', ...(machine ? { machine } : {}), error: errorMessage(e) })
      }
    }
    let stepsDeleted = 0
    for (const t of named.steps) {
      if (!now.steps.some((x) => x.sessionId === t.sessionId)) continue
      try {
        await call('trash.purgeSubagentSteps', { sessionId: t.sessionId, upTo: t.deletedAt })
        stepsDeleted++
      } catch (e) {
        failed.push({ what: 'steps', name: t.name, error: errorMessage(e) })
      }
    }
    const left = (await this.read(call).catch(() => null)) ?? now
    return { ok: true, text: this.texts.emptied({ sessions: deleted, runs: runsDeleted, steps: stepsDeleted, gone, failed, left }) }
  }

  private async ask(sessionId: string, question: string, signal?: AbortSignal): Promise<string | null> {
    return askChange(this.own().cards.hostCards, { sessionId, about: ASSISTANT_CHANGE, question, signal, refusals: { denied: this.texts.denied('deleted'), withdrawn: this.texts.withdrawn('nothing was deleted') } })
  }
}
