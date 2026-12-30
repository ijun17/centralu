import type { SessionHandoff, SessionWorktree } from '../sub-modules.js'
import { isAssistantKind, type SessionInfo, type TrashedSession } from '@cc/protocol'
import { clearAttachments } from '../../dev-services/attachments.js'
import { realOs } from '../../os/real.js'
import { rpcError } from '../../kernel/rpc-error.js'
import { isAssistantAgentFolder } from '../../data-dir.js'
import { branchWasThereKey, codeIntelligenceKey, noteSeat } from '../session-facts.js'
import type { SessionCore } from '../session-core.js'
import type { SessionsModules } from '../other-modules.js'

export function conversationRemover(adapters: SessionPurgeHost['adapters'], tool: string): ((externalId: string, cwd: string) => Promise<void>) | null {
  const adapter = adapters.get(tool)
  return adapter?.canDeleteConversations?.() === false ? null : (adapter?.deleteExternalConversation?.bind(adapter) ?? null)
}

export type SessionPurgeHost = Pick<SessionCore, 'adapters' | 'onConversation' | 'store'>

export type SessionPurgeOwn = {
  readonly handoffs: Pick<SessionHandoff, 'handoffNotes'>
  readonly worktree: Pick<SessionWorktree, 'folders' | 'repaired' | 'stageWorktreeRecoveryRemoval'>
}

export class SessionPurge {
  constructor(
    private readonly host: SessionPurgeHost,
    private readonly own: () => SessionPurgeOwn,
    private readonly modules: () => Pick<SessionsModules, 'usage'>,
    private readonly op: <T>(sessionId: string, run: () => Promise<T>) => Promise<T>,
  ) {}

  async purgeSession(sessionId: string): Promise<void> {
    return this.op(sessionId, async () => {
      await this.own().worktree.repaired
      const t = this.host.store.trash.trashedSession(sessionId)
      if (!t) throw rpcError(`Not in the session archive: ${sessionId}`, 'session_not_found')
      const { session: s, record } = t
      const cwd = s.folder ?? record.projectPath
      const { folders } = this.own().worktree
      const end = await folders.end(cwd, record.removeWorktree ? 'delete' : undefined)
      const made = folders.madeFor(cwd)
      if (end?.folder === 'stayed' && made && !folders.inUse(made)) {
        const at = await folders.status(sessionId).catch(() => null)
        const way = at && !at.stays ? ', where “Delete worktree…” deletes the worktree with everything in it' : ''
        throw rpcError(`The worktree at ${made.checkout} was not deleted: ${end.reason}. The session stays in the session archive${way}.`)
      }
      await this.removeConversation(s, cwd)
      const recoveryRemoval = await this.own().worktree.stageWorktreeRecoveryRemoval(sessionId)
      try {
        await this.host.store.trash.purgeSession(sessionId)
        this.modules().usage.recorder.forget(sessionId)
        this.modules().usage.ledger.forget(sessionId)
        this.host.store.settings.deleteAppSetting(codeIntelligenceKey(sessionId))
        this.host.store.settings.deleteAppSetting(branchWasThereKey(sessionId))
      } catch (e) {
        await recoveryRemoval.abort().catch((cause: Error) => console.error(`[archive] recovery files of ${sessionId.slice(0, 8)} could not be put back after a failed purge and stay aside until the next start: ${cause.message}`))
        throw e
      }
      await recoveryRemoval.commit().catch(() => {})
      await clearAttachments(sessionId).catch(() => {})
      if (cwd && isAssistantAgentFolder(cwd)) {
        await realOs().files.promises.rm(cwd, { recursive: true, force: true }).catch((e: Error) => console.error(`[archive] the folder of ${sessionId.slice(0, 8)} could not be removed: ${e.message}`))
      }
      const seat = noteSeat(record.projectId, isAssistantKind(s.kind))
      if (seat) await this.own().handoffs.handoffNotes.sweepOrphanHandoffNotes(seat).catch(() => {})
    })
  }

  conversationFile(tool: string, externalId: string | null, removeExternal: boolean, removable = () => conversationRemover(this.host.adapters, tool) !== null): TrashedSession['conversationFile'] {
    if (!externalId) return 'none'
    if (!removeExternal || !removable()) return 'keep'
    return this.host.onConversation(tool, externalId).length > 0 ? 'keep' : 'remove'
  }

  private async removeConversation(s: Readonly<SessionInfo>, cwd: string | null): Promise<void> {
    const { externalId } = s
    const removeExternal = this.host.store.trash.trashedSession(s.id)?.record.removeExternal === true
    const remove = conversationRemover(this.host.adapters, s.tool)
    if (!externalId || !remove || this.conversationFile(s.tool, externalId, removeExternal) !== 'remove') return
    if (!cwd) throw rpcError('The folder this conversation ran in is unknown')
    await remove(externalId, cwd)
  }
}
