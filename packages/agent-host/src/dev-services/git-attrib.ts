import type { GitCommit } from '@cc/protocol'

export function attachCommitSessions(
  commits: GitCommit[],
  records: { sha: string; sessionId: string }[],
  nameOf: (sessionId: string) => string | undefined,
): GitCommit[] {
  if (records.length === 0) return commits
  return commits.map((c) => {
    const rec = records.find((r) => c.sha.startsWith(r.sha) || r.sha.startsWith(c.sha))
    if (!rec) return c
    return { ...c, sessionName: nameOf(rec.sessionId) ?? '(deleted session)' }
  })
}
