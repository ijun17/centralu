import { useState } from 'react'
import type { GitBranch } from '@cc/protocol/client'
import { usePlatform } from '../../app/PlatformProvider.jsx'
import { useLoad } from '../../app/useLoad.js'
import { LoadFailed } from '../../components/LoadFailed.jsx'
import { useStore } from '../../store/store.js'
import { Button } from '../../components/Button.jsx'
import { Badge } from '../../components/Badge.jsx'

export function Branches({ projectId }: { projectId: string }) {
  const platform = usePlatform()
  const setToast = useStore((s) => s.setToast)
  const gitCheckout = useStore((s) => s.gitCheckout)
  const loaded = useLoad<GitBranch[]>(() => platform.git.branches(projectId), [platform, projectId])
  const branches = loaded.data ?? null
  const load = () => void loaded.reload()
  const [pending, setPending] = useState<{ branch: string; conflicts: string[] } | null>(null)

  const attempt = async (branch: string) => {
    const dry = await platform.git.checkout(projectId, branch, true)
    if (!dry.ok && dry.conflicts.length > 0) {
      setPending({ branch, conflicts: dry.conflicts })
      return
    }
    await doCheckout(branch)
  }

  const doCheckout = async (branch: string) => {
    const res = await gitCheckout(projectId, branch)
    setPending(null)
    if (res.ok) {
      setToast(`Switched to ${branch}`)
      load()
    } else setToast(res.message ?? 'Could not switch')
  }

  const local = (branches ?? []).filter((b) => !b.remote)
  const remote = (branches ?? []).filter((b) => b.remote)

  return (
    <div className="min-h-0 flex-1 overflow-y-auto" data-testid="git-branches">
      {pending && (
        <div className="border-b border-line bg-surface-raised p-3" data-testid="checkout-warning">
          <p className="text-sm text-ink">Switching to {pending.branch} may affect the changes below.</p>
          <ul className="readout mt-1.5 max-h-24 overflow-y-auto text-xs text-ink-muted">
            {pending.conflicts.slice(0, 10).map((p) => (
              <li key={p}>{p}</li>
            ))}
          </ul>
          <div className="mt-2 flex gap-1.5">
            <Button variant="primary" size="md" onClick={() => void doCheckout(pending.branch)} data-testid="checkout-proceed">
              Switch anyway
            </Button>
            <Button variant="ghost" size="md" onClick={() => setPending(null)}>
              Cancel
            </Button>
          </div>
        </div>
      )}
      {loaded.error !== null && (
        <LoadFailed what="the branches" error={loaded.error} onRetry={load} className="border-b border-line px-2.5 py-1.5" testId="git-branches-failed" />
      )}
      <BranchList title="Local" branches={local} onPick={attempt} />
      <BranchList title="Remote" branches={remote} onPick={attempt} />
    </div>
  )
}

function BranchList({
  title,
  branches,
  onPick,
}: {
  title: string
  branches: GitBranch[]
  onPick: (b: string) => Promise<void>
}) {
  if (branches.length === 0) return null
  return (
    <div className="border-b border-line" data-testid={`branches-${title.toLowerCase()}`}>
      <Badge as="h3" className="px-2.5 py-1.5">
        {title}
      </Badge>
      <ul>
        {branches.map((b) => (
          <li key={b.name}>
            <button
              className={`flex w-full items-center gap-2 px-2.5 py-1 text-left text-sm transition-colors ${
                b.current ? 'text-ink' : 'text-ink-muted hover:text-ink'
              }`}
              onClick={() => {
                if (!b.current) void onPick(b.name)
              }}
              data-testid={`branch-${b.name}`}
            >
              <span className="w-2.5 shrink-0 text-center text-2xs text-ink-faint">
                {b.current ? '●' : ''}
              </span>
              <span className="truncate">{b.name}</span>
              {b.upstream && (
                <span className="readout ml-auto shrink-0 text-2xs text-ink-faint">→ {b.upstream}</span>
              )}
            </button>
          </li>
        ))}
      </ul>
    </div>
  )
}
