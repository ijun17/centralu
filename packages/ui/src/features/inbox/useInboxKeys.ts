import { useEffect, type RefObject } from 'react'
import type { MailItem } from '@cc/protocol/client'
import { isTyping, pressesItself } from '../../app/keys.js'
import { useStore } from '../../store/store.js'
import { inboxCovered, inboxKeyAction } from './inboxKeys.js'
import { doneByKey, type InboxRow, type PaneShows } from './inboxList.js'
import { approvalButton, inboxTabTarget } from './InboxPanel.jsx'

type InboxKeys = {
  open: boolean
  panelRef: RefObject<HTMLDivElement | null>
  list: readonly InboxRow[]
  cursor: number
  covered: boolean
  waits: (pressedAt: number) => boolean
  rowsWait: (pressedAt: number) => boolean
  wide: boolean
  right: PaneShows | null
  keyMail: MailItem | null
  moveTo: (to: number) => void
  back: () => void
  show: (row: InboxRow, place: number) => void
  openSession: (id: string) => void
  openListed: (mail: MailItem) => void
}

export function useInboxKeys(k: InboxKeys): void {
  const { open, panelRef, list, cursor, covered, waits, rowsWait, wide, right, keyMail, moveTo, back, show, openSession, openListed } = k
  useEffect(() => {
    if (!open) return
    const onKey = (e: KeyboardEvent) => {
      const action = inboxKeyAction(e, {
        typing: isTyping(e),
        covered: inboxCovered(useStore.getState()),
        onButton: pressesItself(e.target),
      })
      const panel = panelRef.current
      if (!action || !panel || e.defaultPrevented) return
      if (action === 'tab') {
        inboxTabTarget(panel, e.shiftKey)?.focus()
        return e.preventDefault()
      }
      if (covered && !['choose', 'allow', 'deny', 'close'].includes(action)) return
      if (covered && action === 'close') {
        back()
        return e.preventDefault()
      }
      if (waits(e.timeStamp) && ['choose', 'allow', 'deny', 'done', 'open'].includes(action)) return e.preventDefault()
      const row = list[cursor]
      const about = row?.about
      if (action === 'down') moveTo(Math.min(cursor + 1, list.length - 1))
      else if (action === 'up') moveTo(Math.max(cursor - 1, 0))
      else if (action === 'open') {
        if (about && wide) openSession(about.id)
        else if (row) show(row, cursor)
      } else if (action === 'done') {
        const done = doneByKey(row)
        if (done) void useStore.getState().markDone(done.id)
        else if (row && !about) openListed(row.mail)
      } else if (action === 'choose') {
        const button = keyMail && panel.querySelector<HTMLButtonElement>(`[data-testid="mail-ask-choices-${CSS.escape(keyMail.id)}-${e.key}"]`)
        if (button && !button.disabled) button.click()
        else if (!right && row?.mail.choices?.length) openListed(row.mail)
      } else if (action === 'allow' || action === 'deny') {
        const button = about && approvalButton(panel, about.id, action, right?.about?.id === about.id)
        if (button && !button.disabled && !rowsWait(e.timeStamp)) button.click()
      } else useStore.getState().toggleInbox(false)
      e.preventDefault()
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [open, panelRef, list, cursor, covered, waits, rowsWait, wide, right, keyMail, moveTo, back, show, openSession, openListed])
}
