# Design system: the rules the screen is drawn by

What every screen of Centralu follows. The values are tokens in `packages/ui/src/styles/index.css`; how a theme sets them is [themes.md](themes.md), how a screen is judged is [usability.md](usability.md), and the words on screen are [ux-writing.md](ux-writing.md). The design gallery (`pnpm dev`, then `/design.html`) draws the tokens under any theme and an entry for each shared component (`<Name>.gallery.tsx` beside it); [design-system/catalog.md](design-system/catalog.md) is the same entries as text.

## 1. Color

- **Brightness says importance.** The inks rank `ink-signal` > `ink` > `ink-muted` > `ink-faint` on every surface ([themes.md](themes.md#the-urgency-order)). The chrome has no hue, so brightness is the one scale, and it reads in grayscale.
- **White is only for what waits on the person**: an approval, a question, a mail to answer, an error to look at. `ink-signal` never marks a hover, a selection or decoration, and no theme setting colors it.
- **A white edge says what kind of wait**: solid for an approval, a question or a mail to answer, dashed for an error or a stop to look at. An error outranks an approval, so with both the edge is dashed. Shape, not hue, tells the kind.
- **An approval has its own fill on the session mark** (`mark-waiting`, a token a theme sets), with its letter in `ink-signal`.
- **A star and background work are faint marks**: a star after the name, a dot on the session mark, both `ink-faint`, as neither asks anything of the person.
- **Dashed without white means it failed and nothing waits**: a failed tool call or background task is dashed in gray.
- **No other hues.** The only colors are the diff's green and red (inside a diff only), `danger` (the words for what is lost or failed to go through) with `--danger-fill` (the button that destroys), the focus ring and the selection, the terminal's ANSI palette, file-kind icons and Windows' close button under the pointer. `tooling/styles.test.ts` fails on any other chromatic hex.

Surfaces climb from the floor up: `surface-floor` (the conversation), `surface-side` (sidebar, top bar), `surface-raised` (what rests on the floor), `surface-selected` (a picked option), `surface-hover` (hover, pressed, the person's bubble).

## 2. Shape: the corner scale

Every corner is a step of the radius scale in `@theme`; Tailwind's own radii are cleared, so `rounded-<step>` names one of them. `sm` is a small mark in a line of text, `md` what is pressed, `lg` a container (a step rounder than what is in it), `field` an input, `bubble` what is said and what waits on the person, `full` a status.

- **A shape inside a bordered shape takes the outer corner less the border**, as a calc on the token at its call site.
- **Guard.** Outside `packages/ui/src/components/` and `styles/`, a corner written as a number fails the lint rule `guard/ui-radius-scale`. Its list of sites that stay (`tooling/guard-exceptions.js`) can only shrink. A new step goes into `@theme` with what takes it, not at a call site.

## 3. Borders and lines

- `line` is the hairline, which separates without drawing the eye; `line-strong` is a border that has to show (a focused field, an idle session mark, a table's cells in an answer).
- `line-chrome` is the window chrome's border; `line-panel`, `line-answering` and `line-bubble-mine` are the conversation's frames. Each is a color the theme sets ([themes.md](themes.md#the-lines)).
- A border, ring or divider is never a token at a part of its opacity (`tooling/styles.test.ts`).
- Borders are 1px. A session mark that says something is 2px, as a 1px change of ink is too small to read at its size.

## 4. Type

- **Centralu Sans** for what a person or a model says, controls, titles, a session's mark letter, a tool's name on its card, and Centralu's own words, also in the conversation, where they are sentences to the person and not log lines.
- **Centralu Code** (`font-mono`, at its place) for what a machine wrote: code, paths, commands, branches, ids, logs, terminals, Git's status letters. A tool card's title counts as a command. Shortcut keys take it too.
- **Figures** are in Centralu Sans with digits of one width (`.readout`), so counts, times and sizes line up. The class is for figures only: a word or a state takes none.
- **Only the type scale's sizes and weights.** An arbitrary size fails the lint rule `guard/ui-type-scale`; the whole screen scales by the root zoom ([themes.md](themes.md#text-size-fonts-and-line-height)).

## 5. Icons

- **SVG drawn in `currentColor`**: no emoji and no font glyph standing in for an icon (`components/icons.tsx`).
- **An icon in a line of text is the text's cap height and stands on its baseline** (`CAP_BOX`).
- **One size per place**: the top bar's icons share one size, and a row's are its text's height. The top bar's gear alone is larger (`TOP_BAR_GEAR`), in a button of the same size: its teeth are thin, so at the shared size it looks smaller than the usage rings beside it; at its own size its outer edge matches theirs.
- **One chevron for expand, everywhere** (`ChevronIcon`): pointing right when closed, turned when open.
- **An icon with no words is an `IconButton`**: its name is its tooltip and its accessible name, one string.

## 6. Capsules in the top bar

A capsule is the shared `Pill`.

- **An icon and a count; the words are in a tooltip.** The count is in the text font with tabular digits, its middle at the icon's middle.
- **In a narrow window the bar gives way in this order**: the peek, all usage donuts, the update capsule's words, then the gaps (`useGivingWay`). What gives way goes at once, as its place is taken, and fades in when it is back. The Inbox's icon and count, Settings and the window's buttons never leave; near the window's smallest width, a large text size can still leave too little room for them.
- **The inbox capsule** counts the rows of the Inbox above All mail, and the badge on Centralu's icon is the same number; its edge is by §1's white-edge rule. While an answer waits on the person the whole capsule takes the fill of a waiting session's mark (`mark-waiting`), with its icon and count in `ink-signal` and no glow, and hops (`cc-hop`, §9); only the capsule inside the button moves, so its press area never does.
- **The Inbox drops from the capsule and stays inside the window**; its list scrolls inside it, and with room the pane stands beside the list (§11, "The Inbox's list").
- **The peek**: the line of a row that just arrived in the Inbox is written out inside the capsule for a moment (`PEEK_MS`), then folds back into the count, only while the window is in front. A session that goes on by itself arrives without one.
- **The background work capsule** shows only while work runs and fades out when the last task ends.
- **Usage capsules**: one donut per tool; a linked machine's donuts sit in a capsule drawn by its outline, and a machine that is not connected is left out. A tool signed out has a dashed ring in `ink-signal`, never `danger`: it waits on the person, it did not fail.

## 7. The conversation

- **The conversation is a column at most `--container-conversation` wide, centered**: the rows, the waiting cards, the notes and the composer stop at it, and the pane's header, scroller and side panels keep the full width. Wide content scrolls inside the column.
- **The message box floats over the conversation** (`ComposerCard`), a card with a bubble's corners and a slight shadow, no line above it. The conversation runs to the panel's bottom edge and fades out there, behind the card (`useEdgeFade`). Its end has room as high as the card and what stands over it, so the last row always stops above them; at the end it follows while the card grows or shrinks, and a reader further up keeps their place. While a pointer is pressed in the conversation, what it pressed stays under it; the end is followed again on release. Only the card and the notes take the pointer; around them the conversation does. The Inbox's reply box floats over its mail in the same way (`MessageDock`).
- **Everything of the message to write is inside the card**: the reply strip, a drop's notice and the attachments over the text, and under it one row with the settings, the context gauge, Attach and Send or Stop: one height, one center line, the settings starting where the text does. The two buttons stand closer to each other than the rest of the row, as each brings its own padding: the distance seen from the gauge to the plus is the one from the plus to the paper plane. The gauge is its text over its bar, the bar as wide as the text. In a narrow panel the worktree's branch gives way first, then the word `Context`, then the model's name is cut; a button never is.
- **A note about the session** (it stopped, it sleeps, its computer is away) is a card of its own over the message box.
- **The person's bubble on the right, the agent's in a full-width bubble on the left**, both `rounded-bubble` with no tail. A message from another session, a mini app or a script is drawn as the agent's bubble under a source line, never dashed. One definition draws every bubble, in every conversation and mail (`components/bubble.ts`).
- **Messages that are not loaded yet are one quiet place where they belong** (`LoadLine`): above the oldest loaded one, between two loaded stretches, or in an empty conversation. It never has a button: near the view its messages load, and go on being asked for until they are there. While they load it draws two bars of `SkeletonLines`, in line with the agent's text. It says `Waiting for <computer>` while that computer is away, and from the third failure in a row that they could not be loaded and are tried again. It keeps one height in every state, its words one line, a longer reason cut with the whole of it as its tooltip, so nothing moves around it. Away from the view it is empty.
- **A mail to or from the person is a bubble in the conversation** (`ConversationMail`), whole from the start. The person's own mail stands on the right in the person's color, as wide as the person's messages. Every other mail and its choices take the whole row, as the agent's message does; so does the card of a report, under a mail and under a message alike. The Inbox draws the same widths. In the conversation a mail's head is one line inside the bubble; its choices stand under it and take a press only while the mail waits on the person. While it waits, the bubble has the white edge of a waiting card (§8), which fades once the answer is in and moves nothing. The card of a report a session's mail links stands between the bubble and the choices. The mail, its choices and its reply are one container with one small gap (`gap-2`); the row leaves the larger space after it (`pb-6`), as after a message of the person.
- **A mail is answered in the person's own words from the message box**, as in a chat app: the last row of its choices (`Write my own answer`), or its Reply button where it has none to pick, puts the box (`Composer`) into a reply. It is the same box with a strip on top (`ReplyStrip`) that says whom and what it answers, and closes it. A reply is only a state of the box: its one text, its files and the caret stay as the reply begins, changes its mail or closes, and it is empty once sent. The sent reply stands in the conversation at once, as a chat message does, read by the agent or not. Words that could not be sent come back to the box, or, once it holds something else, wait with their mail: a reply to it, here or in the Inbox, begins with them. A mail answered elsewhere meanwhile is said in the strip, and nothing is sent until the person closes it. Only a secret belongs to the mail and not to the box: it shows while the box answers that mail.
- **In the Inbox a mail with choices has no reply box** until `Write my own answer` is pressed; the box then stands under the mail with the strip and the caret, and closing it gives the row the focus back. While a mail has unsent words the pane stays with it, answered elsewhere or not: the other answer stands above the box, so the words can still be sent, as a note. A mail without choices has its box from the start. The Inbox keeps the words apart for each mail (`useReply`).
- **An answer and its question point to each other**: the person's answer has the question's first sentence on top (`AnsweredQuestion`), and a press goes to the question, loaded or not. Where its place is not known the sentence is plain text. Words of the person's own also stand as the picked row under the question's choices, three lines at most.
- **Any other mail stands in the run of thinking and tool calls around it** (below), and in an opened run it is its whole bubble at once, as wide as the agent's message, its choices too. The name in its head is cut only when the panel is too narrow, and the tooltip has it whole. A mail joins the conversation once it is read, so no row moves into or out of a run; one that could not be read within five seconds, or is no longer kept, is a line in the run, unless the Inbox shows it is the person's. A mail no other row stands beside is a run of its own, and the call that sent a mail leaves the conversation once the mail is there.
- **Centralu's lines between messages are hairline capsules** (`MarkLine`). The icon is the line's kind, taken from the event, never from its words. A failure is a dashed box instead. A tool's notice folds, and starts folded whoever it is for: only what is said, what waits on the person and images stand open.
- **Only what the agent said goes in the bubble.** Tool calls, reasoning, images, approvals and markers stand outside it, on the page: a card in the bubble reads as a box in a box. The card of a report it links stands under the last finished bubble that links it, also while the turn goes on.
- **Times** under the person's bubble and under the last bubble of an answer, as clock time; **day dividers** where a day begins, so no time carries a date.
- **A run of thinking and tool calls between two bubbles is one line**, opened in place by a press or a search hit. It counts what it holds: thoughts, tools, mails between agents, notices and approvals. It takes an approval once it is answered, and only the notices that tell of something over and ask nothing (`foldOf`): the agent's context is filling up, a background task stopped or failed, Centralu was updated, the agent restarted on a new version, the work went on after a compaction, without one or after a restart in the middle of one, and what an agent program says to Centralu alone, an outdated call or a sign-in refresh. Never folded, and each splits a run: anything waiting on the person, a mail to or from the person, every other marker, a mini app's inline view and an image the agent shows. What waits on the person must never be a press away.
- **What a working agent does is said once, at the end of the conversation** (`TurnState`): the running call by its card's name, never the command or path, otherwise what it waits for, and the time since the turn began. It stands on the run's line while that is folded, on a line of its own otherwise. The run's line is one line at every width: what it counts and the state are cut with an ellipsis, the time never is, so the conversation does not move when the words change. The steps of a plan are a list above it, or above the running run's line, folded or open, so that line stays where it was pressed. A stop the tool did not confirm takes the place of the state, whole, on that line of its own, and is read out once.
- **Send and Stop share one place in the message box** (`SendOrStop`): Stop for as long as the session works, whatever the box holds, and Send otherwise. The change moves nothing, and a click that starts less than half a second after it was drawn does nothing (`drawnWait`), so a click meant for one never does the other. Enter in the text sends at any time and never stops, and Stop leaves what is written in the box.
- **A tool card is one title row until opened**: the tool's name, then its command or path on one line, cut with an ellipsis, and its running dot or failed mark. A path in the project is a link that opens the file, not the card; the whole input and the output are inside. A Centralu or mini app call reads as what happened, never the signal, with what it was about under it and, when it failed, why. A search hit on a card opens it.
- **A scrollbar is drawn over the content and hidden at rest**: it shows on its own lane, while it is scrolled and while its thumb is dragged (`components/scrollShown.ts`, `e2e/scrollbars.spec.ts`).
- **Wide code and tables scroll only under the pointer or with focus inside**: in WebKit every box that can scroll is a composited layer that holds GPU memory.
- **The pinned message** holds the person's question at the top while its answer scrolls, in the bubble's shape.
- **A numbered list keeps its numbers wherever Markdown is drawn** (`core` `startNumberedLists`).
- **A table's cell breaks between words, and a short cell stays on one line** (`SHORT_CELL_CHARS`): what then does not fit scrolls sideways inside the table.
- **In a short grid or project panel the composer folds wholly below the panel's edge** and rises for a hand near it; the space under the conversation stays the card's full height, so nothing moves. It does not fold while a note with a button shows above it; a note without one comes down to the edge. While it is folded the pinned message is out of view and its row is in the stream.

## 8. Waiting cards: approval and question

Every card that waits on the person is drawn alike, by `WaitingCard`:

- `rounded-bubble`, on `surface-raised`, with a **white edge** all round at full strength (`bubbleLook`, which draws the edge of a waiting mail too).
- **The kind as a capsule** at the top left, in the signal ink, and a quiet line beside it that says what is blocked.
- The body: the command or question. A question's options are `rounded-field` and lit by a white edge when picked.
- **A plain footer** below a hairline: the answers as buttons with their keys.
- **One card, two places**: at the end of the conversation of the session that asks, and whole in the Inbox beside its row, where it can be answered as well. A proposal of the Assistant (`ProposalCard`) is one of them.

## 9. Motion

- **Every change on screen is animated**: a fold or unfold, something appearing or leaving, a switch of view, rows added or removed, in about 150–200ms. It never delays or blocks input, and what leaves stays in the DOM until its exit ends, so nothing blinks (`Fold`, `usePresence`).
- **The sidebar folds in 100ms**: a project and a session's children open and close faster than the rest, as the person folds them often while looking for a row (`Fold` `quick`). Reduced motion keeps its short fade.
- **A layer comes from where it opens and leaves the same way** (`cc-drop`, `cc-hang`, `cc-fade` and their `-out` classes in `index.css`).
- **An exit is decided during render**, not in an effect (`usePresence`), so a layer does not blink before its exit.
- **A line that changes its words changes in place** (`.cc-setup-swap`); a progress bar is a transition of its width.
- **A change of state is a short fade, never a jump**, and never holds a press.
- **A chip that leaves a row of chips gives back its width as it fades, and one that arrives takes it as it fades in** (`ChipPresence`), so the others slide rather than jump.
- **Only what is alive moves**: `breathe` for work in progress, `cc-spin` for a working button, the gust once when a response finishes.
- **One continuous attention motion**: the inbox capsule hops (`cc-hop`) while an answer waits on the person, and stops at the end of a hop, never mid-air. It is the only infinite motion that is not work in progress; a second one needs the owner's decision.
- **Reduced motion**: every animation is off or becomes a short fade; a layer still appears and leaves, without travel.

## 10. States

- **Hover**: a translucent `surface-hover` and the ink one step up, never white. A row of the sidebar takes its own fill (§11).
- **A button that destroys is a solid red fill with white text** (`Button variant="danger"`), a darker red under the pointer: the last press of a confirmation. **In a row of a list, a delete or revoke that does not ask first** is gray like the buttons beside it and takes that red fill under the pointer and on keyboard focus, in the same size and place (`variant="danger-quiet"`), so a long list is not a column of red. A button that only opens "are you sure?" stays gray (`ghost`, or framed) and takes no red or white under the pointer; so does one that sets aside something that is not lost, such as a theme file, which goes to the trash.
- **Pressed, open**: `surface-hover`, held while what it opened is open. A `ghost` button takes it from `aria-pressed`, so the look and what a screen reader hears are one.
- **Selected**: `surface-selected` and `ink`; a picked option in a waiting card adds the white edge.
- **Disabled**: `opacity-50` and no hover, one fade everywhere, held by the shared components.
- **Focus**: `:focus-visible`, an outline in `--color-focus`; it always shows and never looks like the signal.
- **Asleep**: not shown at all; only waking and a wake that failed are said ([ux-writing.md](ux-writing.md) 1.1).
- **Usage panel**: a tool with no limits says so in plain words, then its plan and local totals, with no bar and no "unavailable"; a read that failed says "Usage unavailable" and its reason.
- **Usage donut**: read (its fill on its track), unknown for now (a dashed ring: something to act on), or does not report usage (a thin solid faint ring with no fill, which does not read as 0%). The host's answer says which, never the tool's name.

## 11. Components

Screens are drawn with the shared components in `packages/ui/src/components/`, not with copied class strings: a copy drifts (padding, hover, disabled fade) and the next screen copies the drift.

| Need | Use |
|---|---|
| An icon with no words | `IconButton` (its label is the tooltip and the accessible name) |
| A tooltip, a key hint | `Tooltip`, `Kbd` (`primitives.tsx`; key names come from the platform port, never ⌘ written out) |
| Focus put back on what had it, when a layer closes | `useFocusReturn`, or `giveFocusBack` for one element (`focusReturn.ts`), never `focus()` by hand: a tooltip opens under the pointer or when the person moves the focus there, not for focus the app gives back. A button gets it back only if it held it as the layer opened, or opened the layer; otherwise the last text field does, but not on a touch screen, where it would open the keyboard |
| Where the keyboard goes when a pressed button goes away with what its pane shows (a note, an approval) | To the pane's scroller, or the pane: `useKeptFocus` (`keptFocus.ts`), once in the pane, never per button, and never into a text box, where a second Enter would send. The button stays focusable while its press is on its way (`aria-disabled`, not `disabled`) |
| A text or an address the person agrees to, in a box with a largest height | `BoundedText`: it fades at the edge where more follows. A box on another surface than the page's names it in `--edge-fade`, as `WaitingCard` does |
| A path or a file name | `pathText` (`format.ts`) for what is drawn: WebKit draws a Korean name stored as single letters in another font. The path that goes to the host stays as it came |
| A session's state as a dot | `StateDot` (`primitives.tsx`) |
| A dialog that asks | `Dialog`: one width, the title, the body and the buttons with no lines between them, Cancel then the action; its title is its accessible name, and a failure stands in the body. What is not a question (the image lightbox) is on `Modal`, which counts itself as an open layer so global keys know |
| A choice to tick | `CheckRow`; `danger` when ticking it destroys something: red only while ticked |
| A row to pick from a list (a past conversation, a branch, a command, a suggestion) | `OptionRow`: one height and corner, a light fill for the pointer and the selected fill for the pick (`selected`) and for the row the keys are on (`active`); `role="option"` in a listbox under a field. A row of the Inbox is `ListRow`, a tree's rows are their own |
| Words that fold or show what is under them | `Disclosure`, with a `Fold` under it |
| A layer's enter and exit | `usePresence` (`presence.ts`) with the `cc-drop` / `cc-fade` classes |
| A chip that arrives in or leaves a row | `ChipPresence` |
| A link to a page on the web | `WebLink`, its words naming the site |
| A layer hung off a button or a right-click | `Popover`: placed inside the window, on the side of the button with more room, and it enters and leaves from that side; one of controls or figures is a `dialog` with a `label`, which takes the keyboard when it opens and gives it back when it closes; `PopoverSurface` is its look alone. One opened from inside another layer or a dialog stands above it, and Escape closes it first. A layer placed in the window rather than off a button (a toast, a notice over the composer) is not one |
| A menu of actions | `Menu`, `MenuItem`, `MenuDivider`: a `Popover` with the menu role, moved through with the arrow keys. A dangerous item goes below a `MenuDivider`, apart from the everyday ones; a disabled item stays listed and its title says why |
| A card that rests on the floor (a form, a settings card, a note in the conversation) | `Surface`, `dim` while it is not available; its pressed part is a `SurfaceButton` when it holds another button. A card with a look of its own (a tool card's tint, a waiting card's signal edge) is not one |
| A card that waits on the person (an approval, a question, a program's request) | `WaitingCard` and `WaitingFooter`, drawn as §8 says |
| The answers of a card that asks for permission | `AnswerFooter` (`ApprovalCard.tsx`): the allow, named for what it does, then Deny, each a `Button` with `shape="answer"`: no frame, its key before the label |
| A panel at the right of the screen | `SidePanel` (`app/`): folding to its strip, its width by dragging and sliding over in a narrow window; the panel gives its header, its content and its own stored fold and width. One that comes or goes while its screen stays says so with `stands`, and its width runs from or to 0. One stands at a time, and ⌘⌥B folds the one on screen. |
| A session's row in a panel (the Assistant's sessions) | `panelRow` (`features/sidebar/layout.ts`), with the sidebar row's fills, `SessionMark`, and the state in words at the end (`standing`), which is cut only once the name is down to 4rem |
| A sidebar row that folds a group | Its chevron alone says it is folded: no count and no dot for what it hides |
| A tooltip, or a list with a look of its own, placed under its anchor | `useAnchoredPlacement` (`anchored.ts`), closed by `useDismiss` |
| "Are you sure?" in place | `InlineConfirm` (the question, Cancel, then the action, disabled while busy; `danger` when it destroys) |
| A tool's setup (install, sign in, the terminal hint) | `ToolSetupLine` (`features/tools/`), one piece wherever a tool is set up; a tool with more than one way to sign in opens them as a `Menu` from **Sign in**, and one way starts at once; a tool that works without a sign-in keeps its line to the first screen's card; a button that halts work in progress reads **Stop**, never Cancel, which belongs to the dialog |
| A bar for work with a known end | `ProgressBar` |
| A list that failed to load | `LoadFailed` (what could not be read, why, Retry), never an empty list |
| A row of a list the person moves through with keys (the Inbox's) | `ListRow`: the row is one button, the row the keys are on is filled, and its content wraps on a narrow width (§6). `trailing` holds the row's own actions, `below` what stands under it, `compact` takes less height for a long list of two-line rows, and `current` marks the page the person is on. The sidebar's rows are drawn their own way |
| The header of a screen or a panel | `h-header`, or `min-h-header` where it may wrap: the height of the app's own bar without its edge lines. A header counts its border in it, so headers side by side end on one line. A header inside a panel, and a dialog's, keeps its own height |
| A row of the sidebar (a menu entry, a project, a session, an app) | `menuRow`, `projectRow` or `groupRow` (`features/sidebar/layout.ts`): text and space, no frame and no fill of its own. **Only the place on screen has a fill**, `surface-selected` with full ink, and so has a name being edited; a place with no row in sight is marked on the row that folds it or on its project. The row under the pointer takes half of that fill, so it stays between the sidebar's surface and the fill in every theme. A project is told apart by its name's ink and the space under its open rows, which folds with them, so opening a project moves nothing above its sessions. A session's mark stands under its project's name, a level by its indent alone, and its box starts at its mark. What a row holds stands side by side (the name with its marks, the fold arrow, the dots), never one over another: a name gives way first, and in a narrow sidebar a level's step does too. The search field is the one row with a fill at rest, and its shortcut is plain text, not a `Kbd` |
| The sidebar drawn by a layout file | The file says what is shown, its order, sizes, colors and motion (`LAYOUT_GUIDE`, `packages/protocol/src/sidebar-layout/`); `features/sidebar/drawn/` gives every row its behavior: opening, dragging, renaming, folding, menus, keys and names for a screen reader. A new mark, menu entry or state of a row goes into the part both sidebars draw (`SessionBadges`, `ProjectMarks`, `AppHint`), so a file written before it shows it. The layout `centralu` is this sidebar's own look: a change of the one changes the other. Motion plays on what is drawn once and on the row on screen |
| A list or a pane with nothing to show | `EmptyState`: `pane` for an empty pane (the title, a fainter hint, the action that fills it), `line` for a quiet line inside a list; the words say there is none and how to get some ([ux-writing.md](ux-writing.md) §1.6) |
| A hub's merged list that a linked machine could not add to | `Unreached`, folding in and out under the list |
| Still loading | `SkeletonLines`, `ChatSkeleton` |
| A scroller with its bar over the content | `OverlayScrollbar` |
| Time since | `RelativeAge` |
| A shell's banner line | `ShellBanner` |
| The window's drag handle | `DragRegion` |
| A resizable lane | `ResizeHandle` |
| A grid span picker | `SpanButton` (`SpanPicker.tsx`) |
| A command's log, a terminal | `CommandLogView`, `xterm.ts` with `terminalTheme.ts` |
| The icon that stands for one mini app | `MiniappIcon` (the image its manifest names, or the generic icon); in the sidebar `MiniappMark`: a place as wide as a session's mark, so names stay in line, and in it either of the two at 14 px, smaller than the frame around a session's letter because a filled picture weighs more |
| An icon beside words or inside an `IconButton` | `ReportIcon`, `SidebarIcon`, `GridIcon` and the others in `icons.tsx` |
| A text button | `Button`: one brightness for every frame, `ghost` for one with no frame, and `primary`, a step brighter on a fill, only for the action a dialog is for; `choice` for an option a question offers; `aria-pressed` for one that stays on, which reads as a picked `Segmented` option; `busy` with `busyText` while it works; `shape="pill"` for the capsule action of a waiting row (Allow, Deny, Open, Continue, Done) or a question's Answer, `shape="answer"` for an answer of a card that asks for permission, the Assistant's proposals included; its key (`keyHint`) before the label |
| One of several, shown at once | `Segmented` (a radio group: one Tab stop, the arrow keys pick); `layout="wrap"` when the options can be wider than the dialog, so the row breaks between whole options, never inside one. `joined`, one small frame around the options, is for a switch in a section's heading that changes what the section shows (Usage); a choice in a form or a setting stands apart. In the handoff the picked tool on opening is the session's own, or the other when the session cannot respond, and no option says "(current)" |
| A setting picked along a range | `SettingSlider` (`features/settings/`): one width, its value beside it |
| A setting that is on or off | `Switch`; in Settings through `SettingToggle`, laid out with `SettingsLayout.tsx` |
| A name with a fainter text beside it | `NameAndNote`: the name stays whole and the note gives way first, to nothing. With `anyLength`, for a name a person or a mini app wrote, the name is cut first. Two `truncate` texts written side by side in one row fail `guard/name-and-note` |
| A capsule | `Pill`: `size="bar"` in the top bar, `"label"` for a waiting card's kind, `"line"` for a line of the conversation between two rules (the one size whose words wrap) |
| A fact about a thing on its card or row (a linked computer runs as an administrator) | One line for each. A lasting property is a mark beside the name, a `Pill` of size `label`; what does not fit in a line stands behind the mark `Details`. The tooltip says why and the way out, opens by pointer and keyboard, and is the mark's accessible description (`WhyMark`). A step the person has to take now is never only in the tooltip |
| A line of the conversation between messages | `MarkLine`: the two rules and the line's capsule, or a dashed box for a failure; with `folded`, the capsule opens what it explains as a `Fold` |
| A small uppercase label | `Badge` |
| A framed text field | `TextInput`, or `TextField` with its label, hint and problem |
| A message to write that is not the session's composer (a reply, a first question to the Assistant) | `TextComposer` (`features/session/`): the composer's card, the text and Send; with `files`, the files it takes by paste, drop or the plus button, shown above the text as in the composer (`FileAttach.tsx`, `AttachButton`); with `secrets` (a reply to a session), the plus button opens a menu, `Attach file` and `Secret`, whose row (`SecretEntryRow`) stands above the text and stays one line high whatever its value holds. A secret is shown by its key icon and name alone (`SecretMark`), among the files before sending and under the mail after. A reply in a conversation is a state of the composer, not one of these |
| Anything that waits on the person, in the Inbox | A row that reads as mail, two lines at most (`WaitingMailRow`): a mail to answer, or a line Centralu writes for a session, a proposal or a new mini app (`inboxLine`). Its pane (`MailView`) shows the whole mail or line with its choices. What can be done with it stands once, at the right of the pane's header (`CompactHeader`), Open last so it never moves; in a narrow window the name gives way to it |
| The Inbox's list | One list in two groups, Needs your answer then To check, newest first, then all mail folded; the pane beside it shows only what the cursor's row waits on, never a session's conversation |
| A row of All mail | One per reply chain, two lines (`MailRow`, a `compact` `ListRow`): what the chain's first mail asked and the time of its latest mail; then, smaller and fainter, the other party's name, the latest text (`You: ` before the person's own; nothing when the chain has one mail) and `Waiting on you` or `Needs a reply`. An unread row has its dot under the group's fold arrow, and a heavier, brighter first line |
| Who has the work, and their state | On a mail row, the party's name, with a `StateDot` only when its session waits on the person or stopped (`PartyName.tsx`); that it works is not news there |
| Which question the reply box answers | `AnsweringPicker`, drawn only with more than one question open |
| The answers a mailed question offers | `ChoiceList`, numbered rows of `Button variant="choice"` that do not read as more of the message; with `ownRow`, a last row with a pencil and no number or frame, as it answers nothing by itself; with `ownWords`, the person's own words as the picked row |
| A conversation, on its own screen, or a piece of one inside another | `SessionPane`: the focus view, a grid panel and the project screen draw one. Another screen draws a conversation's pieces only through the session feature's own components (`LastAnswer`, `CompactHeader`, `ReplyBox`), never the stream, its rows or the composer (dependency rule `inbox-draws-conversations-through-session-components`). A reply in `ReplyBox` goes to the mail, its files named by their paths in the text, never to the session as a turn |
| The Inbox's panel, its list and the pane beside it | `InboxPanel`, with `InboxHeader` and `InboxPane`: `layout` `wide`, `narrow` or `covered` (the pane over the list); the list, not the conversation, sizes the panel (§6) |

**The guard.** The lint rule `guard/hand-made-looks` fails when a screen outside `components/` writes a `<button>`, `<input>`, `<textarea>`, `<select>` or a dialog role of its own, or draws a small caps label, a capsule, a menu, a popover or a card surface by hand, naming the component to use. Its list (`tooling/guard-exceptions.js`) holds the controls whose look is their own, each with its reason; it can only shrink.

## Changing this

A new look starts as a token or a component, and this document changes in the same pull request. A rule here that the screen no longer follows is a bug in one of the two.
