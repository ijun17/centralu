import { useStore, type ChatItem } from '../../../store/store.js'
import { MenuItem } from '../../../components/Menu.jsx'
import { BranchIcon } from '../../../components/icons.jsx'

export function WorktreeProposalRow({ item }: { item: Extract<ChatItem, { kind: 'tool' }> }) {
  const branch = item.title && !/propose_worktree_session$/.test(item.title) ? item.title : null
  return (
    <p className="flex items-start gap-2 text-sm text-ink-muted" data-testid="worktree-proposal">
      <span className="flex h-[1lh] shrink-0 items-center text-ink-faint" aria-hidden>
        <BranchIcon />
      </span>
      <span>
        {branch ? (
          <>
            Branch <span className="font-mono text-ink">{branch}</span> proposed.
          </>
        ) : (
          'A worktree session was proposed.'
        )}{' '}
        <span className="text-ink">New session</span>
        {" in this project's ⋯ menu opens the prefilled dialog."}
      </span>
    </p>
  )
}

export function AskedByRow({ callerId, projectId, onDone }: { callerId: string; projectId: string | null; onDone: () => void }) {
  const caller = useStore((s) => s.sessions[callerId])
  const projectName = useStore((s) => (caller?.projectId ? s.projects[caller.projectId]?.name : undefined))
  const focus = useStore((s) => s.focusSession)
  if (!caller) return <MenuItem label="The session that asked is gone" onClick={onDone} testId="asked-by-back" disabled />
  const sameProject = !!caller.projectId && caller.projectId === projectId
  const label = sameProject || !projectName ? `Go back to ${caller.name}` : `Go back to ${caller.name} in ${projectName}`
  return (
    <MenuItem
      label={label}
      title={label}
      testId="asked-by-back"
      onClick={() => {
        focus(callerId)
        onDone()
      }}
    />
  )
}
