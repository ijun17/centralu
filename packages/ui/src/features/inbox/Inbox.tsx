import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import type { MailItem } from '@cc/protocol/client'
import { usePresence } from '../../components/presence.js'
import { useKeepInView } from '../../app/useKeepInView.js'
import { useStore } from '../../store/store.js'
import { useInbox } from '../../store/selectors.js'
import { mailWaiting } from '../../store/mail.js'
import { useFocusReturn } from '../../components/focusReturn.js'
import { useRowsSettled } from '../approval/RowApproval.jsx'
import { arrangeInbox, CURSOR_START, doneByKey, hasSession, keyMailOf, openedLeft, paneShows, rowKeyOf, rowOfMail, settleCursor, type InboxCursor, type WaitingRow } from './inboxList.js'
import { INBOX_WIDE, InboxHeader, InboxPane, InboxPanel, useRoomRight } from './InboxPanel.jsx'
import { InboxRows } from './InboxRows.jsx'
import { useInboxKeys } from './useInboxKeys.js'

export function Inbox() {
  const open = useStore((s) => s.inboxOpen)
  const toggle = useStore((s) => s.toggleInbox)
  const openWaiting = useStore((s) => s.openWaiting)
  const openMail = useStore((s) => s.openMail)
  const items = useInbox(Date.now())
  const mailOpen = useStore((s) => s.mailOpen)
  const closeMail = useStore((s) => s.closeMail)
  const mail = useStore((s) => s.mail)
  const list = useMemo(() => arrangeInbox(items, mail), [items, mail])
  const [everythingOpen, setEverythingOpen] = useState(false)
  const [at, setAt] = useState<InboxCursor>(CURSOR_START)
  const placed = settleCursor(list.map(rowKeyOf), at, open)
  if (placed !== at) setAt(placed)
  const [coverSession, setCoverSession] = useState<string | null>(null)
  const [fromList, setFromList] = useState<string | null>(null)
  const panelRef = useRef<HTMLDivElement>(null)
  const { shown, leaving } = usePresence(open)
  const room = useRoomRight(panelRef, shown)
  const wide = room !== null && room >= INBOX_WIDE && (list.length > 0 || mailOpen !== null)
  const covered = !wide && (mailOpen !== null || coverSession !== null)
  const cursor = mailOpen ? rowOfMail(list, mailOpen.mail.id) : placed.row
  const onRow = list[cursor]
  const right = paneShows(mailOpen, wide, onRow, coverSession)
  const left = wide && openedLeft(mailOpen?.mail.id, fromList, list)
  const keyMail = keyMailOf(right)
  const choices = keyMail?.choices?.length ?? 0
  useKeepInView(panelRef, cursor)
  useFocusReturn(open, panelRef)
  const settled = useRowsSettled(items.map((it) => it.id).join('|'))

  const openSession = useCallback(
    (id: string) => {
      openWaiting(id, { preferGrid: true })
      toggle(false)
    },
    [openWaiting, toggle],
  )
  const openListed = useCallback(
    (mail: MailItem) => {
      setFromList(mail.id)
      void openMail(mail)
    },
    [openMail],
  )
  useEffect(() => {
    if (!left) return
    closeMail()
    setFromList(null)
  }, [left, closeMail])
  const cursorMail = wide && onRow?.kind === 'mail' ? onRow.mail : null
  const nothingOpen = mailOpen === null
  useEffect(() => {
    if (cursorMail !== null && nothingOpen) openListed(cursorMail)
  }, [cursorMail, nothingOpen, openListed])
  const moveTo = useCallback(
    (to: number) => {
      if (to === cursor || !list[to]) return
      closeMail()
      setAt({ key: list[to] ? rowKeyOf(list[to]) : null, row: to })
    },
    [closeMail, list, cursor],
  )
  const back = useCallback(() => {
    closeMail()
    setCoverSession(null)
  }, [closeMail])
  const show = useCallback(
    (row: WaitingRow, place: number) => {
      if (row.kind === 'session' && !hasSession(row.item)) return openSession(row.item.id)
      setAt({ key: rowKeyOf(row), row: place })
      if (row.kind === 'mail') return openListed(row.mail)
      closeMail()
      if (!wide) setCoverSession(row.item.id)
    },
    [openSession, openListed, closeMail, wide],
  )

  useEffect(() => {
    if (!open) {
      closeMail()
      setCoverSession(null)
      setEverythingOpen(false)
    }
  }, [open, closeMail])

  useEffect(() => {
    if (!open) return
    ;(document.activeElement as HTMLElement | null)?.blur()
    panelRef.current?.focus()
  }, [open])

  useInboxKeys({ open, panelRef, list, cursor, covered, wide, right, keyMail, moveTo, back, show, openSession, openListed })

  if (!shown) return null
  return (
    <>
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
        inert={leaving}
        className={`${leaving ? 'cc-drop-out pointer-events-none' : 'cc-drop'} absolute left-0 top-full z-40 mt-1 ${wide || covered ? 'h-[min(47.5rem,80vh/var(--text-zoom),100vh/var(--text-zoom)-3.5rem)]' : 'max-h-[min(37.5rem,calc(100vh/var(--text-zoom)-3.5rem))]'} focus:outline-none`}
        style={room === null ? undefined : { maxWidth: room }}
        data-testid="inbox"
        header={<InboxHeader count={items.length + mailWaiting(mail)} choices={choices} done={doneByKey(onRow) !== undefined} />}
        list={<InboxRows list={list} cursor={cursor} settled={settled} show={show} everythingOpen={everythingOpen} onToggleEverything={() => setEverythingOpen((o) => !o)} />}
        pane={<InboxPane shows={right} onOpenSession={openSession} onBack={wide ? undefined : back} />}
      />
    </>
  )
}

