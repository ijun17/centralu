import type { RpcResult } from '@cc/protocol/client'
import { formatChangedCount } from './format.js'

type WorktreeStatus = RpcResult<'agents.worktreeStatus'>

export function worktreeLosses(wt: WorktreeStatus | undefined): string[] {
  if (!wt) return []
  const { changedFiles, commits } = wt
  const out: string[] = []
  if (wt.unknown) out.push('Its changes could not be counted. Deleting it loses any uncommitted work.')
  else if (wt.dirty) out.push(`Deleting it loses ${formatChangedCount(changedFiles, wt.more)} uncommitted ${changedFiles === 1 && !wt.more ? 'change' : 'changes'}.`)
  if (commits) out.push(`Deleting it loses ${commits.count} ${commits.count === 1 ? 'commit' : 'commits'} ${commits.on === 'no_remote' ? 'that no remote has' : 'on no branch'}.`)
  return out
}

export const worktreeSeen = (wt: WorktreeStatus | undefined): string => (wt ? [wt.path, wt.stays ?? '', ...worktreeLosses(wt)].join('\n') : '')
