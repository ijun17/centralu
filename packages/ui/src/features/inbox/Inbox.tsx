import { usePresence } from '../../components/presence.js'
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { useKeepInView } from '../../app/useKeepInView.js'
import { isTextEntry, pressesItself } from '../../app/keys.js'
import { useStore } from '../../store/store.js'
import { projectLabelOf } from '../../store/names.js'
import { useInbox } from '../../store/selectors.js'
import { inboxCovered, inboxKeyAction } from './inboxKeys.js'
import { useFocusReturn } from '../../components/focusReturn.js'
import { InboxSessionRow, doneable } from './InboxSessionRow.jsx'
import { useRowsSettled } from '../approval/RowApproval.jsx'
import { MailRow, WaitingMailRow } from './MailRows.jsx'
import { answersRow, arrangeInbox, CURSOR_START, hasSession, keyMailOf, openedLeft, paneShows, rowKeyOf, settleCursor, type InboxCursor, type WaitingRow } from './inboxList.js'
import { approvalButton, inboxTabTarget, INBOX_WIDE, InboxHeader, InboxPane, InboxPanel, useRoomRight } from './InboxPanel.jsx'
import { FoldedGroup } from './FoldedGroup.jsx'
import { InboxGroup } from './InboxGroup.jsx'
import { mailWaiting } from '../../store/mail.js'
import { useLeavingCards } from './useLeavingCards.js'
import { Button } from '../../components/Button.jsx'
import { EmptyState } from '../../components/EmptyState.jsx'

/**
 * The inbox (FR-15): what waits on the person now across projects, in two groups, what waits on their answer and what is
 * to check, and every mail by time folded under "All mail" (design §8, docs/plans/mailbox.md §12.3 B). A dropdown under
 * the top bar's count, so the eye does not jump; the keyboard is still a modal's, as clearing the list by key is its heart.
 */

/** The list's two groups (owner, 2026-12-07; the words of the Inbox proposal's designs B and C) */
const GROUPS = [
  { title: 'Needs your answer', answers: true, testId: 'inbox-to-answer' },
  { title: 'To check', answers: false, testId: 'inbox-to-check' },
] as const
export function Inbox() {
  const open = useStore((s) => s.inboxOpen)
  // Before any effect below that moves focus, so the composer, not this layer, is what gets it back (#115)
  const toggle = useStore((s) => s.toggleInbox)
  const openWaiting = useStore((s) => s.openWaiting)
  const openMail = useStore((s) => s.openMail)
  const markDone = useStore((s) => s.markDone)
  const projects = useStore((s) => s.projects)
  const items = useInbox(Date.now())
  // The person's mailbox (design §8): a mail that waits on their reply is a row of the same list, and the mail opened shows on the right
  const mailOpen = useStore((s) => s.mailOpen)
  const closeMail = useStore((s) => s.closeMail)
  const loadOlderMail = useStore((s) => s.loadOlderMail)
  const mail = useStore((s) => s.mail)
  const list = useMemo(() => arrangeInbox(items, mail), [items, mail])
  const shownRows = useLeavingCards(list)
  const feed = mail?.feed ?? []
  // Nothing to act on: every mail folded under All mail is no reason for the list to look as if something waited
  const nothingWaiting = list.length === 0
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
    if (left) closeMail()
  }, [left, closeMail])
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
      const moveTo = (to: number) => {
        // The pane follows the cursor, not a mail opened from All mail
        if (mailOpen) closeMail()
        setAt({ key: list[to] ? rowKeyOf(list[to]) : null, row: to })
      }
      if (action === 'down') moveTo(Math.min(cursor + 1, list.length - 1))
      else if (action === 'up') moveTo(Math.max(cursor - 1, 0))
      else if (action === 'open') {
        // Beside the list, a session's own screen, as before; narrow, its pane over the list
        if (item && (wide || !hasSession(item))) openSession(item.id)
        else if (row) show(row, cursor)
      } else if (action === 'done') {
        // Done (#669): marks a finished turn read without opening it; on an error (#1549) it clears the mark. Approvals have no Done.
        if (item && doneable(item)) void markDone(item.id)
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
      } else toggle(false)
      e.preventDefault()
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [open, list, cursor, openListed, toggle, markDone, mailOpen, closeMail, covered, wide, back, show, openSession, keyMail, right])

  if (!shown) return null

  const listBody =
    nothingWaiting && feed.length === 0 ? (
      <Nothing />
    ) : (
      // However much there is, the list keeps to the panel and scrolls inside it (#1772); the header stays put
      <div className="flex min-h-0 flex-col overflow-y-auto" data-testid="inbox-list">
        {nothingWaiting && <Nothing />}
        {GROUPS.map(({ title, answers, testId }) => {
          const rows = shownRows.filter(({ row }) => answersRow(row) === answers)
          return (
            <InboxGroup key={testId} title={title} testId={testId} count={list.filter((row) => answersRow(row) === answers).length} shown={rows.length > 0}>
              {rows.map(({ row, place }) =>
                row.kind === 'mail' ? (
                  <WaitingMailRow
                    key={`m:${row.mail.id}`}
                    mail={row.mail}
                    active={place === cursor}
                    leaving={place === null}
                    onClick={() => place !== null && show(row, place)}
                  />
                ) : (
                  <InboxSessionRow
                    key={row.item.id}
                    it={row.item}
                    project={projectLabelOf(projects, row.item.projectId)}
                    active={place === cursor}
                    settled={settled}
                    onOpen={() => place !== null && show(row, place)}
                  />
                ),
              )}
            </InboxGroup>
          )
        })}
        {feed.length > 0 && (
          <FoldedGroup label="All mail" count={feed.length} unread={feed.filter((m) => m.unread).length} open={everythingOpen} onToggle={() => setEverythingOpen((o) => !o)} testId="inbox-everything">
            {feed.map((m) => (
              <MailRow key={m.id} mail={m} />
            ))}
            {mail?.older && (
              <li className="text-center">
                <Button size="sm" variant="quiet" onClick={() => void loadOlderMail()} data-testid="mail-earlier">
                  Earlier messages
                </Button>
              </li>
            )}
          </FoldedGroup>
        )}
      </div>
    )
  return (
    <>
      {/*
        Pressing outside closes it. Covers the screen without dimming it — a dropdown does not take the screen away.
        On the press, not the click, and marked data-no-drag: this sits inside the top bar's window drag region, and on
        Windows a window drag swallows the mouseup, so a click never comes and the inbox would stay open (#365, DragRegion.tsx).
      */}
      {!leaving && (
        <div
          className="fixed inset-0 z-30"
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
        list={listBody}
        pane={<InboxPane shows={right} onOpenSession={openSession} onBack={wide ? undefined : back} />}
      />
    </>
  )
}

function Nothing() {
  return (
    <EmptyState
      form="pane"
      className="px-4 py-10"
      testId="inbox-empty"
      title="Nothing waiting"
      hint="Finished agents and mail that needs your reply show up here"
    />
  )
}
