import { useEffect, type RefObject } from 'react'
import type { MailItem } from '@cc/protocol/client'
import { isTextEntry, pressesItself } from '../../app/keys.js'
import { useStore } from '../../store/store.js'
import { doneable } from './InboxSessionRow.jsx'
import { inboxCovered, inboxKeyAction } from './inboxKeys.js'
import { hasSession, type PaneShows, type WaitingRow } from './inboxList.js'
import { approvalButton, inboxTabTarget } from './InboxPanel.jsx'

/** What the Inbox's keys read and do: its list and cursor, what the pane shows, and the Inbox's own moves */
type InboxKeys = {
  open: boolean
  panelRef: RefObject<HTMLDivElement | null>
  list: readonly WaitingRow[]
  cursor: number
  /** Narrow, a pane over the list */
  covered: boolean
  wide: boolean
  right: PaneShows | null
  /** The mail whose choices the number keys pick (`keyMailOf`) */
  keyMail: MailItem | null
  moveTo: (to: number) => void
  back: () => void
  show: (row: WaitingRow, place: number) => void
  openSession: (id: string) => void
  openListed: (id: string) => void
}

/** The Inbox's keys (inboxKeys.ts): while it is open, on the window, as clearing the list by key is its heart */
export function useInboxKeys(k: InboxKeys): void {
  const { open, panelRef, list, cursor, covered, wide, right, keyMail, moveTo, back, show, openSession, openListed } = k
  useEffect(() => {
    if (!open) return
    const onKey = (e: KeyboardEvent) => {
      // The list's keys only when nothing covers it and no field has the keyboard (#683, inboxKeys.ts)
      const action = inboxKeyAction(e, {
        typing: isTextEntry(e.target),
        covered: inboxCovered(useStore.getState()),
        onButton: pressesItself(e.target),
      })
      const panel = panelRef.current
      // A Tab a field took (the composer's completion) is the field's
      if (!action || !panel || e.defaultPrevented) return
      if (action === 'tab') {
        inboxTabTarget(panel, e.shiftKey)?.focus()
        return e.preventDefault()
      }
      // A pane covers the list: Esc goes back to it, and the keys answer what it shows; the list's keys wait for it
      if (covered && !['choose', 'allow', 'deny', 'close'].includes(action)) return
      if (covered && action === 'close') {
        back()
        return e.preventDefault()
      }
      const row = list[cursor]
      const item = row?.kind === 'session' ? row.item : undefined
      if (action === 'down') moveTo(Math.min(cursor + 1, list.length - 1))
      else if (action === 'up') moveTo(Math.max(cursor - 1, 0))
      else if (action === 'open') {
        // Beside the list, a session's own screen; narrow, its pane over the list
        if (item && (wide || !hasSession(item))) openSession(item.id)
        else if (row) show(row, cursor)
      } else if (action === 'done') {
        // Done (#669): marks a finished turn read without opening it; on an error (#1549) it clears the mark. Approvals have no Done.
        if (item && doneable(item)) void useStore.getState().markDone(item.id)
        // A mail opens instead: a question is answered, or set aside with its own Done button, never by a key (#2233)
        else if (row?.kind === 'mail') openListed(row.mail.id)
      } else if (action === 'choose') {
        // The mail shown: its choice's button, what a click would answer, never a list already pressed. Narrow, a mail row has no
        // choices on screen: the key covers the list with that mail and sends nothing
        const button = keyMail && panel.querySelector<HTMLButtonElement>(`[data-testid="mail-ask-choices-${CSS.escape(keyMail.id)}-${e.key}"]`)
        if (button && !button.disabled) button.click()
        else if (!right && row?.kind === 'mail' && row.mail.choices?.length) openListed(row.mail.id)
      } else if (action === 'allow' || action === 'deny') {
        // The cursor's approval (#543, FR-17): its row's button, or its card in the pane showing that session
        const button = item && approvalButton(panel, item.id, action, right?.kind === 'session' && right.id === item.id)
        if (button && !button.disabled) button.click()
      } else useStore.getState().toggleInbox(false)
      e.preventDefault()
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [open, panelRef, list, cursor, covered, wide, right, keyMail, moveTo, back, show, openSession, openListed])
}
