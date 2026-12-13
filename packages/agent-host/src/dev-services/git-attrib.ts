import type { GitCommit } from '@cc/protocol'

export function parseCommitSha(output: string): string | null {
  const m = /\[[^[\]\n]*[ (]([0-9a-f]{7,40})\]/.exec(output)
  return m?.[1] ?? null
}

export function looksLikeGitCommit(command: string): boolean {
  return /\bgit\b[^\n]*?\bcommit\b/.test(command)
}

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
