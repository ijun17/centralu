import { usePresence } from '../../components/presence.js'
import { useEffect, useLayoutEffect, useMemo, useRef, useState, type RefObject } from 'react'
import { EDGE } from '../../components/anchored.js'
import { useKeepInView } from '../../app/useKeepInView.js'
import { isTextEntry, pressesItself } from '../../app/keys.js'
import { useStore } from '../../store/store.js'
import { projectLabelOf } from '../../store/names.js'
import { useInbox } from '../../store/selectors.js'
import { inboxCovered, inboxKeyAction } from './inboxKeys.js'
import { useFocusReturn } from '../../components/focusReturn.js'
import { Kbd } from '../../components/primitives.jsx'
import { InboxSessionRow, doneable } from './InboxSessionRow.jsx'
import { useRowsSettled } from '../approval/RowApproval.jsx'
import { MailRow } from './MailRows.jsx'
import { AskCard } from './AskCard.jsx'
import { arrangeInbox, CURSOR_START, rowKeyOf, settleCursor, type InboxCursor } from './inboxList.js'
import { FoldedGroup } from './FoldedGroup.jsx'
import { mailWaiting } from '../../store/mail.js'
import { useLeavingCards } from './useLeavingCards.js'
import { MailView } from './MailView.jsx'
import { Button } from '../../components/Button.jsx'
import { EmptyState } from '../../components/EmptyState.jsx'

/**
 * The inbox (FR-15): what waits on the person now across projects, the mail that waits on their reply first, then the
 * sessions, and every mail by time folded under "All mail" (design §8, docs/plans/mailbox.md §12.3 B). A dropdown under
 * the top bar's count, so the eye does not jump; the keyboard is still a modal's, as clearing the list by key is its heart.
 */
