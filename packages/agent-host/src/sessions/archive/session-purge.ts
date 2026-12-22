import { errorMessage, isAssistantKind } from '@cc/protocol'
import type { AgentAdapter } from '../../adapters/contract.js'
import { clearAttachments } from '../../dev-services/attachments.js'
import { gitWorktreeRemove } from '../../dev-services/git-worktree.js'
import type { Store } from '../../dev-services/store.js'
import { realOs } from '../../os/real.js'
import { rpcError } from '../../kernel/rpc-error.js'
import { isAssistantAgentFolder } from '../../data-dir.js'
import type { RestartPolicy } from '../restart-policy.js'
import { branchWasThereKey, codeIntelligenceKey, noteSeat } from '../session-facts.js'
import type { SessionRecord } from '../session-record.js'
import type { StagedRemoval } from '../ports.js'
import type { SessionCore } from '../session-core.js'
import type { SessionsModules } from '../other-modules.js'

export function conversationRemover(adapters: SessionPurgeHost['adapters'], tool: string): ((externalId: string, cwd: string) => Promise<void>) | null {
  const adapter = adapters.get(tool)
  return adapter?.deleteExternalConversation?.bind(adapter) ?? null
}

export type SessionPurgeHost = {
  readonly adapters: Map<string, AgentAdapter>
  readonly meta: SessionCore['meta']
  readonly record: SessionRecord
  readonly starting: SessionCore['starting']
  readonly recoveryRepair: Promise<void>
  readonly restartPolicy: RestartPolicy
  readonly store: Store
  sweepOrphanHandoffNotes: (seat?: string) => Promise<void>
  readonly worktreeRoot: string
  stageWorktreeRecoveryRemoval: (sessionId: string) => Promise<StagedRemoval>
}

export class SessionPurge {
  constructor(
    private readonly host: SessionPurgeHost,
    private readonly modules: () => Pick<SessionsModules, 'usage'>,
    private readonly op: <T>(sessionId: string, run: () => Promise<T>) => Promise<T>,
  ) {}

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
        const path = s.worktree.path
        const repo = record.projectPath
        await gitWorktreeRemove(repo, path, { worktreeRoot: this.host.worktreeRoot }).catch((e: unknown) => {
          if (!realOs().files.existsSync(path)) return
          if (!realOs().files.existsSync(repo)) {
            throw rpcError(`The project folder ${repo} is not there any more (moved or deleted), so git cannot remove its worktree at ${path}. It stays in the session archive: delete that folder yourself, then delete this entry again.`)
          }
          const cause = errorMessage(e).trim()
          throw rpcError(`Could not remove the worktree at ${path}: ${cause}. It stays in the session archive; remove the folder or fix the cause, then delete it again.`)
        })
      }
      const recoveryRemoval = await this.host.stageWorktreeRecoveryRemoval(sessionId)
      try {
        await this.host.store.trash.purgeSession(sessionId)
        this.modules().usage.recorder.forget(sessionId)
        this.modules().usage.ledger.forget(sessionId)
        this.host.restartPolicy.forgetBackground(sessionId)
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
      if (seat) await this.host.sweepOrphanHandoffNotes(seat).catch(() => {})
      await this.sweepSessionFiles()
    })
  }

  async sweepSessionFiles(): Promise<void> {
    let trashed: Set<string> | undefined
    const kept = (id: string) => this.host.meta.has(id) || this.host.starting.has(id) || (trashed ??= this.host.store.trash.trashedIds()).has(id)
    await Promise.all([...this.host.adapters.values()].map(async (a) => a.sweepSessionFiles?.(kept))).catch((e: unknown) => console.error(`[archive] the sweep of sessions' tool files stopped: ${errorMessage(e)}`))
  }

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
