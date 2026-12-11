import type { SessionCore } from '../session-core.js'
import type { CreateSessionOpts } from '../../adapters/contract.js'
import { handoffNoteDir, handoffNotePath, sweepHandoffNotes, writeHandoffNote } from './handoff-note-files.js'
import { noteSeat } from '../session-facts.js'
import { asObj } from '../../kernel/json-value.js'
import { rpcError } from '../../kernel/rpc-error.js'
import { agentLook, errorMessage, isAssistantKind, liveBackgroundTasks, type SessionInfo } from '@cc/protocol'
import type { RecordChild, SessionTexts } from '../session-texts.js'
import type { SessionAppWiringHost } from '../session-app-wiring.js'

/**
 * What the handoff notes reach of the sessions (#428), typed as the sessions wire declares each member. The sessions wire
 * builds it with getters for its fields (`SessionsModule.parts`), so each is read when used, never kept.
 */
export type HandoffNotesHost = Pick<SessionCore, 'adapters' | 'meta' | 'store'> &
  {
    readonly sessionTexts: SessionTexts
    readonly trashing: { has(sessionId: string): boolean }
  } &
  Pick<SessionAppWiringHost, 'sessionOf'>

/**
 * A handoff's note as the sessions meet it (#102, #106, #142, #738): written from a dead agent's record or a living agent's
 * answer into the data folder, the folder a successor may read it from, the sweep of notes nobody owns, and the live session
 * that took over. What it reaches of the sessions is `HandoffNotesHost`.
 */
export class HandoffNotes {
  constructor(private readonly host: HandoffNotesHost) {}

  /**
   * The live session that took over from this one by a handoff (#738), or null: the newest successor still here. A
   * successor that was removed, or is being removed right now (`trashing`), passes on to its own successors, newest
   * first, as its children did; the nearest generation with a live one wins.
   */
  handoffHeir(sessionId: string): string | null {
    try {
      return this.host.store.handoffs.liveHeir(sessionId, (id) => this.host.meta.has(id) && !this.host.trashing.has(id))
    } catch (e) {
      // A delete never fails over this: the children stay on their own, as before #738
      console.error(`[agent-host] no handoff heir read for ${sessionId.slice(0, 8)}: ${errorMessage(e)}`)
      return null
    }
  }

  /**
   * The note folder a successor reads from (#142) — only a session that inherited a handoff gets it, and only its own
   * seat's folder (`noteSeat`). Each adapter uses it its own way
   * (`CreateSessionOpts.readableDirs`: only Claude uses it, Codex does not restrict reads at all).
   */
  handoffReadDirs(m: Pick<SessionInfo, 'projectId' | 'kind'>, inherits: boolean): Pick<CreateSessionOpts, 'readableDirs'> {
    const seat = noteSeat(m.projectId, isAssistantKind(m.kind))
    if (!inherits || !seat) return {}
    try {
      return { readableDirs: [handoffNoteDir(seat)] }
    } catch {
      // A projectId that is not a real id — there is no folder to open. The note gets read on request instead
      return {}
    }
  }

  /**
   * Deletes a handoff note that has no owner left (#106). **This never cleans up at a turn boundary:** hanging the sweep off
   * the successor's first turn (#102) still ran ahead of the reader, as it checked neither whether the first turn succeeded nor
   * whether the note was ever read (a real incident: the first turn died with a 400 in under a second and the successor was
   * left holding a path to a file that was already gone), and "was it read" is not a fact we can observe. The two moments left
   * cannot race a reader: when a session disappears (it will never read again) and at startup (no handoff is in progress); what
   * is left behind is one file in the data folder. **Cleanup only ever touches the data folder** (#142): the project's
   * `.centralu/handoff` belongs to the user's own repository, so a single symlink could point it at the repository root or
   * outside it (measured: a startup cleanup once deleted a README.md). A note in that old location is never looked at.
   */
  async sweepOrphanHandoffNotes(seat?: string): Promise<void> {
    /*
     * Ownership is asked per note, at the moment that note is judged, not snapshotted before the folder is read. The sweep
     * awaits the listing and each delete, and in that time a handoff can finish and its predecessor be deleted (the last step
     * of a handoff): the predecessor leaves `meta`, and only a claim or the session archive read now still says the note has a
     * reader. A snapshot taken earlier would say neither, and the note the successor had just been pointed at would be deleted.
     */
    await sweepHandoffNotes(
      (owner) =>
        this.host.meta.has(owner) ||
        // A session in the session archive still owns its note (#204); only purging lets it go
        this.host.store.trash.trashedIds().has(owner) ||
        this.host.store.handoffs.handoffPredecessors().has(owner),
      seat,
    )
  }