export function Inbox() {
  const open = useStore((s) => s.inboxOpen)
  // Before any effect below that moves focus, so the composer, not this layer, is what gets it back (#115)
  const toggle = useStore((s) => s.toggleInbox)
  const openWaiting = useStore((s) => s.openWaiting)
  const openMail = useStore((s) => s.openMail)
  const markDone = useStore((s) => s.markDone)
  const projects = useStore((s) => s.projects)
  const items = useInbox(Date.now())
  // The person's mailbox (design §8): a mail that waits on their reply is a card of the same list, and a mail takes the panel while it is open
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
  // The choices of the card the keyboard is on, for the hint: the number keys pick on that card only, never on the one under the pointer
  const onRow = list[cursor]
  const choices = onRow?.kind === 'mail' ? (onRow.mail.choices?.length ?? 0) : 0
  const panelRef = useRef<HTMLDivElement>(null)
  useKeepInView(panelRef, cursor)
  // Leaves with its exit (usePresence below), so focus inside it is given back as it closes (#115)
  useFocusReturn(open, panelRef)
  // No row answers an approval while the list is still moving (#543): the order is part of what moves it
  const settled = useRowsSettled(items.map((it) => it.id).join('|'))

  // The list is what it opens on: a mail left open when it closed is not waiting there the next time
  useEffect(() => {
    if (!open) {
      closeMail()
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
      if (!action) return
      // A mail is open: Esc goes back to the list, and the sessions' keys wait for it
      if (mailOpen) {
        if (action === 'close') {
          closeMail()
          e.preventDefault()
        }
        return
      }
      const row = list[cursor]
      const item = row?.kind === 'session' ? row.item : undefined
      const moveTo = (to: number) => setAt({ key: list[to] ? rowKeyOf(list[to]) : null, row: to })
      if (action === 'down') moveTo(Math.min(cursor + 1, list.length - 1))
      else if (action === 'up') moveTo(Math.max(cursor - 1, 0))
      else if (action === 'open') {
        if (item) {
          openWaiting(item.id, { preferGrid: true })
          toggle(false)
        } else if (row?.kind === 'mail') void openMail(row.mail.id)
      } else if (action === 'done') {
        // Done (#669): marks a finished turn read without opening it; on an error (#1549) it clears the mark. Approvals have no Done.
        if (item && doneable(item)) void markDone(item.id)
        // A card opens instead: a question is answered, or set aside with its own Done button, never by a key (#2233)
        else if (row?.kind === 'mail') void openMail(row.mail.id)
      } else if (action === 'choose') {
        // The key presses the choice's button on the cursor's card: what a click would answer, never a card already pressed
        const button = row?.kind === 'mail' ? panelRef.current?.querySelector<HTMLButtonElement>(`[data-testid="mail-ask-choices-${CSS.escape(row.mail.id)}-${e.key}"]`) : null
        if (button && !button.disabled) button.click()
      } else if (action === 'allow' || action === 'deny') {
        /*
         * Allow and Deny on the row under the cursor (#543), the approval card's own letters. The key presses the row's
         * own button, and only while it is there and enabled: so a key answers exactly what a click would, never a row
         * that shows Open, has not settled, is already answering, or whose line does not fit (RowApproval).
         */
        const button = item
          ? panelRef.current?.querySelector<HTMLButtonElement>(
              `[data-row-answer="${action}"][data-session="${CSS.escape(item.id)}"]`,
            )
          : null
        if (button && !button.disabled) button.click()
      } else toggle(false)
      e.preventDefault()
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [open, list, cursor, openWaiting, openMail, toggle, markDone, mailOpen, closeMail])

  // Goes back up the way it came down (usePresence keeps it for its exit)
  const { shown, leaving } = usePresence(open)
  const room = useRoomRight(panelRef, shown)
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
          className="fixed inset-0 z-30"
          onMouseDown={() => toggle(false)}
          data-no-drag
          data-testid="inbox-backdrop"
        />
      )}
      <div
        ref={panelRef}
        data-no-drag
        tabIndex={-1}
        role="dialog"
        aria-label="Inbox"
        // Leaving, it takes no keys and no focus (focusReturn.ts)
        inert={leaving}
        className={`${leaving ? 'cc-drop-out pointer-events-none' : 'cc-drop'} absolute left-0 top-full z-40 mt-1 flex max-h-[calc(100vh/var(--text-zoom)-3.5rem)] w-[560px] flex-col overflow-hidden rounded-bubble border border-line bg-surface-side shadow-(--shadow-modal) focus:outline-none`}
        style={room === null ? undefined : { maxWidth: room }}
        data-testid="inbox"
      >
        {/*
          The conversation's shapes: a 14px card, its rows rounded inside a 4px inset, the row the keys are on filled
          (no edge bar), the row's actions as capsules.
        */}
        {!mailOpen && (
          <header className="flex flex-wrap items-baseline gap-x-2 gap-y-1.5 border-b border-line px-4 py-2.5">
            <h2 className="text-sm font-medium text-ink">Waiting</h2>
            <span className="readout text-xs text-ink-faint" data-testid="inbox-count">
              {items.length + mailWaiting(mail)}
            </span>
            {/* Narrow, the hints wrap a key with its word, never between them */}
            <span className="ml-auto flex flex-wrap items-center justify-end gap-1 text-2xs text-ink-faint">
              <Hint keys={['↑', '↓']} word="Move" />
              <Hint keys={['↵']} word="Open" />
              {choices > 0 && <Hint keys={[`1-${choices}`]} word="Choose" />}
              {/* D opens a card rather than setting it aside (#2233), so the hint says Done only off one */}
              {onRow?.kind !== 'mail' && <Hint keys={['D']} word="Done" />}
              <Hint keys={['esc']} word="Close" />
            </span>
          </header>
        )}

        {mailOpen ? (
          <MailView
            opened={mailOpen}
            onOpenSession={(id) => {
              openWaiting(id, { preferGrid: true })
              toggle(false)
            }}
          />
        ) : (
          nothingWaiting && feed.length === 0 ? (
            <Nothing />
          ) : (
            // However much there is, the list keeps to the panel and scrolls inside it (#1772); the header stays put
            <div className="flex min-h-0 flex-col overflow-y-auto" data-testid="inbox-list">
              {nothingWaiting && <Nothing />}
              {list.length > 0 && (
                <ul className="flex flex-col gap-0.5 p-1">
                  {shownRows.map(({ row, place }) =>
                    row.kind === 'mail' ? (
                      <AskCard key={`m:${row.mail.id}`} mail={row.mail} active={place === cursor} leaving={place === null} />
                    ) : (
                      <InboxSessionRow
                        key={row.item.id}
                        it={row.item}
                        project={projectLabelOf(projects, row.item.projectId)}
                        active={place === cursor}
                        settled={settled}
                        onOpen={() => {
                          openWaiting(row.item.id, { preferGrid: true })
                          toggle(false)
                        }}
                      />
                    ),
                  )}
                </ul>
              )}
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
        )}
      </div>
    </>
  )
}

/**
 * How wide the panel may be: from where it hangs (under the capsule) to EDGE short of the window's right edge (#2455). It
 * narrows rather than shifts, so it stays under the capsule it drops from. Layout pixels: the rect is zoomed (anchored.ts)
 */
function useRoomRight(panel: RefObject<HTMLElement | null>, shown: boolean): number | null {
  const [room, setRoom] = useState<number | null>(null)
  useLayoutEffect(() => {
    if (!shown) return
    const read = () => {
      const from = panel.current?.offsetParent?.getBoundingClientRect().left
      if (from === undefined) return
      const zoom = Number(getComputedStyle(document.documentElement).getPropertyValue('--text-zoom')) || 1
      setRoom(Math.floor((window.innerWidth - from) / zoom) - EDGE)
    }
    read()
    window.addEventListener('resize', read)
    return () => window.removeEventListener('resize', read)
  }, [panel, shown])
  return room
}

function Hint({ keys, word }: { keys: string[]; word: string }) {
  return (
    <span className="flex items-center gap-1">
      {keys.map((k) => (
        <Kbd key={k}>{k}</Kbd>
      ))}{' '}
      {word}
    </span>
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
