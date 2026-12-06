import { entry } from '../../../../../apps/web/src/design/entry.js'
import { useStore } from '../../store/store.js'
import { replyMode } from '../inbox/replyMode.js'
import { COMPOSER_KINDS, PANE_HEADERS, SessionPane, type ComposerMode } from './SessionView.js'

/** The seeded session's pane (apps/web/src/design/conversation.ts), its reply box answering the mail the session sent */
function Drawn({ header, composer }: { header?: (typeof PANE_HEADERS)[number]; composer?: ComposerMode['kind'] }) {
  const sessionId = useStore((s) => Object.keys(s.sessions)[0])
  // From all mail, so the box stays once its reply is sent and the mail waits no more
  const mail = useStore((s) => s.mail?.feed.find((m) => m.sender.sessionId === sessionId))
  const answer = useStore((s) => s.answerMail)
  if (!sessionId) return null
  const mode = composer === 'reply' && mail ? replyMode(mail, answer) : composer === 'session' ? { kind: 'session' as const } : undefined
  return (
    <div className="flex h-96 w-md overflow-clip rounded-lg border border-line" data-testid={`gallery-pane-${header ?? 'default'}-${composer ?? 'default'}`}>
      {header === 'compact' ? (
        // The gallery has no screen to open
        <SessionPane sessionId={sessionId} header="compact" onOpenSession={() => {}} composer={mode} />
      ) : (
        <SessionPane sessionId={sessionId} header={header} composer={mode} />
      )}
    </div>
  )
}

export default entry({
  name: 'SessionPane',
  file: 'packages/ui/src/features/session/SessionView.tsx',
  rows: { prop: 'header', values: PANE_HEADERS, default: 'full' },
  columns: { prop: 'composer', values: COMPOSER_KINDS, default: 'session' },
  render: ({ row, column }) => <Drawn header={row} composer={column} />,
  props: [
    { name: 'onOpenSession', meaning: 'With `header="compact"`: Open session, to the session’s own screen' },
    { name: 'headerExtra, headerDrag', meaning: 'With the full header: the grid’s dismiss in the header’s row, and the header moving the panel' },
    { name: 'foldWhenShort', meaning: 'The grid and the project screen: the composer folds in a short pane (design-system.md §7)' },
  ],
  rules: ['design-system.md §11', 'design-system.md §7'],
  do: [],
  dont: [],
  guard: 'dependency-cruiser inbox-shows-a-conversation-through-session-pane',
})
