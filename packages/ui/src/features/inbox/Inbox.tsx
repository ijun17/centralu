import { usePresence } from '../../components/presence.js'
import { groupTasks, openTaskCount, shownTasks, taskKey, type InboxItem } from '@cc/core'
import { useLabelNow } from '../../app/useLabelNow.js'
import { nextWaitingTick } from '../../app/labelClock.js'
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode, type RefObject } from 'react'
import { EDGE } from '../../components/anchored.js'
import { useKeepInView } from '../../app/useKeepInView.js'
import { isTextEntry, pressesItself } from '../../app/keys.js'
import { useStore } from '../../store/store.js'
import { projectLabelOf } from '../../store/names.js'
import { useInbox } from '../../store/selectors.js'
import { appCanLines } from '../../store/uses-lines.js'
import { inboxCovered, inboxKeyAction } from './inboxKeys.js'
import { inboxStateLabel } from './inboxLabel.js'
import { useFocusReturn } from '../../components/focusReturn.js'
import { CONTINUE_WORDS, inboxListing, turnStop, type Interruption, type MailTaskRow, type SessionState } from '@cc/protocol/client'
import {
  Kbd,
  StateDot,
  formatWaiting,
  waitingTone,
} from '../../components/primitives.jsx'
import { SessionMachineTag } from '../machines/MachineTag.jsx'
import { RowApproval, useRowsSettled } from '../approval/RowApproval.jsx'
import { MailRow } from './MailRows.jsx'
import { AskCard } from './AskCard.jsx'
import { arrangeInbox, CURSOR_START, rowKeyOf, settleCursor, type InboxCursor } from './inboxList.js'
import { Segmented } from '../../components/Segmented.jsx'
import { FoldedGroup } from './FoldedGroup.jsx'
import { TaskList } from './TaskList.jsx'
import { mailWaiting } from '../../store/mail.js'
import { useLeavingCards } from './useLeavingCards.js'
import { MailView } from './MailView.jsx'
import { Button } from '../../components/Button.jsx'

/**
 * The inbox (FR-15): what waits on the person now across projects, the mail that waits on their reply first, then the
 * sessions, and every mail by time folded under "Everything" (design §8, docs/plans/mailbox.md §12.3 B). A dropdown under
 * the top bar's count, so the eye does not jump; the keyboard is still a modal's, as clearing the list by key is its heart.
 */
