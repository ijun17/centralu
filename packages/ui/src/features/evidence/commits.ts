import type { GitCommit } from '@cc/protocol/client'

export const COMMIT_LIMIT = 100

export { formatAgo as commitAgo } from '@cc/core'

export function hasMultipleAuthors(commits: GitCommit[]): boolean {
  const first = commits[0]?.author
  return commits.some((c) => c.author !== first)
}
