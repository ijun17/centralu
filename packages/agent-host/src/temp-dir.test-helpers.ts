import { execFileSync, type ExecFileSyncOptions } from 'node:child_process'
import { mkdirSync, mkdtempSync, realpathSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { removeTree } from '../../../tooling/remove-tree.js'

export { removeTree }

export function tempRoot(prefix: string): string {
  return realpathSync.native(mkdtempSync(join(tmpdir(), prefix)))
}

export function namedFolder(root: string, name: string): string {
  const dir = join(root, name)
  mkdirSync(dir)
  return dir
}

export const FIXTURE_GIT_CONFIG = ['-c', 'user.name=Test', '-c', 'user.email=test@example.com', '-c', 'maintenance.auto=false'] as const

export function fixtureGit(cwd: string, args: readonly string[], opts: Omit<ExecFileSyncOptions, 'cwd' | 'encoding'> = {}): string {
  return execFileSync('git', [...FIXTURE_GIT_CONFIG, ...args], { stdio: 'pipe', ...opts, cwd, encoding: 'utf8' })
}
