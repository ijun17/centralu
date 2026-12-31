import type { HostCalls } from '../ports/index.js'
import type { GitBranch, GitCommit, GitFileStatus } from '@cc/protocol/client'

const READING = 'reading its git state'

export class GitMock {
  constructor(private readonly requireTrusted: (projectId: string, boundary: string) => void) {}

  readonly gitDiffCalls: { path: string; staged: boolean }[] = []
  gitState: {
    files: GitFileStatus[]
    diffs: Record<string, string>
    commits: GitCommit[]
    branches: GitBranch[]
    dirty: string[]
    truncated: string[]
    ignored: { path: string; bytes: number | null }[]
    lastCommitMessage?: string
    pushed: boolean
    holdWrites?: boolean
  } = { files: [], diffs: {}, commits: [], branches: [], dirty: [], truncated: [], ignored: [], pushed: false }

  private held = new Set<() => void>()
  private hold(): Promise<{ ok: boolean; message?: string; cancelled?: true } | null> {
    if (!this.gitState.holdWrites) return Promise.resolve(null)
    return new Promise((resolve) => {
      const end = () => resolve({ ok: false, message: 'Cancelled', cancelled: true })
      this.held.add(end)
    })
  }

  readonly git: HostCalls['git'] = {
    status: async ({ projectId }) => {
      this.requireTrusted(projectId, READING)
      return [...this.gitState.files]
    },
    diff: async ({ projectId, path, staged }) => {
      this.requireTrusted(projectId, READING)
      this.gitDiffCalls.push({ path, staged: staged ?? false })
      return {
        diff: this.gitState.diffs[path] ?? '',
        truncated: this.gitState.truncated.includes(path),
        binary: false,
      }
    },
    log: async ({ projectId, limit = 50 }) => {
      this.requireTrusted(projectId, READING)
      return this.gitState.commits.slice(0, limit)
    },
    commitDetail: async ({ projectId, sha }) => {
      this.requireTrusted(projectId, READING)
      return { files: [`file-${sha}.ts`], diff: this.gitState.diffs[sha] ?? '', truncated: this.gitState.truncated.includes(sha) }
    },
    branches: async ({ projectId }) => {
      this.requireTrusted(projectId, READING)
      return [...this.gitState.branches]
    },
    ignoredEntries: async ({ projectId }) => {
      this.requireTrusted(projectId, READING)
      return [...this.gitState.ignored]
    },
    checkout: async ({ projectId, branch, dryRun }) => {
      this.requireTrusted(projectId, 'switching its branch')
      if (dryRun) return { ok: this.gitState.dirty.length === 0, conflicts: [...this.gitState.dirty] }
      this.gitState.branches = this.gitState.branches.map((b) => ({ ...b, current: b.name === branch }))
      return { ok: true, conflicts: [] }
    },
    stage: async ({ projectId, paths, unstage }) => {
      this.requireTrusted(projectId, 'staging')
      this.gitState.files = this.gitState.files.map((f) =>
        paths.includes(f.path) ? { ...f, staged: !unstage } : f,
      )
    },
    commit: async ({ projectId, message }) => {
      this.requireTrusted(projectId, 'committing')
      if (!this.gitState.files.some((f) => f.staged)) {
        return {
          ok: false,
          message: this.gitState.files.length
            ? 'no changes added to commit (use "git add" and/or "git commit -a")'
            : 'nothing to commit, working tree clean',
        }
      }
      const cancelled = await this.hold()
      if (cancelled) return cancelled
      this.gitState.lastCommitMessage = message
      this.gitState.files = this.gitState.files.filter((f) => !f.staged)
      return { ok: true }
    },
    push: async ({ projectId }) => {
      this.requireTrusted(projectId, 'pushing')
      const cancelled = await this.hold()
      if (cancelled) return cancelled
      this.gitState.pushed = true
      return { ok: true }
    },
    cancel: async () => {
      const ends = [...this.held]
      this.held.clear()
      for (const end of ends) end()
      return { cancelled: ends.length > 0 }
    },
  }
}