export function Inbox() {
  const open = useStore((s) => s.inboxOpen)
  // Before any effect below that moves focus, so the composer, not this layer, is what gets it back (#115)
  const toggle = useStore((s) => s.toggleInbox)
  const openWaiting = useStore((s) => s.openWaiting)
  const openMail = useStore((s) => s.openMail)
  const doneMail = useStore((s) => s.doneMail)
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
  // Nothing to act on: every mail folded under Everything is no reason for the list to look as if something waited
  const nothingWaiting = list.length === 0
  const [everythingOpen, setEverythingOpen] = useState(false)
  // Waiting or Tasks (#1577): what waits on the person, or the host's work by who acts next
  const [tab, setTab] = useState<'waiting' | 'tasks'>('waiting')
  const loadTasks = useStore((s) => s.loadTasks)
  const mailTasks = useStore((s) => s.mailTasks)
  const tasks = useMemo(() => groupTasks(mailTasks?.tasks ?? []), [mailTasks])
  // Each list stays on screen for its exit when the other takes over
  const waitingPane = usePresence(tab === 'waiting')
  const tasksPane = usePresence(tab === 'tasks')
  const [doneOpen, setDoneOpen] = useState(false)
  const taskRows = useMemo(() => shownTasks(tasks, doneOpen), [tasks, doneOpen])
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
  // Tasks keeps a cursor of its own, by the same rule: switching back finds each list where it was left
  const [taskAt, setTaskAt] = useState<InboxCursor>(CURSOR_START)
  const taskPlaced = settleCursor(taskRows.map(taskKey), taskAt, open)
  if (taskPlaced !== taskAt) setTaskAt(taskPlaced)
  // A task opens its mail
  const openTask = useCallback((t: MailTaskRow) => void openMail(t.id), [openMail])
  // The choices of the card the keyboard is on, for the hint: the number keys pick on that card only, never on the one under the pointer
  const onRow = list[cursor]
  const choices = onRow?.kind === 'mail' ? (onRow.mail.choices?.length ?? 0) : 0
  const panelRef = useRef<HTMLDivElement>(null)
  useKeepInView(panelRef, tab === 'waiting' ? cursor : taskPlaced.row)
  // Leaves with its exit (usePresence below), so focus inside it is given back as it closes (#115)
  useFocusReturn(open, panelRef)
  // No row answers an approval while the list is still moving (#543): the order is part of what moves it
  const settled = useRowsSettled(items.map((it) => it.id).join('|'))

  // The list is what it opens on: a mail left open when it closed is not waiting there the next time
  useEffect(() => {
    if (!open) {
      closeMail()
      setEverythingOpen(false)
      setTab('waiting')
      setDoneOpen(false)
    } else void loadTasks()
  }, [open, closeMail, loadTasks])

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
      if (tab === 'tasks') {
        onTaskKey(action, taskRows, taskPlaced.row, {
          move: (to) => setTaskAt({ key: taskRows[to] ? taskKey(taskRows[to]) : null, row: to }),
          open: openTask,
          close: () => toggle(false),
        })
        e.preventDefault()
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
        // A mail's Done is handled on the host (design §8): it leaves the list without a reply, and its sender is told
        else if (row?.kind === 'mail') void doneMail(row.mail.id)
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
  }, [open, list, cursor, openWaiting, openMail, toggle, markDone, doneMail, mailOpen, closeMail, tab, taskRows, taskPlaced.row, openTask])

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
            {/*
              The list's keys are this screen's heart: a switch by pointer hands them back to the list, so ↑ ↓ walk it. The arrow keys on the switch stay
              on it, as a radio group's do
            */}
            <div className="contents" onClick={() => panelRef.current?.focus()}>
              <Segmented
                label="Inbox"
                size="sm"
                value={tab}
                onChange={setTab}
                testId="inbox-tabs"
                options={[
                  {
                    value: 'waiting',
                    testId: 'inbox-tab-waiting',
                    label: (
                      <>
                        Waiting{' '}
                        <span className="readout" data-testid="inbox-count">
                          {items.length + mailWaiting(mail)}
                        </span>
                      </>
                    ),
                  },
                  {
                    value: 'tasks',
                    testId: 'inbox-tab-tasks',
                    label: (
                      <>
                        Tasks
                        {/* No count before the host answers, as the list draws nothing then */}
                        {mailTasks !== null && (
                          <>
                            {' '}
                            <span className="readout" data-testid="inbox-tasks-count">
                              {openTaskCount(tasks)}
                            </span>
                          </>
                        )}
                      </>
                    ),
                  },
                ]}
              />
            </div>
            {/* Narrow, the hints wrap a key with its word, never between them */}
            <span className="ml-auto flex flex-wrap items-center justify-end gap-1 text-2xs text-ink-faint">
              <Hint keys={['↑', '↓']} word="Move" />
              <Hint keys={['↵']} word="Open" />
              {tab === 'waiting' && choices > 0 && <Hint keys={[`1-${choices}`]} word="Choose" />}
              <Hint keys={['D']} word="Done" />
              <Hint keys={['esc']} word="Close" />
            </span>
          </header>
        )}

        {mailOpen ? (
          <MailView
            onOpenSession={(id) => {
              openWaiting(id, { preferGrid: true })
              toggle(false)
            }}
          />
        ) : (
          /*
            The switch fades one list in as the other fades out in the same place (design-system §9). The one column is the panel's width and no more
            (`minmax(0, …)`): an `auto` column grows to its widest unbroken line, so a long command or preview would widen the row instead of being cut
            (the row's Allow measures whether its command fits, #683)
          */
          <div className="grid min-h-0 grid-cols-[minmax(0,1fr)] grid-rows-[minmax(0,1fr)]">
            {tasksPane.shown && (
              <Pane leaving={tasksPane.leaving}>
                <TaskList
                  groups={tasks}
                  loaded={mailTasks !== null}
                  capped={mailTasks?.capped ?? null}
                  unreached={mailTasks?.unreached ?? []}
                  cursor={taskPlaced.key}
                  doneOpen={doneOpen}
                  onToggleDone={() => setDoneOpen((o) => !o)}
                  onOpen={openTask}
                />
              </Pane>
            )}
            {waitingPane.shown && (
              <Pane leaving={waitingPane.leaving}>
                {nothingWaiting && feed.length === 0 ? (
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
                            <SessionRow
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
                      <FoldedGroup label="Everything" count={feed.length} open={everythingOpen} onToggle={() => setEverythingOpen((o) => !o)} testId="inbox-everything">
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
                )}
              </Pane>
            )}
          </div>
        )}
      </div>
    </>
  )
}

