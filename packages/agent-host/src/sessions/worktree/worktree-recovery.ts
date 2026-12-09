import { randomUUID } from 'node:crypto'
import { errorMessage, isSessionId } from '@cc/protocol'
import { worktreeRecoveryFolder } from '../../data-dir.js'
import { dataBytes, removeData } from '../../dev-services/data-folder.js'
import { realOs } from '../../os/real.js'
import type { StagedRemoval } from '../ports.js'

export function worktreeRecoveryDir(sessionId: string): string {
  if (!isSessionId(sessionId)) throw new Error('Invalid session id for worktree recovery')
  return realOs().paths.path.join(worktreeRecoveryFolder(), sessionId)
}

/**
 * Removal in two steps, so a purge never leaves a trash entry without the files it needs (#647). `stage` moves the
 * session's recovery folder aside before the rows go: it fails where a removal would (a file held open on
 * Windows), and the entry stays retryable. Once the rows are gone, `commit` deletes the moved folder; when the
 * database step fails, `abort` puts it back under its own name, where the archive's size and the next purge find it again.
 */
export async function stageWorktreeRecoveryRemoval(sessionId: string): Promise<StagedRemoval> {
  const dir = worktreeRecoveryDir(sessionId)
  if (!realOs().files.existsSync(dir)) return { commit: async () => {}, abort: async () => {} }
  const staged = `${dir}${PURGING}${randomUUID()}`
  await realOs().files.promises.rename(dir, staged)
  return {
    commit: () => removeData(staged),
    abort: () => realOs().files.promises.rename(staged, dir),
  }
}

const PURGING = '.purging-'

/**
 * Finishes what a purge interrupted by a crash left (#647): a folder moved aside goes back under its session's name
 * while that session is still in the session archive (merged into a folder of that name, should one be there), and is deleted once the
 * entry is gone.
 * Run at startup, when no purge is under way.
 */
export async function repairWorktreeRecoveryRemovals(trashed: (sessionId: string) => boolean): Promise<void> {
  const { path } = realOs().paths
  const root = worktreeRecoveryFolder()
  if (!realOs().files.existsSync(root)) return
  for (const name of await realOs().files.promises.readdir(root)) {
    const at = name.indexOf(PURGING)
    if (at === -1) continue
    const sessionId = name.slice(0, at)
    if (!isSessionId(sessionId)) continue
    const staged = path.join(root, name)
    // One folder that cannot be touched (a file held open on Windows) is left for the next start; the rest go on
    try {
      if (!trashed(sessionId)) {
        await removeData(staged)
        continue
      }
      const dir = path.join(root, sessionId)
      if (!realOs().files.existsSync(dir)) {
        await realOs().files.promises.rename(staged, dir)
        continue
      }
      for (const snapshot of await realOs().files.promises.readdir(staged)) {
        if (!realOs().files.existsSync(path.join(dir, snapshot))) await realOs().files.promises.rename(path.join(staged, snapshot), path.join(dir, snapshot))
      }
      await removeData(staged)
    } catch (e) {
      console.error(`[archive] recovery folder ${name} left by an interrupted purge was not repaired, retried at the next start: ${errorMessage(e)}`)
    }
  }
}

/** How much one session's recovery snapshots take — the session archive shows what it holds (#204). 0 when it has none */
export async function worktreeRecoveryBytes(sessionId: string): Promise<number> {
  return dataBytes(worktreeRecoveryDir(sessionId))
}

