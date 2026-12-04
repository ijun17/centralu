import { ASSISTANT_CHANGE, SessionId, type TrashedRun, type TrashedSession, type TrashedSubagentSteps, type SessionInfo } from '@cc/protocol'
import type { TrashRequest } from '../adapters/contract.js'
import type { HostCards } from './host-cards.js'
import { bytesText } from '../bytes-text.js'
import { plainQuoted, plural } from './tool-answers.js'
import { callWindow, issuesOf, type WindowRpc } from './window-rpc.js'
import { Starred } from './starred.js'
import type { SessionTrash } from './session-trash.js'

export type { TrashRequest }

export type TrashAnswer = { ok: true; text: string } | { ok: false; error: string }

/** What the session archive held, read through the window's `trash.list` (all linked machines merged, the unreached named) */
export type Trash = { sessions: TrashedSession[]; runs: TrashedRun[]; steps: TrashedSubagentSteps[]; bytes: number; unreached: { name: string }[] }
/** The sessions holding subagent steps that could be archived (`subagents.usage`) */
export type HeldSteps = { sessions: { name: string; sessionId: string; machine?: string | null; steps: number; runs: number; bytes: number }[] }
/** One thing `delete_all_archived` could not delete, and why */
export type EmptyFailure = { what: 'session' | 'steps'; name: string; error: string } | { what: 'runs'; machine?: string; error: string }

/**
 * The words of the archive commands' answers, which the MCP module writes (design §10: `ARCHIVE_TEXTS`, tools/centralu/archive.ts);
 * the flow passes the facts. The person's cards are worded here
 */
export type ArchiveTexts = {
  noWindow: string
  listed(trash: Trash, held: HeldSteps | null): string
  stepsArchived(f: { sessionId: string; steps: number; bytes: number }): string
  archiveSelf: string
  notListed(id: string): string
  unreachable(name: string): string
  cannotArchive: string
  starred(f: { name: string; id: string }): string
  archived(f: { name: string; id: string; machine: string | null; worktree: boolean }): string
  stepsRestored(id: string): string
  notToRestore(id: string): string
  restored(f: { name: string; id: string; project: string | null }): string
  noStepsToDelete(id: string): string
  stepsDeleted(name: string): string
  notToDelete(id: string): string
  goneWhileCard(name: string): string
  changedWhileCard(name: string): string
  deleted(f: { name: string; id: string }): string
  alreadyEmpty(unreached: readonly { name: string }[]): string
  emptied(f: { sessions: number; runs: number; steps: number; gone: readonly string[]; failed: readonly EmptyFailure[]; left: Trash | null }): string
  denied(notDone: string): string
  withdrawn(notDone: string): string
}

/** What the session archive commands reach of the session manager: its cards */
export type TrashFlowHost = { readonly hostCards: Pick<HostCards, 'askHost'>; readonly archiveTexts: ArchiveTexts } & { readonly meta: ReadonlyMap<string, Pick<SessionInfo, 'permissionPreset' | 'name' | 'worktree'>> } & {
  /** The move to the session archive, which refuses a starred session (`Starred`): the one star check. None in the window's purge-only flow */
  readonly trash?: Pick<SessionTrash, 'trashSession'>
}

/** A name as one quoted line the person or the model reads (`plainQuoted`) */
export const shown = (name: string): string => plainQuoted(name)

/** What deleting an archived session for good takes with it besides its conversation, as the window's row says it */
export function goesWith(s: TrashedSession): string[] {
  const parts: string[] = []
  if (s.conversationFile === 'remove') parts.push("the tool's own conversation file")
  if (s.worktree?.remove) parts.push(`the worktree at ${shown(s.worktree.path)}`)
  return parts
}

/** Where a row is kept, when it is not on this computer */
export const where = (m: { machine?: string | null }) => (m.machine ? ` on the linked machine ${shown(m.machine)}` : '')

/** Whether a trashed row is still what a card named: not restored and deleted again since, nor changed in what goes with it */
function sameRow(a: TrashedSession, b: TrashedSession): boolean {
  return a.deletedAt === b.deletedAt && a.messages === b.messages && a.conversationFile === b.conversationFile && a.worktree?.path === b.worktree?.path && a.worktree?.remove === b.worktree?.remove
}

