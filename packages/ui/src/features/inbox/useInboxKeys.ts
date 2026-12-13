import { useEffect, type RefObject } from 'react'
import type { MailItem } from '@cc/protocol/client'
import { isTextEntry, pressesItself } from '../../app/keys.js'
import { useStore } from '../../store/store.js'
import { doneable } from './InboxSessionRow.jsx'
import { inboxCovered, inboxKeyAction } from './inboxKeys.js'
import { hasSession, type PaneShows, type WaitingRow } from './inboxList.js'
import { approvalButton, inboxTabTarget } from './InboxPanel.jsx'

type InboxKeys = {
  open: boolean
  panelRef: RefObject<HTMLDivElement | null>
  list: readonly WaitingRow[]
  cursor: number
  covered: boolean
  wide: boolean
  right: PaneShows | null
  keyMail: MailItem | null
  moveTo: (to: number) => void
  back: () => void
  show: (row: WaitingRow, place: number) => void
  openSession: (id: string) => void
  openListed: (id: string) => void
}

export function useInboxKeys(k: InboxKeys): void {
  const { open, panelRef, list, cursor, covered, wide, right, keyMail, moveTo, back, show, openSession, openListed } = k
  useEffect(() => {
    if (!open) return
    const onKey = (e: KeyboardEvent) => {
      const action = inboxKeyAction(e, {
        typing: isTextEntry(e.target),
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
      const row = list[cursor]
      const item = row?.kind === 'session' ? row.item : undefined
      if (action === 'down') moveTo(Math.min(cursor + 1, list.length - 1))
      else if (action === 'up') moveTo(Math.max(cursor - 1, 0))
      else if (action === 'open') {
        if (item && (wide || !hasSession(item))) openSession(item.id)
        else if (row) show(row, cursor)
      } else if (action === 'done') {
        if (item && doneable(item)) void useStore.getState().markDone(item.id)
        else if (row?.kind === 'mail') openListed(row.mail.id)
      } else if (action === 'choose') {
        const button = keyMail && panel.querySelector<HTMLButtonElement>(`[data-testid="mail-ask-choices-${CSS.escape(keyMail.id)}-${e.key}"]`)
        if (button && !button.disabled) button.click()
        else if (!right && row?.kind === 'mail' && row.mail.choices?.length) openListed(row.mail.id)
      } else if (action === 'allow' || action === 'deny') {
        const button = item && approvalButton(panel, item.id, action, right?.kind === 'session' && right.id === item.id)
        if (button && !button.disabled) button.click()
      } else useStore.getState().toggleInbox(false)
      e.preventDefault()
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [open, panelRef, list, cursor, covered, wide, right, keyMail, moveTo, back, show, openSession, openListed])
}
