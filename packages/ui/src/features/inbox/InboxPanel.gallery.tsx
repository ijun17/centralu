import { entry } from '../../../../../apps/web/src/design/entry.js'
import { useStore } from '../../store/store.js'
import { INBOX_LAYOUTS, InboxHeader, InboxPane, InboxPanel } from './InboxPanel.js'
import { WaitingMailRow } from './MailRows.js'

/** The seeded session's mail (apps/web/src/design/conversation.ts) as the Inbox lists it, and the session's pane beside or over the list */
function SeededInbox({ layout }: { layout: (typeof INBOX_LAYOUTS)[number] }) {
  const sessionId = useStore((s) => Object.keys(s.sessions)[0])
  const mail = useStore((s) => s.mail?.feed.find((m) => m.sender.sessionId === sessionId))
  if (!mail) return null
  return (
    <InboxPanel
      layout={layout}
      className="h-[30rem]"
      data-testid={`gallery-inbox-${layout}`}
      header={<InboxHeader count={1} choices={mail.choices?.length ?? 0} done={false} />}
      list={
        <ul className="flex flex-col gap-0.5 p-1">
          <WaitingMailRow mail={mail} active leaving={false} onClick={() => {}} />
        </ul>
      }
      // The gallery has no screen to open, and its covered pane no list to go back to
      pane={<InboxPane shows={{ kind: 'mail', mail, thread: [mail] }} onOpenSession={() => {}} onBack={layout === 'covered' ? () => {} : undefined} />}
    />
  )
}

export default entry({
  name: 'InboxPanel',
  also: ['InboxHeader', 'InboxPane'],
  file: 'packages/ui/src/features/inbox/InboxPanel.tsx',
  rows: { prop: 'layout', values: INBOX_LAYOUTS },
  render: ({ row }) => row && <SeededInbox layout={row} />,
  props: [
    { name: 'header, list, pane', meaning: 'The Inbox’s title and keys, its list, and what the pane shows (`InboxPane`)' },
    { name: 'className', meaning: 'Places the panel: the Inbox hangs it under the top bar’s count, as wide as the room right of it allows' },
  ],
  rules: ['design-system.md §6', 'design-system.md §8', 'design-system.md §11'],
  do: [],
  dont: [],
})