/**
 * The Assistant's session archive commands (#1219): `list_archive`, `restore_archived` and `archive_subagent_steps` act at once, as
 * the window's Archive screen does; `delete_archived` and `delete_all_archived` delete for good, and wait for a card that names
 * what goes (an `other` card, `ASSISTANT_CHANGE`, every preset, allow or deny only). Each is the call the window
 * makes (`trash.list`, `trash.restore`, `subagents.trash`, `trash.purge`, `trash.purgeSubagentSteps`,
 * `trash.purgeRuns`) through the router, so a linked machine's session archive is reached the way the window reaches it.
 *
 * Deleting never takes what the card did not name. Both deletes read the session archive again after Allow: a session restored
 * meanwhile is not deleted, and one that arrived while the card stood stays, as the window's own Delete all archived sessions never
 * deletes what it did not list (`trash.empty` is not called, for that reason: it takes everything there is).
 */
export class TrashFlow {
  private rpc: WindowRpc | null = null

  constructor(private readonly host: TrashFlowHost) {}

  useRpc(rpc: WindowRpc): void {
    this.rpc = rpc
  }

  private get texts(): ArchiveTexts {
    return this.host.archiveTexts
  }

  async run(sessionId: string, req: TrashRequest, signal?: AbortSignal): Promise<TrashAnswer> {
    const rpc = this.rpc
    if (!rpc) return { ok: false, error: this.texts.noWindow }
    try {
      // The window's own check of an id, said before the session archive is read to look for it
      if (req.action === 'restore' || req.action === 'delete' || req.action === 'delete_session') {
        const id = SessionId.safeParse(req.sessionId)
        if (!id.success) return { ok: false, error: issuesOf(id.error) }
      }
      switch (req.action) {
        case 'list':
          return await this.list(rpc)
        case 'restore':
          return await this.restore(rpc, sessionId, req.sessionId, req.what, signal)
        case 'archive_steps': {
          const r = await callWindow(rpc, 'subagents.trash', { sessionId: req.sessionId })
          return { ok: true, text: this.texts.stepsArchived({ sessionId: req.sessionId, steps: r.steps, bytes: r.bytes }) }
        }
        case 'delete_session':
          return await this.archive(sessionId, req.sessionId)
        case 'delete':
          return await this.delete(rpc, sessionId, req.sessionId, req.what, signal)
        case 'empty':
          return await this.empty(rpc, sessionId, signal)
      }
    } catch (e) {
      return { ok: false, error: (e as Error).message }
    }
  }

  private async read(rpc: WindowRpc): Promise<Trash> {
    const t = await callWindow(rpc, 'trash.list', {})
    return { sessions: t.sessions, runs: t.runs, steps: t.subagentSteps ?? [], bytes: t.bytes, unreached: t.unreached ?? [] }
  }

  private async list(rpc: WindowRpc): Promise<TrashAnswer> {
    const [trash, held] = await Promise.all([this.read(rpc), callWindow(rpc, 'subagents.usage', {}).catch(() => null)])
    return { ok: true, text: this.texts.listed(trash, held) }
  }

  /**
   * The one archive (design §6 "세션 보관은 카드 없이"): `sessions` archive and delete_session both come here. No card, no refusal by
   * kind, and a busy session is archived too: its process stops, and W19 tells the senders of the mail it owed (§5.7). Who may archive
   * whom is the role table's, checked before (tools/roles.ts); the person's star is checked once, where every archive passes
   * (`SessionTrash`, `Starred`). A linked machine's session is moved by its own `agents.deleteSession`
   */
  async archive(caller: string, id: string): Promise<TrashAnswer & { starred?: true }> {
    if (id === caller) return { ok: false, error: this.texts.archiveSelf }
    // This host's own session is read here; a linked machine's from the window's list, which mirrors it
    const here = this.host.meta.get(id)
    const rpc = this.rpc
    const row = here ? { name: here.name, machine: null, worktree: here.worktree, unreachable: false } : rpc ? (await callWindow(rpc, 'sessions.list', {})).find((s) => s.id === id) : undefined
    if (!row) return { ok: false, error: this.texts.notListed(id) }
    if (row.unreachable) return { ok: false, error: this.texts.unreachable(row.name) }
    if (row.machine && rpc) {
      await callWindow(rpc, 'agents.deleteSession', { sessionId: id, deleteWorktree: false, deleteExternal: false })
    } else {
      const trash = this.host.trash
      if (!trash) return { ok: false, error: this.texts.cannotArchive }
      try {
        await trash.trashSession(id)
      } catch (e) {
        if (e instanceof Starred) return { ok: false, starred: true, error: this.texts.starred({ name: row.name, id }) }
        throw e
      }
    }
    return { ok: true, text: this.texts.archived({ name: row.name, id, machine: row.machine ?? null, worktree: !!row.worktree }) }
  }