  /** The session's own id and those it took over from, nearest first (#1487): what a note written by it names for the successor */
  private lineageOf(sessionId: string): string[] {
    try {
      return [sessionId, ...this.host.store.handoffs.lineage(sessionId)]
    } catch (e) {
      // A note is never held back over its lineage line
      console.error(`[agent-host] no handoff lineage read for ${sessionId.slice(0, 8)}: ${errorMessage(e)}`)
      return []
    }
  }

  /**
   * A handoff record (#78), built **without calling that session's tool**, which may be the one that cannot respond: the
   * material is the full original text in our own store plus (for codex) the last compact summary from the rollout file;
   * neither failing blocks the record, and with no summary the builder falls back to compressing the original text. **The
   * result is written out as a file** (#102), and the text is returned too, so the caller can pull out the first few lines
   * as a preview.
   */
  async exportHandoffRecord(sessionId: string, toTool?: string): Promise<{ text: string; path: string }> {
    const m = this.host.sessionOf(sessionId)
    const seat = noteSeat(m.projectId, isAssistantKind(m.kind))
    if (!seat) throw rpcError('Only project sessions and the Assistant can hand off')
    const rows = this.host.store.messages.loadMessages(sessionId, 1_000_000)
    // Pivot = the last **successful** compaction marker — a failed compaction folded nothing at all
    let pivotSeq: number | null = null
    for (const r of rows) {
      const p = r.payload as { type?: string; failed?: boolean }
      if (r.kind === 'marker' && p.type === 'compaction' && !p.failed) pivotSeq = r.seq
    }
    const externalId = m.externalId ?? m.importedFrom
    const summary = externalId
      ? ((await this.host.adapters.get(m.tool)?.lastCompactSummary?.(externalId).catch(() => null)) ?? null)
      : null
    // The note of the session this one took over from (#1481): its handoff marker names it. Named in the header, never copied in
    let previousNote: string | null = null
    for (const r of rows) {
      const p = asObj(r.payload)
      if (r.kind !== 'marker' || p.type !== 'handoff' || typeof p.fromSessionId !== 'string' || !p.fromSessionId) continue
      try {
        previousNote = handoffNotePath(seat, p.fromSessionId)
      } catch {
        // A marker that names no real session names no note
        previousNote = null
      }
    }
    // The sessions it started or holds and its running background work, for the contents section (#1481)
    const children: RecordChild[] = [...this.host.meta.values()]
      .filter((s) => s.id !== sessionId && (s.askedBy === sessionId || s.parentSessionId === sessionId))
      .map((s) => {
        // Where it stands as an agent reads it (`agentLook`): a child paused on its own background work is not finished
        const look = agentLook(s)
        return { id: s.id, name: s.name, state: look === 'waiting' ? 'waiting for the person' : look }
      })
    const background = liveBackgroundTasks(m.backgroundTasks ?? []).map((t) => ({ id: t.id, kind: t.kind, description: t.description, ...(t.timer ? { timer: true } : {}) }))
    const text = this.host.sessionTexts.handoffRecord({ name: m.name, tool: m.tool, toTool, summary, rows, pivotSeq, previousNote, lineage: this.host.sessionTexts.lineage(this.lineageOf(sessionId)), children, background })
    // Written into the data folder (#142) — nothing at all is written into the user's own repository
    return { text, path: await writeHandoffNote(seat, sessionId, text) }
  }
}
