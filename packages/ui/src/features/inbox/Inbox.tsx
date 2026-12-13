import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { usePresence } from '../../components/presence.js'
import { useKeepInView } from '../../app/useKeepInView.js'
import { useStore } from '../../store/store.js'
import { useInbox } from '../../store/selectors.js'
import { mailWaiting } from '../../store/mail.js'
import { useFocusReturn } from '../../components/focusReturn.js'
import { useRowsSettled } from '../approval/RowApproval.jsx'
import { arrangeInbox, CURSOR_START, hasSession, keyMailOf, openedLeft, paneShows, rowKeyOf, settleCursor, type InboxCursor, type WaitingRow } from './inboxList.js'
import { INBOX_WIDE, InboxHeader, InboxPane, InboxPanel, useRoomRight } from './InboxPanel.jsx'
import { InboxRows } from './InboxRows.jsx'
import { useInboxKeys } from './useInboxKeys.js'

/**
 * The inbox (FR-15): what waits on the person now across projects, in two groups, what waits on their answer and what is
 * to check, and every mail by time folded under "All mail" (design §8, docs/plans/mailbox.md §12.3 B). A dropdown under
 * the top bar's count, so the eye does not jump; the keyboard is still a modal's, as clearing the list by key is its heart.
 */

export function Inbox() {
  const open = useStore((s) => s.inboxOpen)
  // Before any effect below that moves focus, so the composer, not this layer, is what gets it back (#115)
  const toggle = useStore((s) => s.toggleInbox)
  const openWaiting = useStore((s) => s.openWaiting)
  const openMail = useStore((s) => s.openMail)
  const items = useInbox(Date.now())
  // The person's mailbox (design §8): a mail that waits on their reply is a row of the same list, and the mail opened shows on the right
  const mailOpen = useStore((s) => s.mailOpen)
  const closeMail = useStore((s) => s.closeMail)
  const mail = useStore((s) => s.mail)
  const list = useMemo(() => arrangeInbox(items, mail), [items, mail])
  const [everythingOpen, setEverythingOpen] = useState(false)
  /*
    The cursor is on a row, not on a row number: a wait that arrives goes in at the top, and the row the cursor is on
    must not slide away from under the key they press. It takes the top row when the list opens and follows that row
    from then on; ↑ and ↓ walk the one list, mail rows included. `settleCursor` keeps it so on every render (state set
    while rendering, which React redraws at once, not after a commit): a row that has left (Done) hands it to the row now
    at its place.
  */
  const [at, setAt] = useState<InboxCursor>(CURSOR_START)
  const placed = settleCursor(list.map(rowKeyOf), at, open)
  if (placed !== at) setAt(placed)
  const cursor = placed.row
  const onRow = list[cursor]
  // Narrow, the session whose pane covers the list (a mail's is `mailOpen`)
  const [coverSession, setCoverSession] = useState<string | null>(null)
  // The mail last opened from its row, so the pane can tell when that row has gone
  const [fromList, setFromList] = useState<string | null>(null)
  const panelRef = useRef<HTMLDivElement>(null)
  // Goes back up the way it came down (usePresence keeps it for its exit)
  const { shown, leaving } = usePresence(open)
  const room = useRoomRight(panelRef, shown)
  /*
    Design C (B17): where the room right of the capsule takes WIDE, the list and a pane beside it that follows the cursor, or shows
    the mail opened; else the list alone, and opening a row covers it with that pane. With nothing to show, the list alone.
  */
  const wide = room !== null && room >= INBOX_WIDE && (list.length > 0 || mailOpen !== null)
  const covered = !wide && (mailOpen !== null || coverSession !== null)
  const right = paneShows(mailOpen, wide, onRow, coverSession)
  const left = wide && openedLeft(mailOpen?.mail.id, fromList, list)
  const keyMail = keyMailOf(right)
  const choices = keyMail?.choices?.length ?? 0
  useKeepInView(panelRef, cursor)
  // Leaves with its exit (usePresence above), so focus inside it is given back as it closes (#115)
  useFocusReturn(open, panelRef)
  // No row answers an approval while the list is still moving (#543): the order is part of what moves it
  const settled = useRowsSettled(items.map((it) => it.id).join('|'))

  const openSession = useCallback(
    (id: string) => {
      openWaiting(id, { preferGrid: true })
      toggle(false)
    },
    [openWaiting, toggle],
  )
  const openListed = useCallback(
    (id: string) => {
      setFromList(id)
      void openMail(id)
    },
    [openMail],
  )
  useEffect(() => {
    if (!left) return
    closeMail()
    // Spent: the same mail opened again from All mail is not a row that left
    setFromList(null)
  }, [left, closeMail])
  // Wide, the cursor's mail is read and shown with its replies (owner, 2026-12-11, #2728); one opened from All mail stays until the cursor moves
  // A read that failed is tried again when the list is read again (a reconnect, a change): the row's mail is then a new object
  const cursorMail = wide && onRow?.kind === 'mail' ? onRow.mail : null
  const nothingOpen = mailOpen === null
  useEffect(() => {
    if (cursorMail !== null && nothingOpen) openListed(cursorMail.id)
  }, [cursorMail, nothingOpen, openListed])
  const moveTo = useCallback(
    (to: number) => {
      // Already there (↑ on the first row): the mail shown stays, not closed and read again
      if (to === cursor) return
      // The pane follows the cursor, not a mail opened from All mail
      closeMail()
      setAt({ key: list[to] ? rowKeyOf(list[to]) : null, row: to })
    },
    [closeMail, list, cursor],
  )
  const back = useCallback(() => {
    closeMail()
    setCoverSession(null)
  }, [closeMail])
  /*
    A row pressed, or opened by key where narrow: the pane shows it, beside the list or over it. A mail is opened, which reads it
    for the person. A row with no session (a proposal, an app's arrival) does what it did: it goes to its screen.
  */
  const show = useCallback(
    (row: WaitingRow, place: number) => {
      if (row.kind === 'session' && !hasSession(row.item)) return openSession(row.item.id)
      setAt({ key: rowKeyOf(row), row: place })
      if (row.kind === 'mail') return openListed(row.mail.id)
      closeMail()
      if (!wide) setCoverSession(row.item.id)
    },
    [openSession, openListed, closeMail, wide],
  )

  // The list is what it opens on: a mail or a pane left open when it closed is not waiting there the next time
  useEffect(() => {
    if (!open) {
      closeMail()
      setCoverSession(null)
      setEverythingOpen(false)
    }
  }, [open, closeMail])

  useEffect(() => {
    if (!open) return
    // Takes the keyboard: right after a send, focus is on the composer, where d, j and k would type into the message
    ;(document.activeElement as HTMLElement | null)?.blur()
    panelRef.current?.focus()
  }, [open])

  useInboxKeys({ open, panelRef, list, cursor, covered, wide, right, keyMail, moveTo, back, show, openSession, openListed })

  if (!shown) return null
  return (
    <>
      {/*
        Pressing outside closes it. Covers the screen without dimming it — a dropdown does not take the screen away.
        On the press, not the click, and marked data-no-drag: this sits inside the top bar's window drag region, and on
        Windows a window drag swallows the mouseup, so a click never comes and the inbox would stay open (#365, DragRegion.tsx).
      */}
      {!leaving && (
        <div
          className="fixed inset-0 z-30 select-none"
          onMouseDown={() => toggle(false)}
          data-no-drag
          data-testid="inbox-backdrop"
        />
      )}
      <InboxPanel
        ref={panelRef}
        layout={wide ? 'wide' : covered ? 'covered' : 'narrow'}
        data-no-drag
        tabIndex={-1}
        role="dialog"
        aria-label="Inbox"
        // Leaving, it takes no keys and no focus (focusReturn.ts)
        inert={leaving}
        // At most 600px tall, never past the window (docs/design-system.md §6): a dropdown, not a screen
        className={`${leaving ? 'cc-drop-out pointer-events-none' : 'cc-drop'} absolute left-0 top-full z-40 mt-1 max-h-[min(37.5rem,calc(100vh/var(--text-zoom)-3.5rem))] focus:outline-none`}
        style={room === null ? undefined : { maxWidth: room }}
        data-testid="inbox"
        header={<InboxHeader count={items.length + mailWaiting(mail)} choices={choices} done={onRow?.kind !== 'mail'} />}
        list={<InboxRows list={list} cursor={cursor} settled={settled} show={show} everythingOpen={everythingOpen} onToggleEverything={() => setEverythingOpen((o) => !o)} />}
        pane={<InboxPane shows={right} onOpenSession={openSession} onBack={wide ? undefined : back} />}
      />
    </>
  )
}