  private async restore(rpc: WindowRpc, caller: string, id: string, what: 'session' | 'steps', signal?: AbortSignal): Promise<TrashAnswer> {
    if (what === 'steps') {
      await callWindow(rpc, 'trash.restoreSubagentSteps', { sessionId: id })
      return { ok: true, text: this.texts.stepsRestored(id) }
    }
    // A session whose project was deleted brings the project back: its folder is registered again, which asks like add_project
    const row = (await this.read(rpc)).sessions.find((x) => x.id === id)
    if (!row) return { ok: false, error: this.texts.notToRestore(id) }
    if (row.project && !row.project.exists) {
      const refused = await this.ask(
        caller,
        `Restore ${shown(row.name)}${where(row)} from the session archive? Its project ${shown(row.project.name)} was deleted, so restoring registers its folder ` +
          `${row.project.path ? shown(row.project.path) : '(whose path is gone)'} as a project again, untrusted, as the Archive screen's Restore does.`,
        signal,
        'restored',
      )
      if (refused) return { ok: false, error: refused }
    }
    const r = await callWindow(rpc, 'trash.restore', { sessionId: id })
    return { ok: true, text: this.texts.restored({ name: r.session.name, id: r.session.id, project: r.project?.name ?? null }) }
  }

  private async delete(rpc: WindowRpc, caller: string, id: string, what: 'session' | 'steps', signal?: AbortSignal): Promise<TrashAnswer> {
    const trash = await this.read(rpc)
    if (what === 'steps') {
      const t = trash.steps.find((x) => x.sessionId === id)
      if (!t) return { ok: false, error: this.texts.noStepsToDelete(id) }
      const refused = await this.ask(
        caller,
        `Delete the archived subagent steps of ${shown(t.name)}${where(t)} for good? ${plural(t.steps, 'step')} in ${plural(t.runs, 'run')} (${bytesText(t.bytes)}) leave this computer. ` +
          'The session, its conversation and the steps not in the session archive stay. This cannot be undone.',
        signal,
      )
      if (refused) return { ok: false, error: refused }
      // Only the steps archived up to the entry the card named: later ones are not deleted unseen
      await callWindow(rpc, 'trash.purgeSubagentSteps', { sessionId: id, upTo: t.deletedAt })
      return { ok: true, text: this.texts.stepsDeleted(t.name) }
    }
    const s = trash.sessions.find((x) => x.id === id)
    if (!s) return { ok: false, error: this.texts.notToDelete(id) }
    const goes = goesWith(s)
    const refused = await this.ask(
      caller,
      `Delete the archived session ${shown(s.name)}${where(s)} for good? Its ${plural(s.messages, 'message')} (${bytesText(s.bytes)}), attachments and handoff note leave this computer${goes.length ? `, and so do ${goes.join(' and ')}` : ''}. ` +
        `${s.conversationFile === 'keep' ? "The tool's own conversation file stays. " : ''}This cannot be undone.`,
      signal,
    )
    if (refused) return { ok: false, error: refused }
    // Still in the session archive? It may have been restored while the card stood, and a restored session is not to be deleted; gone is gone
    const again = await this.read(rpc)
    const now = again.sessions.find((x) => x.id === id)
    if (!now) return { ok: false, error: this.texts.goneWhileCard(s.name) }
    if (!sameRow(s, now)) return { ok: false, error: this.texts.changedWhileCard(s.name) }
    await callWindow(rpc, 'trash.purge', { sessionId: id })
    return { ok: true, text: this.texts.deleted({ name: s.name, id }) }
  }

