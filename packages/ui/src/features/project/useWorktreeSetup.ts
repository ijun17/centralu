import { useState } from 'react'
import type { GitBranch } from '@cc/protocol/client'
import { useStore } from '../../store/store.js'
import { usePlatform } from '../../app/PlatformProvider.jsx'
import { useLoad } from '../../app/useLoad.js'
import { envFilesOf, installCommandFor } from './worktreeSuggestions.js'

const splitList = (s: string): string[] =>
  s
    .split(',')
    .map((f) => f.trim())
    .filter(Boolean)

export function useWorktreeSetup(projectId: string) {
  const platform = usePlatform()
  const project = useStore((s) => s.projects[projectId])
  const saveWorktreeSetup = useStore((s) => s.saveWorktreeSetup)
  const isRepo = !!project?.git
  const [worktree, setWorktree] = useState(useStore.getState().newSessionWorktree)
  const gitLoading = worktree && !!project?.gitUnread
  const [branch, setBranch] = useState(useStore.getState().newSessionBranch)
  const savedSetup = project?.worktreeSetup ?? null
  const [setupOpen, setSetupOpen] = useState(!savedSetup)
  const [setupCommand, setSetupCommand] = useState(savedSetup?.command ?? '')
  const [copyFiles, setCopyFiles] = useState(savedSetup?.copyFiles.join(', ') ?? '')
  const trunk = project?.worktreeManager?.baseBranch || project?.git?.branch || ''
  const [base, setBase] = useState<string | null>(null)
  const baseValue = base ?? trunk
  const branches: GitBranch[] | null =
    useLoad(
      () => (isRepo && worktree ? platform.git.branches({ projectId }).then((list) => list.filter((b) => !b.remote)) : null),
      [isRepo, worktree, platform, projectId],
    ).data ?? null

  const ignored: { path: string; bytes: number | null }[] | null =
    useLoad(() => (isRepo && worktree ? platform.git.ignoredEntries({ projectId }) : null), [isRepo, worktree, platform, projectId]).data ?? null

  const lockfileNames: string[] | null =
    useLoad(
      () =>
        isRepo && worktree && !savedSetup ? platform.fs.listDir({ projectId, path: '' }).then((rows) => rows.filter((r) => !r.isDir).map((r) => r.name)) : null,
      [isRepo, worktree, savedSetup, platform, projectId],
    ).data ?? null
  const installCommand = lockfileNames ? installCommandFor(lockfileNames) : null
  const envFiles = envFilesOf((ignored ?? []).map((e) => e.path))

  const picks = splitList(copyFiles)
  const pickedBytes = (ignored ?? [])
    .filter((e) => picks.includes(e.path))
    .reduce((n, e) => n + (e.bytes ?? 0), 0)

  const saveSetup = async (): Promise<void> => {
    if (worktree && setupOpen) {
      const next = { command: setupCommand.trim(), copyFiles: splitList(copyFiles) }
      const changed =
        next.command !== (savedSetup?.command ?? '') ||
        next.copyFiles.join('\n') !== (savedSetup?.copyFiles ?? []).join('\n')
      if (changed)
        await saveWorktreeSetup(projectId, next.command || next.copyFiles.length ? next : null)
    }
  }

  return {
    isRepo, gitLoading, worktree, setWorktree, branch, setBranch, trunk, baseValue, setBase, branches, ignored, installCommand, envFiles,
    savedSetup, setupOpen, setSetupOpen, setupCommand, setSetupCommand, copyFiles, setCopyFiles, picks, pickedBytes, saveSetup,
  }
}
