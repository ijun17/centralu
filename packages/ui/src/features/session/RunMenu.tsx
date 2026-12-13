import { useEffect } from 'react'
import { PlayIcon } from '../../components/icons.jsx'
import { IconButton } from '../../components/IconButton.jsx'
import { useStore } from '../../store/store.js'

export function RunMenu({
  projectId,
  open,
  onOpenChange,
}: {
  projectId: string
  open: boolean
  onOpenChange: (open: boolean) => void
}) {
  const running = useStore((s) => Object.values(s.commandRuns[projectId] ?? {}).some((r) => r.running))

  useEffect(() => {
    void useStore.getState().loadCommandRuns(projectId)
  }, [projectId])

  return (
    <IconButton
      label={running ? 'Saved commands (one is running)' : 'Saved commands'}
      onClick={() => onOpenChange(!open)}
      testId="run-open"
      align="right"
      lit={running || open}
    >
      <PlayIcon />
    </IconButton>
  )
}
