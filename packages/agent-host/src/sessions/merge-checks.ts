import type { HostTenure } from './port.js'
import type { SessionCore } from './session-core.js'
import { gitBranchMerged, gitOwnerOf } from '../dev-services/git-worktree.js'
import type { GitIn } from '../dev-services/git.js'
import type { BranchPr } from '../projects/workspace/port.js'
import type { SessionsModules } from './other-modules.js'

export type MergeChecksHost = Pick<SessionCore, 'emit' | 'meta' | 'writeSession'>

export type MergeChecksOwn = {
  readonly tenure: Pick<HostTenure, 'disposing'>
}

type PrLookup = (repo: GitIn, branch: string, signal?: AbortSignal) => Promise<BranchPr | 'unavailable' | null>

export class MergeChecks {
  constructor(
    private readonly host: MergeChecksHost,
    private readonly own: () => MergeChecksOwn,
    private readonly modules: () => Pick<SessionsModules, 'projects'>,
  ) {}

  prLookup: PrLookup | null = null
  prPollMs = 120_000

  readonly mergeChecks = new Set<Promise<void>>()
  readonly mergeChecksStop = new AbortController()

  private readonly checking = new Map<string, { again: boolean }>()

  checkMergedInBackground(projectId: string): void {
    const running = this.checking.get(projectId)
    if (running) {
      running.again = true
      return
    }
    const mine = { again: false }
    this.checking.set(projectId, mine)
    const check: Promise<void> = this.refreshMergedWorktrees(projectId)
      .catch(() => {})
      .finally(() => {
        this.mergeChecks.delete(check)
        this.checking.delete(projectId)
        if (mine.again && !this.own().tenure.disposing) this.checkMergedInBackground(projectId)
      })
    this.mergeChecks.add(check)
  }
  readonly prCheckedAt = new Map<string, number>()
  private ghAvailable = true

  async refreshMergedWorktrees(projectId: string): Promise<void> {
    const trunk = this.modules().projects.registry.trunkOf(projectId) ?? 'HEAD'
    for (const m of [...this.host.meta.values()]) {
      if (this.own().tenure.disposing) return
      if (m.projectId !== projectId || !m.worktree?.base || m.worktreeMerged) continue
      const { git } = this.modules().projects.files.workspace(projectId, m.worktree.path)
      const owner = git && (await gitOwnerOf(git))
      if (!owner) continue
      const repo = git.at(owner)
      let merged = await gitBranchMerged(repo, m.worktree.branch, m.worktree.base, trunk).catch(() => false)
      if (!merged && this.ghAvailable && !this.own().tenure.disposing) {
        const now = Date.now()
        if (this.host.meta.get(m.id) === m && now - (this.prCheckedAt.get(m.id) ?? 0) >= this.prPollMs) {
          this.prCheckedAt.set(m.id, now)
          const pr = await (this.prLookup ?? this.modules().projects.branchPr)(repo, m.worktree.branch, this.mergeChecksStop.signal).catch(() => null)
          if (pr === 'unavailable') {
            this.ghAvailable = false
            console.error('[worktree] gh not found — PR detection off for this run (local merge detection unaffected)')
          } else if (pr) {
            const chip = { number: pr.number, state: pr.state, url: pr.url }
            if (this.host.meta.get(m.id) === m && JSON.stringify(chip) !== JSON.stringify(m.worktreePr)) {
              this.host.writeSession(m, { worktreePr: chip })
              this.host.emit({ type: 'worktree_pr', sessionId: m.id, pr: chip })
            }
          }
          if (pr && pr !== 'unavailable' && pr.state === 'merged') merged = true
        }
      }
      if (!merged || this.host.meta.get(m.id) !== m) continue
      this.prCheckedAt.delete(m.id)
      this.host.writeSession(m, { worktreeMerged: true })
      this.host.emit({ type: 'worktree_merged', sessionId: m.id })
      console.error(`[worktree] branch merged into trunk: ${m.worktree.branch} (${m.id.slice(0, 8)})`)
    }
  }
}
