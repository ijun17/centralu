import type { SessionHandoff, SessionWorktree } from '../sub-modules.js'
import { errorMessage, isAssistantKind, type SessionInfo, type TrashedSession } from '@cc/protocol'
import { clearAttachments } from '../../dev-services/attachments.js'
import { gitWorktreeRemove } from '../../dev-services/git-worktree.js'
import { realOs } from '../../os/real.js'
import { rpcError } from '../../kernel/rpc-error.js'
import { isAssistantAgentFolder } from '../../data-dir.js'
import { branchWasThereKey, codeIntelligenceKey, holdsConversation, noteSeat } from '../session-facts.js'
import type { SessionCore } from '../session-core.js'
import type { SessionsModules } from '../other-modules.js'

export function conversationRemover(adapters: SessionPurgeHost['adapters'], tool: string): ((externalId: string, cwd: string) => Promise<void>) | null {
  const adapter = adapters.get(tool)
  return adapter?.deleteExternalConversation?.bind(adapter) ?? null
}

export type SessionPurgeHost = Pick<SessionCore, 'adapters' | 'meta' | 'starting' | 'store'>

export type SessionPurgeOwn = {
  readonly handoffs: Pick<SessionHandoff, 'handoffNotes'>
  readonly worktree: Pick<SessionWorktree, 'repaired' | 'root' | 'stageWorktreeRecoveryRemoval' | 'worktrees'>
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
      const cwd = this.host.store.sessions.sessionCwd(sessionId) ?? s.worktree?.path ?? record.projectPath
      const worktree = record.removeWorktree && record.projectPath ? s.worktree : null
      if (worktree && record.projectPath) await this.removeWorktree(sessionId, record.projectPath, worktree.path)
      await this.removeConversation(s, cwd).catch((e: unknown) => {
        if (!worktree) throw e
        throw rpcError(`The worktree at ${worktree.path} is deleted, but the conversation is not: ${errorMessage(e).trim()}. This entry stays in the session archive; delete it again to finish.`)
      })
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
      await this.sweepSessionFiles()
    })
  }

  conversationFile(tool: string, externalId: string | null, removeExternal: boolean): TrashedSession['conversationFile'] {
    if (!externalId) return 'none'
    if (!removeExternal || !conversationRemover(this.host.adapters, tool)) return 'keep'
    const open = [...this.host.meta.values()].some((x) => x.tool === tool && holdsConversation(x, externalId))
    return open || [...this.host.starting.values()].some((start) => start.resumes === externalId) ? 'keep' : 'remove'
  }

  private async removeConversation(s: Readonly<SessionInfo>, cwd: string | null): Promise<void> {
    const externalId = s.externalId ?? s.importedFrom
    const removeExternal = this.host.store.trash.trashedSession(s.id)?.record.removeExternal === true
    const remove = conversationRemover(this.host.adapters, s.tool)
    if (!externalId || !remove || this.conversationFile(s.tool, externalId, removeExternal) !== 'remove') return
    if (!cwd) throw rpcError('The folder this conversation ran in is unknown')
    await remove(externalId, cwd)
  }

  private async removeWorktree(sessionId: string, repo: string, path: string): Promise<void> {
    const { root, worktrees } = this.own().worktree
    const { files } = realOs()
    const refused = (cause: string, inside: readonly string[] = []) => {
      const next = inside.length
        ? `. Once ${inside.length === 1 ? 'that session is' : 'those sessions are'} archived too, you can delete this entry again; that also deletes any uncommitted files in the folder.`
        : '; remove the folder or fix the cause, then delete it again.'
      throw rpcError(`Could not remove the worktree at ${path}: ${cause}. It stays in the session archive${next}`)
    }
    const remove = () =>
      gitWorktreeRemove(repo, path, { worktreeRoot: root }).catch((e: unknown) => {
        if (!files.existsSync(path)) return
        if (!files.existsSync(repo)) {
          throw rpcError(`The project folder ${repo} is not there any more (moved or deleted), so git cannot remove its worktree at ${path}. It stays in the session archive: delete that folder yourself, then delete this entry again.`)
        }
        refused(errorMessage(e).trim())
      })
    if (files.existsSync(path)) await worktrees.holdingFolder(sessionId, path, (why, inside) => refused(`it ${why}`, inside), remove)
    else await remove()
  }

  async sweepSessionFiles(): Promise<void> {
    let trashed: Set<string> | undefined
    const kept = (id: string) => this.host.meta.has(id) || this.host.starting.has(id) || (trashed ??= this.host.store.trash.trashedIds()).has(id)
    await Promise.all([...this.host.adapters.values()].map(async (a) => a.sweepSessionFiles?.(kept))).catch((e: unknown) => console.error(`[archive] the sweep of sessions' tool files stopped: ${errorMessage(e)}`))
  }

  async emptyTrash(): Promise<{ purged: number; failed: { sessionId: string; name: string; error: string }[] }> {
    let purged = 0
    const failed: { sessionId: string; name: string; error: string }[] = []
    for (const r of this.host.store.trash.trashedNames()) {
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
