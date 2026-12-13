import type { GitFileStatus } from './entities.js'

export function changedFileCount(files: readonly Pick<GitFileStatus, 'path'>[]): number {
  return new Set(files.map((f) => f.path)).size
}
