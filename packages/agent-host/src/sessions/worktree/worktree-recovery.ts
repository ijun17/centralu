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

export async function worktreeRecoveryBytes(sessionId: string): Promise<number> {
  return dataBytes(worktreeRecoveryDir(sessionId))
}