/**
 * The list's keys on Tasks. D opens the row's mail, where its Done is. The number keys and Allow / Deny are Waiting's: a
 * task row has no card
 */
function onTaskKey(
  action: NonNullable<ReturnType<typeof inboxKeyAction>>,
  rows: readonly MailTaskRow[],
  at: number,
  act: { move: (to: number) => void; open: (row: MailTaskRow) => void; close: () => void },
): void {
  const row = rows[at]
  if (action === 'down') act.move(Math.min(at + 1, rows.length - 1))
  else if (action === 'up') act.move(Math.max(at - 1, 0))
  else if ((action === 'open' || action === 'done') && row) act.open(row)
  else if (action === 'close') act.close()
}

/** One of the Inbox's two lists while it is on screen: it fades in, and out in the same place when the other takes over, taking no presses or keys as it goes */
function Pane({ leaving, children }: { leaving: boolean; children: ReactNode }) {
  return (
    <div className={`flex min-h-0 min-w-0 flex-col [grid-area:1/1] ${leaving ? 'cc-fade-out pointer-events-none' : 'cc-fade'}`} inert={leaving}>
      {children}
    </div>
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
    <p className="px-4 py-10 text-center text-md text-ink-muted" data-testid="inbox-empty">
      Nothing waiting
      <span className="mt-1 block text-xs text-ink-faint">Finished agents collect here</span>
    </p>
  )
}

