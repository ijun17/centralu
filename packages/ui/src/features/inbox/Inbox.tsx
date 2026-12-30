import { useCallback, useEffect, useMemo, useRef, useState, type RefObject } from 'react'
import type { MailItem } from '@cc/protocol/client'
import { usePresence } from '../../components/presence.js'
import { useKeepInView } from '../../app/useKeepInView.js'
import { useStore } from '../../store/store.js'
import { useInbox } from '../../store/selectors.js'
import { useFocusReturn } from '../../components/focusReturn.js'
import { useKeptFocus } from '../../components/keptFocus.js'
import { useAnswerGuard } from '../approval/answerGuard.js'
import { RowsSettled, useRowsSettled } from '../approval/RowApproval.jsx'
import { emptyDraft } from '../session/useReply.js'
import { arrangeInbox, CURSOR_START, doneByKey, keyMailOf, lineKey, openedLeft, paneShows, rowOfMail, settleCursor, type InboxCursor, type InboxRow } from './inboxList.js'
import { besideOrAcross, INBOX_WIDE, InboxHeader, InboxPane, InboxPanel, useRoomRight } from './InboxPanel.jsx'
import { InboxRows } from './InboxRows.jsx'
import { useInboxKeys } from './useInboxKeys.js'

export function Inbox() {
  const open = useStore((s) => s.inboxOpen)
  const closeMail = useStore((s) => s.closeMail)
  const panelRef = useRef<HTMLDivElement>(null)
  const { shown, leaving } = usePresence(open)
  useFocusReturn(open, panelRef)
  useEffect(() => {
    if (!open) closeMail()
  }, [open, closeMail])
  return shown ? <ShownInbox panelRef={panelRef} leaving={leaving} /> : null
}

function ShownInbox({ panelRef, leaving }: { panelRef: RefObject<HTMLDivElement | null>; leaving: boolean }) {
  const open = !leaving
  const toggle = useStore((s) => s.toggleInbox)
  const openWaiting = useStore((s) => s.openWaiting)
  const openMail = useStore((s) => s.openMail)
  const items = useInbox(Date.now())
  const mailOpen = useStore((s) => s.mailOpen)
  const closeMail = useStore((s) => s.closeMail)
  const mail = useStore((s) => s.mail)
  const list = useMemo(() => arrangeInbox(items, mail, Date.now()), [items, mail])
  const [everythingOpen, setEverythingOpen] = useState(false)
  const [at, setAt] = useState<InboxCursor>(CURSOR_START)
  const placed = settleCursor(list.map((r) => r.mail.id), at, open)
  if (placed !== at) setAt(placed)
  const [coverId, setCoverId] = useState<string | null>(null)
  const covering = coverId === null ? undefined : list.find((r) => r.mail.id === coverId)
  if (coverId !== null && !covering) setCoverId(null)
  const [fromList, setFromList] = useState<string | null>(null)
  const room = useRoomRight(panelRef)
  const wide = room !== null && room.right >= INBOX_WIDE && (list.length > 0 || mailOpen !== null)
  const covered = !wide && (mailOpen !== null || covering !== undefined)
  const cursor = mailOpen ? rowOfMail(list, mailOpen.mail.id) : placed.row
  const onRow = list[cursor]
  const shownRow = mailOpen ? undefined : wide ? onRow : covering
  const right = useMemo(() => paneShows(mailOpen, shownRow), [mailOpen, shownRow])
  const unsent = useStore((s) => mailOpen !== null && s.settledHere?.id !== mailOpen.mail.id && !emptyDraft(mailOpen.mail.id, s))
  const left = wide && !unsent && openedLeft(mailOpen?.mail.id, fromList, list)
  const keyMail = keyMailOf(right)
  const choices = keyMail?.choices?.length ?? 0
  useKeepInView(panelRef, cursor)
  const { settled, waits: rowsWait } = useRowsSettled(list.map((r) => r.mail.id).join('|'))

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
  const lines = list.map(lineKey)
  const waits = useAnswerGuard(open ? 'open' : 'closed', lines[cursor] ?? null, lines)
  const cursorMail = open && wide && onRow && !onRow.about ? onRow.mail : null
  const nothingOpen = mailOpen === null
  useEffect(() => {
    if (cursorMail !== null && nothingOpen) openListed(cursorMail)
  }, [cursorMail, nothingOpen, openListed])
  const moveTo = useCallback(
    (to: number) => {
      if (to === cursor || !list[to]) return
      closeMail()
      setAt({ key: list[to].mail.id, row: to })
    },
    [closeMail, list, cursor],
  )
  const back = useCallback(() => {
    closeMail()
    setCoverId(null)
  }, [closeMail])
  const show = useCallback(
    (row: InboxRow, place: number) => {
      setAt({ key: row.mail.id, row: place })
      if (!row.about) return openListed(row.mail)
      closeMail()
      if (!wide) setCoverId(row.mail.id)
    },
    [openListed, closeMail, wide],
  )

  useEffect(() => {
    if (!open) {
      setCoverId(null)
      setEverythingOpen(false)
    }
  }, [open])

  useEffect(() => {
    if (!open) return
    ;(document.activeElement as HTMLElement | null)?.blur()
    panelRef.current?.focus()
  }, [open, panelRef])

  useKeptFocus(panelRef, () => panelRef.current?.focus())
  useInboxKeys({ open, panelRef, list, cursor, covered, waits, rowsWait, wide, right, keyMail, moveTo, back, show, openSession, openListed })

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
        style={room === null ? undefined : wide ? { maxWidth: room.right } : besideOrAcross(room)}
        data-testid="inbox"
        header={<InboxHeader count={list.length} choices={choices} done={doneByKey(onRow) !== undefined} />}
        list={<InboxRows list={list} cursor={cursor} show={show} openSession={openSession} everythingOpen={everythingOpen} onToggleEverything={() => setEverythingOpen((o) => !o)} />}
        pane={
          <RowsSettled.Provider value={settled}>
            <InboxPane shows={right} onOpenSession={openSession} onBack={wide ? undefined : back} />
          </RowsSettled.Provider>
        }
      />
    </>
  )
}

