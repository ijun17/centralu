import { errorMessage } from '@cc/protocol'
import type { AgentAdapter } from '../../adapters/contract.js'
import { clearAttachments } from '../../dev-services/attachments.js'
import { gitWorktreeRemove } from '../../dev-services/git-worktree.js'
import type { Store } from '../../dev-services/store.js'
import { realOs } from '../../os/real.js'
import { rpcError } from '../../kernel/rpc-error.js'
import { isAssistantAgentFolder } from '../../data-dir.js'
import type { RestartPolicy } from '../restart-policy.js'
import { branchWasThereKey, codeIntelligenceKey } from '../session-facts.js'
import type { SessionRecord } from '../session-record.js'
import type { StagedRemoval } from '../ports.js'
import type { SessionCore } from '../session-core.js'
import type { SessionsModules } from '../other-modules.js'

/** The refusal when the person asked for a tool's conversation file to go and the tool cannot delete it: at archive time and at purge */
export const cannotDeleteConversation = (tool: string) => rpcError(`${tool} does not support deleting its conversation file`)

/**
 * What deletes the conversation file of a session of `tool`, at archive time and at purge: its adapter's delete; a tool that
 * cannot delete it is refused. Null for a tool this build does not run: nothing here knows that tool's files, so the session
 * goes and the file stays, never a refusal (#2711)
 */
export function conversationRemover(adapters: SessionPurgeHost['adapters'], tool: string): ((externalId: string, cwd: string) => Promise<void>) | null {
  const adapter = adapters.get(tool)
  if (!adapter) return null
  const remove = adapter.deleteExternalConversation?.bind(adapter)
  if (!remove) throw cannotDeleteConversation(tool)
  return remove
}

/** What deleting for good reaches of the sessions, part of `SessionTrashHost` */
export type SessionPurgeHost = {
  readonly adapters: Map<string, AgentAdapter>
  readonly meta: SessionCore['meta']
  readonly record: SessionRecord
  readonly recoveryRepair: Promise<void>
  readonly restartPolicy: RestartPolicy
  readonly store: Store
  sweepOrphanHandoffNotes: (projectId?: string) => Promise<void>
  readonly worktreeRoot: string
  /** A purge's removal of the session's recovery snapshots, staged before its rows go (`SessionWorktree.stageWorktreeRecoveryRemoval`) */
  stageWorktreeRecoveryRemoval: (sessionId: string) => Promise<StagedRemoval>
}

/**
 * Deleting archived sessions for good, the session archive's one step that cannot be undone: one session, every one, and the
 * tool files of sessions gone. `op` is the archive's one-move-at-a-time per session (`SessionTrash.trashOp`), so a purge never
 * runs beside another purge or the archiving of the same session.
 */
export class SessionPurge {
  constructor(
    private readonly host: SessionPurgeHost,
    private readonly modules: () => Pick<SessionsModules, 'usage'>,
    private readonly op: <T>(sessionId: string, run: () => Promise<T>) => Promise<T>,
  ) {}