/** A session of the list: what it waits for, its time, Continue and Done, and the approval it asks, when it is a plain one */
function SessionRow({ it, project, active, settled, onOpen }: { it: InboxItem; project: string; active: boolean; settled: boolean; onOpen: () => void }) {
  const markDone = useStore((s) => s.markDone)
  const send = useStore((s) => s.send)
  const stop = turnStop(it)
  return (
    <li
      data-cursor={active || undefined}
      className={`@container rounded-field transition-colors ${
        active ? 'bg-surface-hover/50' : 'hover:bg-surface-hover/25'
      }`}
    >
      <div className="flex items-center">
        <button
          className="flex min-w-0 flex-1 items-center gap-2.5 py-2 pl-3 pr-3 text-left @max-[32rem]:flex-wrap @max-[32rem]:gap-y-0.5"
          onClick={onOpen}
          data-testid={`inbox-item-${it.id}`}
        >
          <StateDot state={it.state} />
          {/* Narrow, the name takes what the line leaves and the project at most two fifths: cut, so neither wraps to a line of its own */}
          <span className={`truncate text-md @max-[32rem]:grow @max-[32rem]:basis-0 ${it.unread ? 'text-ink' : 'text-ink-muted'}`}>
            {it.name}
          </span>
          <span className="truncate text-xs text-ink-faint @max-[32rem]:max-w-2/5">
            {project}
          </span>
          {/* Which machine it waits on (#82): an approval answered here acts there. A proposal is this host's */}
          {!it.proposal && !it.arrival && (
            <SessionMachineTag sessionId={it.id} testId={`inbox-machine-${it.id}`} />
          )}
          {/*
            The state gives way with the name, so nothing runs out of the button under Continue (#2455). Narrow, the state and
            time take a line of their own under the name, in from the dot, the state's words wrapping rather than cut
          */}
          <span className="ml-auto flex min-w-0 items-center gap-2.5 @max-[32rem]:ml-0 @max-[32rem]:basis-full @max-[32rem]:pl-5">
            <span
              className="max-w-64 truncate text-xs text-ink-faint @max-[32rem]:max-w-none @max-[32rem]:whitespace-normal"
              title={it.arrival ? arrivalAsks(it.arrival.asks) : undefined}
              data-testid={it.arrival ? `inbox-arrival-asks-${it.id}` : undefined}
            >
              {it.arrival ? arrivalAsks(it.arrival.asks) : inboxStateLabel(it, stop)}
            </span>
            {/* The longer the wait, the brighter it gets — time pressure is stated without any new shape */}
            <WaitingTime since={it.waitingSince} />
          </span>
        </button>
        {/*
          Continue (#698): a turn the network, a quit or its tool cut short goes on with one message; the agent
          still has its conversation. A stop Centralu continues by itself (#1415) says when, and this sends it now.
        */}
        {(stop?.kind === 'wait' || stop?.kind === 'stopped') && (
          <button
            className="mr-1.5 shrink-0 rounded-full border border-line px-2.5 py-0.5 text-xs text-ink transition-colors hover:bg-surface-hover"
            onClick={() => void send(it.id, CONTINUE_WORDS)}
            aria-label={`Continue: ${it.name}`}
            title={`Sends "${CONTINUE_WORDS}"`}
            data-testid={`inbox-continue-${it.id}`}
          >
            {stop.kind === 'wait' ? 'Continue now' : 'Continue'}
          </button>
        )}
        {/* Done (#669): the answer was read elsewhere or needs nothing more; marks it read without opening it */}
        {doneable(it) && (
          <button
            className="mr-2 shrink-0 rounded-full border border-line px-2.5 py-0.5 text-xs text-ink-muted transition-colors hover:bg-surface-hover hover:text-ink"
            onClick={() => void markDone(it.id)}
            aria-label={`Done: ${it.name}`}
            data-testid={`inbox-done-${it.id}`}
          >
            Done
          </button>
        )}
      </div>
      {/* What the approval asks, and Allow / Deny where the card's question is a plain yes or no (#543) */}
      {it.state === 'waiting_approval' && !it.proposal && (
        <RowApproval
          sessionId={it.id}
          keys={active}
          settled={settled}
          onOpen={onOpen}
        />
      )}
    </li>
  )
}

function WaitingTime({ since }: { since: number | null }) {
  const next = useCallback((now: number) => (since === null ? null : nextWaitingTick(since, now)), [since])
  const now = useLabelNow(since === null ? null : next)
  const elapsed = since === null ? 0 : Math.max(0, now - since)
  return (
    <span className={`readout w-16 shrink-0 text-right text-xs @max-[32rem]:w-auto ${waitingTone(elapsed)}`}>
      {formatWaiting(elapsed)}
    </span>
  )
}

/** Rows Done applies to (#669): those listed only while unread (a finished turn, a stopped one, #698), and an error (#1549) */
function doneable(it: { state: SessionState; interruption?: Interruption | null }): boolean {
  return it.state === 'error' || inboxListing(it) === 'unread'
}

/**
 * What an app a trusted project gained can do (#1141, `appCanLines`), for its inbox notice: it is trusted with the
 * project, so what it declares runs without asking (#2237)
 */
function arrivalAsks(asks: readonly string[]): string {
  return `Trusted with its project. ${appCanLines(asks).join('. ')}`
}
