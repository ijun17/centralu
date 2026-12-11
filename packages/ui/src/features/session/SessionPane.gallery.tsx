import { entry } from '../../../../../apps/web/src/design/entry.js'
import { useStore } from '../../store/store.js'
import { SessionPane } from './SessionView.js'

/** The seeded session's pane (apps/web/src/design/conversation.ts), in a box shorter than the fold's height */
function Drawn({ foldWhenShort }: { foldWhenShort?: boolean }) {
  const sessionId = useStore((s) => Object.keys(s.sessions)[0])
  if (!sessionId) return null
  return (
    <div className="flex h-96 w-md overflow-clip rounded-lg border border-line" data-testid={`gallery-pane-${foldWhenShort ? 'folds' : 'default'}`}>
      <SessionPane sessionId={sessionId} foldWhenShort={foldWhenShort} />
    </div>
  )
}

export default entry({
  name: 'SessionPane',
  file: 'packages/ui/src/features/session/SessionView.tsx',
  rows: { prop: 'foldWhenShort', values: [false, true], default: false },
  render: ({ row }) => <Drawn foldWhenShort={row} />,
  props: [{ name: 'headerExtra, headerDrag', meaning: 'The grid’s dismiss in the header’s row, and the header moving the panel' }],
  rules: ['design-system.md §11', 'design-system.md §7'],
  do: [],
  dont: [],
  guard: 'dependency-cruiser inbox-draws-conversations-through-session-components',
})