  /**
   * Deletes a session in the session archive for good (#204) — only the person, only from Settings. The agents' tools and the
   * apps' broker have no path here; the RPC is the only caller.
   *
   * Order: the tool's conversation file first, when the person chose it. If that fails the purge stops and the
   * session stays in the session archive — answering "deleted" while the original lives is the worst outcome (a person
   * believes 550MB is gone). It is skipped when a live session holds the same conversation (it was pulled back
   * from Past conversations meanwhile): deleting it would take that session's history. Then the worktree, when
   * chosen (a failure does not stop the purge — its folder is plain files the person can still remove). Then our
   * rows, and last the recovery files, the attachments and the handoff note, which have to outlive the rows that
   * point at them.
   */
  async purgeSession(sessionId: string): Promise<void> {
    return this.op(sessionId, async () => {
      await this.host.recoveryRepair
      const t = this.host.store.trash.trashedSession(sessionId)
      if (!t) throw rpcError(`Not in the session archive: ${sessionId}`, 'session_not_found')
      const { session: s, record } = t
      const cwd = this.host.store.sessions.sessionCwd(sessionId) ?? s.worktree?.path ?? record.projectPath
      const externalId = s.externalId ?? s.importedFrom
      if (record.removeExternal && externalId) {
        const held = [...this.host.meta.values()].some(
          (x) => x.tool === s.tool && (x.externalId === externalId || x.importedFrom === externalId),
        )
        if (!held) {
          const remove = conversationRemover(this.host.adapters, s.tool)
          if (remove) {
            if (!cwd) throw rpcError('The folder this conversation ran in is unknown')
            await remove(externalId, cwd)
          }
        }
      }
      if (record.removeWorktree && s.worktree && record.projectPath) {
        /*
         * Removed with force — reaching this point means the person was told "there are uncommitted
         * changes" and answered delete anyway. Without force, git would refuse and nothing would ever
         * get removed at all.
         */
        /*
         * A removal that fails stops the purge, and the entry stays to be tried again (#841 item 6): swallowed, the
         * record went and the folder stayed, with nothing left in Centralu that knew of it. A folder already gone is
         * what was asked for.
         */
        const path = s.worktree.path
        const repo = record.projectPath
        await gitWorktreeRemove(repo, path, { worktreeRoot: this.host.worktreeRoot }).catch((e: unknown) => {
          if (!realOs().files.existsSync(path)) return
          // The project folder moved or went (#990): git has no repository to remove it from, and only the person can
          if (!realOs().files.existsSync(repo)) {
            throw rpcError(`The project folder ${repo} is not there any more (moved or deleted), so git cannot remove its worktree at ${path}. It stays in the session archive: delete that folder yourself, then delete this entry again.`)
          }
          const cause = errorMessage(e).trim()
          throw rpcError(`Could not remove the worktree at ${path}: ${cause}. It stays in the session archive; remove the folder or fix the cause, then delete it again.`)
        })
      }
      /*
       * The recovery files go only once the rows are gone (#647): cleared first, a failed database step would leave
       * a trash entry whose recovery files are gone. Set aside before, so a folder that cannot be removed still stops the
       * purge while the entry is retryable; put back when the rows stay.
       */
      const recoveryRemoval = await this.host.stageWorktreeRecoveryRemoval(sessionId)
      try {
        await this.host.store.trash.purgeSession(sessionId)
        // Straight after the rows went, with nothing awaited between: a flush cannot bring them back
        this.modules().usage.recorder.forget(sessionId)
        this.modules().usage.ledger.forget(sessionId)
        this.host.restartPolicy.forgetBackground(sessionId)
        this.host.store.settings.deleteAppSetting(codeIntelligenceKey(sessionId))
        this.host.store.settings.deleteAppSetting(branchWasThereKey(sessionId))
      } catch (e) {
        // Not swallowed: the folder left aside carries the session id, and the next start puts it back (#647)
        await recoveryRemoval.abort().catch((cause: Error) => console.error(`[archive] recovery files of ${sessionId.slice(0, 8)} could not be put back after a failed purge and stay aside until the next start: ${cause.message}`))
        throw e
      }
      await recoveryRemoval.commit().catch(() => {})
      await clearAttachments(sessionId).catch(() => {})
      // An Assistant's child worked in a folder of its own (#853, #994), which goes with it
      if (cwd && isAssistantAgentFolder(cwd)) {
        await realOs().files.promises.rm(cwd, { recursive: true, force: true }).catch((e: Error) => console.error(`[archive] the folder of ${sessionId.slice(0, 8)} could not be removed: ${e.message}`))
      }
      /*
       * Sweeps up the handoff note that lost its purpose along with this session (#106). It matters
       * that this runs **after** the row is gone — the session that was just deleted must not still
       * appear to be holding on to its own note. The note the deleted session had inherited (under its
       * predecessor's name) is also caught in this same pass.
       */
      if (record.projectId) await this.host.sweepOrphanHandoffNotes(record.projectId).catch(() => {})
      await this.sweepSessionFiles()
    })
  }

  /**
   * What each tool's adapter keeps per session (`AgentAdapter.sweepSessionFiles`), for the sessions deleted for good: after
   * a purge, and at the host's start for a purge that ended before it. A session being started is kept from before its
   * launch (`unborn`), and an archived one until it is purged. Never throws: what stays is swept at a later one
   */
  async sweepSessionFiles(): Promise<void> {
    let trashed: Set<string> | undefined
    const kept = (id: string) => this.host.meta.has(id) || this.host.record.unborn.has(id) || (trashed ??= this.host.store.trash.trashedIds()).has(id)
    await Promise.all([...this.host.adapters.values()].map(async (a) => a.sweepSessionFiles?.(kept))).catch((e: unknown) => console.error(`[archive] the sweep of sessions' tool files stopped: ${errorMessage(e)}`))
  }

  /**
   * Deletes every session in the session archive for good. One that fails stays and is reported; the rest go on. The app-agent run
   * records (#378) are the window's to delete by id (`purgeTrashedRuns`), so a linked machine's are never emptied unseen.
   */
  async emptyTrash(): Promise<{ purged: number; failed: { sessionId: string; name: string; error: string }[] }> {
    let purged = 0
    const failed: { sessionId: string; name: string; error: string }[] = []
    for (const r of this.host.store.trash.listTrash()) {
      try {
        await this.purgeSession(r.id)
        purged++
      } catch (e) {
        failed.push({ sessionId: r.id, name: r.name, error: errorMessage(e) })
      }
    }
    return { purged, failed }
  }
}
