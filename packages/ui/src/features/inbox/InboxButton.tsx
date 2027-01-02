import { useShortcut } from '../../app/shortcut.js'
import { useCounts } from '../../store/selectors.js'
import { useStore } from '../../store/store.js'
import { Inbox } from './Inbox.jsx'
import { InboxPill } from './InboxPill.jsx'

export function InboxButton() {
  const counts = useCounts()
  const sc = useShortcut()
  return (
    <span className="relative flex min-w-min shrink-[9999]">
      <InboxPill counts={counts} onOpen={() => useStore.getState().toggleInbox()} title={`Waiting (${sc('mod', 'I')})`} />
      <Inbox />
    </span>
  )
}
