# State management — from event to screen

The principle: **state flows one way, and anything derivable is not stored.**

## 1. The whole flow

```
NormalizedEvent (received over WS, zod validation done)
      │
      ▼
core reducer (pure function — the only place state changes)
  applySessionEvent(sessionState, event) → newSessionState
      │
      ▼
zustand store (slices: projects / sessions / messages / usage / settings)
      │                                    │
      ▼                                    ▼
selectors (all derived)                persistence (write-through → StorePort, debounced)
  inbox list and ordering (FR-15)
  global counters "2 approvals · 3 awaiting" (FR-12)
  unread (FR-16)
      │
      ▼
React components (only the focus view subscribes to messages, the rest get summaries)
```

The command direction is the reverse: component → store action → port method. Actions **do not update optimistically** — a state change must come back as an event and pass through the reducer (CQRS-lite). The only exception is the input box's local state.

## 2. Store design (zustand)

```ts
// A single store, split into slices. Reducers are imported from core — the store only does the wiring
interface AppStore {
  projects: Record<ProjectId, Project>
  sessions: Record<SessionId, SessionMeta>       // summary: state, title, read position etc.
  messages: Record<SessionId, MessageWindow>     // ⚠ only the focused session is fully loaded (§4)
  focus: { sessionId: SessionId | null; tab: Tab }
  // actions
  dispatchEvent(e: NormalizedEvent): void        // → calls the core reducer
  sendMessage(sessionId, input): Promise<void>   // → platform.agents.send
  …
}
```