  private async empty(rpc: WindowRpc, caller: string, signal?: AbortSignal): Promise<TrashAnswer> {
    const named = await this.read(rpc)
    if (!named.sessions.length && !named.runs.length && !named.steps.length) {
      return { ok: true, text: this.texts.alreadyEmpty(named.unreached) }
    }
    const files = named.sessions.filter((s) => s.conversationFile === 'remove').length
    const trees = named.sessions.filter((s) => s.worktree?.remove).length
    const listed = [
      ...named.sessions.slice(0, 10).map((s) => `${shown(s.name)}${where(s)}`),
      ...(named.sessions.length > 10 ? [`and ${named.sessions.length - 10} more sessions`] : []),
    ]
    const refused = await this.ask(
      caller,
      `Delete everything in the session archive: delete ${plural(named.sessions.length, 'session')}${named.runs.length ? `, ${plural(named.runs.length, 'kept app run')}` : ''}${named.steps.length ? ` and the archived subagent steps of ${plural(named.steps.length, 'session')}` : ''} ` +
        `for good (${bytesText(named.bytes)})? ${listed.length ? `Sessions: ${listed.join(', ')}. ` : ''}Their conversations, attachments and handoff notes leave this computer` +
        `${files ? `, with ${plural(files, 'tool conversation file')}` : ''}${trees ? `${files ? ' and' : ', with'} ${plural(trees, 'worktree')}` : ''}. ` +
        `${named.unreached.length ? `The session archive on ${named.unreached.map((m) => shown(m.name)).join(', ')} could not be reached and is left alone. ` : ''}` +
        'What reaches the session archive after this card is not deleted. This cannot be undone.',
      signal,
    )
    if (refused) return { ok: false, error: refused }

    // Only what the card named and is still there: a session restored meanwhile stays, one added meanwhile stays
    const now = await this.read(rpc)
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
        await callWindow(rpc, 'trash.purge', { sessionId: s.id })
        deleted++
      } catch (e) {
        failed.push({ what: 'session', name: s.name, error: (e as Error).message })
      }
    }
    // Run records, one call per machine as the window makes them
    let runsDeleted = 0
    const nowRuns = new Set(now.runs.map((r) => r.runId))
    const byMachine = new Map<string | undefined, string[]>()
    for (const r of named.runs) if (nowRuns.has(r.runId)) byMachine.set(r.machine ?? undefined, [...(byMachine.get(r.machine ?? undefined) ?? []), r.runId])
    for (const [machine, runIds] of byMachine) {
      try {
        await callWindow(rpc, 'trash.purgeRuns', { runIds, ...(machine ? { machine } : {}) })
        runsDeleted += runIds.length
      } catch (e) {
        failed.push({ what: 'runs', ...(machine ? { machine } : {}), error: (e as Error).message })
      }
    }
    let stepsDeleted = 0
    for (const t of named.steps) {
      if (!now.steps.some((x) => x.sessionId === t.sessionId)) continue
      try {
        await callWindow(rpc, 'trash.purgeSubagentSteps', { sessionId: t.sessionId, upTo: t.deletedAt })
        stepsDeleted++
      } catch (e) {
        failed.push({ what: 'steps', name: t.name, error: (e as Error).message })
      }
    }
    const left = (await this.read(rpc).catch(() => null)) ?? now
    return { ok: true, text: this.texts.emptied({ sessions: deleted, runs: runsDeleted, steps: stepsDeleted, gone, failed, left }) }
  }

  /** The delete card, allow or deny only (`ASSISTANT_CHANGE`): the refusal the Assistant reads, or null once allowed */
  private async ask(sessionId: string, question: string, signal?: AbortSignal, notDone: 'deleted' | 'restored' | 'archived' = 'deleted'): Promise<string | null> {
    const decision = await this.host.hostCards.askHost(sessionId, { kind: 'other', about: ASSISTANT_CHANGE, raw: question }, signal, { alwaysAsk: true })
    if (decision === 'deny') return this.texts.denied(notDone)
    if (decision === null) return this.texts.withdrawn(`nothing was ${notDone}`)
    return null
  }
}