- **Why zustand**: events arrive outside the React render cycle (in a WS callback). zustand allows `store.setState` from outside React, and lets the subscription unit be sliced by selector to control re-renders. (See tech-stack.md)
- **Each store listener runs on its own** (`store/isolated-listeners.ts`, #2070): zustand calls its listeners in one loop inside `setState`, so one that threw used to skip the rest and throw into the code that set the state, leaving a host event's handler half done. A throwing listener is logged, the others run, and its error is thrown again on its own afterwards, so e2e still sees it as a page error.
- Session state transitions must pass through the transition table (`protocol/session-state.ts`, re-exported by `core/session`; the host runs the same rules on its copy, [domain-model.md](domain-model.md) §3). An illegal transition (e.g. an `idle → waiting_approval` that a `state_change` claims) throws in dev mode and is logged and ignored in prod. But **`approval_request`/`question_request`, which are facts sent by the host, are the exception** — if an approval request genuinely exists and the table blocks it, it never appears in the inbox or the badge and the agent is blocked forever (measured). These two transition to `waiting_approval` from any state.

## 3. Derived state rules (half the bugs are stopped here)

The do-not-store list — the following **must not exist as fields** and must be selectors:

| Derived value | Computed from | Reasoning |
|---|---|---|
| Inbox list and order | sessions' state + when the wait started + unread; the mail that waits for the person's reply (`mail.inbox`'s `waiting`, the host's own list): one card per mail, newest first, then the sessions in their order (`arrangeInbox`, #2229, #2633) | Storing it means synchronising on every state change → ghost item bugs |
| The header mail badge's solid edge (a mail question or an approval card waits on the person's answer) | the host's thread list (`ask`) + the sessions' approvals (`mailAsksYou`, `countWaiting`; #2227) | A stored flag would outlive the answer that cleared it |
| Global counters | 〃 | 〃 |
| Unread or not | `lastMessageSeq > lastReadSeq` | It is just a comparison of two numbers |
| Project aggregate badge | the states of the sessions in it | 〃 |
| "N concurrent sessions" | the number of active sessions with the same cwd | 〃 |

Selectors are implemented as memoised wrappers around pure functions in `core`. Because the ordering rules live in core, the unit tests run without React.

**What is always on screen reads only what it draws.** The `sessions` map is a new object for every event of every session, each piece of a streamed reply included. A component that is mounted for the window's life and reads the map whole draws again for each of them, and so does everything under it. Before this rule, that was most of what the window allocated while sessions streamed out of view (`perf:memory --steps background`). So: a project's sidebar block reads its own sessions through `useShallow` (`useSessionsOf`), and a session row is memoized (`SessionListRow`): an event draws its own row and its project's block, not the other projects' rows. The callers hand rows functions that stay the same. Still reading the map whole, and drawing again for every event: the user-folder app groups (`AppRows`), the Assistant's list (`AssistantButton`) and the notice stack (`Notices`), each small next to the session rows. The top bar reads the counts (`useCounts`), not the sessions behind them, and the palette reads the sessions only while it is shown. The guard is `SessionListRow-renders.test.tsx` and `CommandPalette-renders.test.tsx`: they count what an event draws again.

### Relative-time labels (#615)

Time labels derive their text from stored timestamps and the current wall clock. `app/labelClock.ts`
owns one shared timeout; `app/useLabelNow.ts` subscribes only while a changing label is mounted.
It stops while `document.visibilityState` is hidden, then catches up immediately on return. A visible
window continues advancing when another app has focus, including on a second monitor. The visibility listener
is detached with the last label. Each deadline follows the label's own timestamp, so unaligned minute/hour
counts change without waiting for a wall-clock boundary. One timeout serves the earliest deadline; only due
labels repaint. Minute-bearing waits advance every minute, and waits beyond a day show days/hours
and advance hourly. Short activity waits retain their measured second/five-second/ten-second cadence;
short inbox waits show seconds. Activity rows scrolled out of view advance at most once a minute.

The activity row, inbox approval/input/error waits, past conversations' last-active text, Git history ages,
and open usage-reset tooltips use this clock. Sidebar rows, session headers, approval/question cards,
and app-run cards currently show state, absolute timestamps or completed durations, with no live relative
label to subscribe. Empty or closed surfaces create no clock work; a reset tooltip stops ticking at its deadline.

### Composer text and selection

An unsent draft belongs to its session in the UI store; typing and autocomplete picks update it
synchronously. A reply to a mail written in its reply box (`ReplyBox`, under the sender's conversation or under the mail alone) is the mail's (`replyDrafts`, by mail id), apart
from the session's: it stays until the window closes and is never in the workspace snapshot. Either way the box that edits it is
the draft's only reader, so a keystroke re-renders that box and nothing around it. Recalled history is edited separately, leaving that draft intact. Autocomplete,
history recall, and drops of tree paths, links, or text apply their caret in the same React commit as their
text, in one layout effect. The pending selection is consumed on every commit, even when a recalled
entry has the same text and caret as the draft shown before it. Deferring the selection until the
next animation frame can collapse a selection the person made in the meantime,
so replacement text appends to the old draft instead (#368). File-search and command-list replies
only update suggestions; they never restore the composer's text.

## 4. Message windowing (how the §7.1 memory target is met)

- We do not hold every message of a session in memory. Every session keeps a window of its most recent 50 rows (`WINDOW_SIZE`) beside the summary (last line, seq, state), and reads older rows a page at a time from StorePort when the person scrolls up. A conversation the person is reading back in keeps every page they loaded while they read (below).
- When focus is lost, that session's messages are trimmed to the window size, and the history cursor moves to the top of what is kept, unless a screen still shows it: focus moving from one grid panel to another leaves the first panel as it is (#2882), and the rule below decides for it.
- A session that keeps receiving events is trimmed the same way once it reaches twice the window (`OFFSCREEN_TRIM_AT`; #392 off screen, #2792 on screen). Off screen (a worker the Assistant started, a session an app asked for), always. On screen or focused (the focus view, a grid panel, the focused session under the Assistant, the grid or a pinned app), only while its view is at the bottom (`stickToBottom`) and no search hit is open on it (`searchTargets`): the rows cut lie far above what is shown, and scrolling up reads them back a page at a time. One the person has scrolled up in, or jumped to an old row of, keeps every row until they come back to the bottom (owner, 2026-12-14). A view publishes whether it is at the bottom as it scrolls, so the trim reads where the person is now, not where they were when the view was last left; nothing is published while the view is still landing.
- No trim while a page of the session's history is on its way: the page merges against the rows it asked for.
- The conversation's virtual list keeps the measured heights of the rows it holds, and no others (#392, `forgetUnlistedSizes`). The focus view draws every session through one pane, and the scroller itself never forgets a height, so it kept one for every row the window had ever shown. A row that comes back is measured again, as on its first showing.
- A streaming `message_delta` is appended to the last message — only that row re-renders, without recreating list items (including the virtual list's measure recalculation). The list itself is copied once per delta (`replaceAt` in `store/transcript.ts`), every other row kept as the same object. Within the row, the reply's finished Markdown blocks are rendered once and kept, and only the block still being written is parsed again (`features/session/markdownBlocks.ts`, #364): a delta used to re-parse the whole reply.
- **A launch card's subagent steps are outside the window** (#222). They are not in the conversation (`chat`) and are never paged with it: `subagentSteps[session][callId]` holds them once the person opens that card, read a page at a time from `messages.subagent`. A live `subagent_event` joins an opened card only once every earlier step is read, and touches nothing else — not the conversation, not the session's state, not unread. Whether the section is open lives in the store, not the card, because the virtual list detaches rows that scroll away and a card drawn again must come back as it was left. When the conversation is cut back to the window, a closed card's steps go with the cut (#392); opening it again reads them again. With the first page the window asks how many of the card's steps are in the session archive (`messages.subagentTrashed`, #418), held as `trashed`, so the card says where they went. Archiving a session's steps, or restoring them, makes its open cards read again and its closed cards forget what they read.

### The conversation's scroll position (#31, #61)

- **A conversation opens where it was left**: at the bottom if it was there, else at the row it was left on, kept as
  that row's `seq` and the offset into it (`scrollAnchor`), never as a pixel offset. Rows are 64px guesses until they
  render, so a pixel offset lands elsewhere once the rows above it are measured.
- **Arriving is re-aimed every frame**, for up to 30 frames, because the target moves while rows measure: one
  `scrollTop = scrollHeight` came to rest 339px short on an 80-turn conversation. The view is hidden meanwhile
  (`visibility: hidden`; `display: none` leaves nothing to measure) and shown once the aim holds: at the bottom, as
  soon as the view is there; at a row (a search hit, the row it was left on), once the rows above it lie where they
  were measured. The person's wheel, key or pointer ends it at once.
- **Where the person was is written on leaving, from values taken at their last scroll.** The focus view keeps the
  pane and swaps the session, and React runs the cleanup after rendering the next session, so the element then
  answers about the wrong conversation (a 3,959px jump in e2e). Nothing is written while still arriving: those
  positions are the code's, not the person's, and under load writing them lost the reader's place at random.
- **At the bottom, the view follows** new rows and an answer growing its last row. A fall of `scrollTop` lets go
  only when the person moved the list a moment before (a wheel, a held pointer, a key that scrolls up): layout lowers
  `scrollTop` too, and in WebKit a burst of answer did so by 54px with no input (`features/session/scroll.ts`).

## 5. Persistence and restore (FR-10)

- **Writing**: write-through after applying an event. Messages are appended in batches (500ms debounce); session metadata and workspace on every change. There is no such concept as "save on exit" — crash safety comes for free.
- **Restore order**: ① load the workspace + session metadata from the store → show the sidebar and inbox immediately (read-only) → ② connect to the host → ③ attempt resume per session → on success switch to active, on failure show the "view the record + new session" card. That the UI does not need the host to come up is the key to the 3-second cold start target.
- The relationship between event reconnection (`afterSeq`) and restore is in [agent-host/lifecycle/README.md](agent-host/lifecycle/README.md).
- **A snapshot that could not be read is not saved over** (#384). The snapshot holds settings as well as the layout
  (app spans, `introSeen`; the notification switches live in `prefs.notifyPolicy` alone since #2168, and a snapshot an older build wrote is read for them only from a host whose preferences have none), and the window writes it whole. When `workspace.load` fails or
  the restore throws partway, the window says so in a toast, shows the defaults, and saves nothing over it
  (`workspaceUnread`) while it reads it again: on every reconnect, and after 1, 5 and 30 seconds while connected. Read,
  its settings and layout come back (not its screen: the person is on one already) and saving resumes. Past the last
  try, the snapshot the window holds is saved in its place, said once, so a row that never reads cannot stop saving
  for good. A row that is not a JSON object reads as none on the host, which names it on stderr with what it held
  ([stored-shapes.md](stored-shapes.md)).
- **The stored snapshot is unread from the start of `attach`** (#2220). Between the host answering and the restore reading the
  snapshot, `attach` reads the lists, which take long after an update, while the host and its subscriptions are live. A save in that
  time (an app list that changed notes its arrivals and saves) wrote this window's defaults over the stored row, and the restore
  read the defaults back: every project expanded and no screen. `workspaceUnread` is therefore set when `attach` begins and cleared
  by a read of the snapshot (the restore's own, or the later one of a failed read, which waits until the restore's is over: `workspaceReading`).
- **A screen that cannot come back opens the Assistant** (owner, 2026-11-12, #2220). When the snapshot cannot be read, or its focus view names a session that
  is gone, or its pinned view names an app that is gone, the restore opens the Assistant instead of the empty "Select a project or
  session". A window with no snapshot at all (a first launch) is not that case and keeps the intro. At the first attach the switch happens before any
  screen is shown (`workspaceReady`), so it is a screen chosen, not a view switching in front of the person, and has nothing to animate;
  a window that attaches again to another host already shows a screen, and the Assistant comes in with the usual view switch
  (design-system §9). A window with nothing yet that cannot read its snapshot keeps the intro. A snapshot read late never switches the screen.
- **Startup and reconnect recovery read the session list while live events keep arriving.** The list can be older than
  them (the hub answers once every linked machine has), so it is merged against the sessions as they were when it
  was asked for (`mergeListedSince`): a field the store changed since then keeps the store's value. State and liveness
  reported again during re-attachment also win when they equal their pre-swap values (#640); a delayed startup
  snapshot must not put a working session back to idle or asleep. A session that
  arrived or that a live event named since then is not taken for deleted, and one deleted since then is not brought
  back. A list or a conversation page that fails to arrive is read again after 1, 5 and 30 seconds; a page that
  fails also drops the history cursor, so opening the conversation reads it again.

## 5a. Screen history (#374)

Back and forward work like a browser's. An entry is what a person calls a screen — a session, a project's screen, an
app's page, the grid, the Assistant, Settings — derived from `view`, `focusedSessionId`, `focusedProjectId`,
`focusedApp` and `settingsOpen` (`screenOf`). One store subscriber (`recordScreen`) records every change of it,
whichever action made it, so a new way of jumping somewhere gets history without doing anything. A change inside a
screen (a keystroke, a session picked inside the grid, a panel moved) is not a new screen and adds nothing.

- **Dedup and limit**: opening the screen already on adds nothing; a new visit drops the forward entries; 50 entries,
  oldest dropped first (`store/navHistory.ts`).
- **Gone screens**: a step skips and drops an entry whose session, project or app no longer exists, and one equal to
  the current screen, so every step shows something new.
- **Settings is a layer**: closing it steps back to the screen under it, so forward reopens it.
- **Not persisted**: a restart starts a fresh history at the restored screen; the restore's own steps are not
  recorded.
- **Inputs**: the top bar's arrows, `⌘[`/`⌘]` and `Alt+←`/`Alt+→` (ignored in any text field — the composer, the
  terminal, an editor — and during IME composition), the mouse's side buttons (DOM buttons 3 and 4, on release), and
  the palette's "Go back" / "Go forward". A side button pressed over an app's frame stays in that frame's document.
  Whether WKWebView delivers buttons 3 and 4 to the page has not been confirmed in the real app (Playwright cannot
  press them in WebKit); if it does not, the Tauri shell has to catch the native press (an `NSEvent` monitor for
  `otherMouseUp`, button number 3 or 4) and dispatch `new MouseEvent('mouseup', { button })` on the window, which the
  UI already handles.

## 6. Where settings live

- Shortcuts, notification policy, card collapse policy, approval banner policy and so on are **data** (the strategy table of the strategy pattern). A `settings` slice + store persistence.
- The policy judgement functions live in core (`shouldCollapseCard(tool, settings)`, `canApproveInBanner(detail, settings)`) and the UI only consumes the result. Changing a policy is a data change, not a component edit.

## 7. Linked machines (#82)

The hub lists another machine's sessions and projects with `machine` set (null for this computer) and their ids
qualified (`<machine>.<id>`, never parsed here). `machines` holds one `MachineInfo` per linked machine, replaced whole
by its `machine_status`.

- **Away is derived, not stored** (`isAway` in `@cc/core`), from one source: the machine's own row. A row is away when its
  machine's link is not `connected` (`machineAway`, which the machine badge's dashed border and the project tooltip
  read too, so the three agree, #1611). The row's own `unreachable` mark is **not** read: it says only that the hub
  answered one list from its mirror, a fact about that answer, and it outlives the outage it was written in whenever a
  list read lands after the machine's resync or fails (#1611). It still draws a tool mark as not asleep, but only while
  the machine is away (`isMirrored`). An away row stays listed and dimmed, and `wake` refuses it: waking would only
  fail at the hub. **A reconnect wakes nothing** (#2538), neither the reconnect recovery (`recoverAfterReconnect`) nor a
  machine's resync: a turn an update cut is continued by its host (#1618), and so is a session at rest whose background
  work the update's stop ended (#1902). A host that restarted for any other reason took that work with its processes, and
  its rows come back with no task running, so waking them would only start processes nobody asked for. A session at
  rest wakes when it is written to. A broadcast missed in the gap never comes again, so the reconnect reads again every
  list one keeps
  (`store/events/rereads.ts`: themes, settings, projects, consents, external apps, proposals), the same table the
  broadcasts' handler reads, and with it the two whose broadcasts carry the change itself (host requests, machines).
  Both ends of a host connection (this
  window's and a hub's link to a machine) number events with one cursor (`EventCursor` in `@cc/common`).
- **An away session is not working** (#1822, `unheard` in `@cc/protocol`): nothing says its turn still runs. The hub
  lists a mirrored `working` row as `idle`, and a `machine_status` that finds the machine away sets its rows the same
  way, so the mark, the folded counts and the inbox agree. The machine's resync brings the real state back.
- **`machine_resync {machineId}` runs a recovery scoped to that machine** (`recoverMachine`), not the global one:
  1. re-read `sessions.list` and `projects.list`, and replace **that machine's rows only**: a row of another machine or
     of this computer keeps its object (nothing re-renders, nothing the reducer derived is lost); a row the fresh list
     no longer has leaves (deleted there, or the machine was unlinked), with what it held cleared as
     `session_deleted` clears it (#163); a new one joins;
  2. re-read the history of every open conversation of that machine (the hub does not replay a remote's gap; the
     conversations are read again, as a host resync does for every one, #173). It wakes nothing (above).

  A resync is whole when both lists were read and neither came back marked `unreachable` for a machine that is up
  (the hub's call to it failed). Otherwise the machine is owed a read, taken at its next `machine_status` that finds it
  connected again (no timer: the hub's word is the trigger; a status that turns it connected is not that, its resync
  follows). The window's start-up lists, a reconnect to the hub and a project reorder can land after the machine's own
  resync and carry the mirror's rows; each reads again every connected machine whose rows still carry the mark
  (`machinesHoldingMirror`). A `machine_status` that comes while the start-up reads are out is kept over the machine
  list read at their start.
- **Per-machine questions carry the machine**: the new-session dialog's `agents.detect`, the model and capability
  lists of a session's menu, a remote session's "older CLI" line (`machineAgentVersions[machine]`, read when its header
  first needs it and again on its resync), `projects.add {path, machine}`, and `projects.create`/`projects.createPreview {name, parent?, machine}` (#515).

## Project panel membership (#604)

`projectPanels` in the UI workspace snapshot is an explicit ordered `panels` list per project.
A project without an entry starts empty. Sidebar dragging adds or reorders a session or app;
removing a panel takes it off the list. New sessions never join automatically. The available
session and app catalogs filter the list, so archived sessions cannot draw. Notification visibility
and pinned app overlays use the same membership as ProjectView.

Edits preserve unavailable saved ids. Reordering fills the available slots in the requested order
and keeps unavailable ids in their saved slots; adding appends one id, and removing takes only
that id off the list. An explicit `session_deleted` event removes that session's membership
and saves it; omission from a catalog or reconnect never does. Project apps have no explicit
removal event (`external_apps_changed` only requests rediscovery), so their remembered ids remain
until the person removes their panels. If an app returns, its panel draws in the preserved slot.

On restore, `panels` is read as saved; an entry without it (written before #604, older than
`MIN_SUPPORTED_VERSION`) reads as empty. The restore writes nothing over the snapshot.
