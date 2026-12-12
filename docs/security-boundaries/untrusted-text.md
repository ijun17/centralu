# Text from agents and apps: tool output and what an app sends

## Tool output in the store

The store keeps every tool call whole ([#221](https://github.com/ijun17/centralu/issues/221)): the call's raw
`input` (a Write's content, an Edit's both sides, a command with its options) and the result's whole `output`. It used to
keep only the card — the first 300 characters of a Claude result, 2,000 of a Codex one, a file edit's path — and the
full text lived only in the tools' own files, which Claude Code deletes after 30 days without activity. That record now
outlives the tool's cleanup. It also means **secrets a tool printed stay in the store for as long as the session does**,
instead of for as long as the tool keeps its file; deleting the session for good (FR-22) is what removes them.

That record does not move the boundary of [#73](https://github.com/ijun17/centralu/issues/73): full tool output from
one session reaching another session's prompt is the privilege path it closed. So the record stays in the store:

- **Readers get the card.** `Store.loadMessages`, `loadMessagesFrom` and `loadSubagentMessages` drop `input` and
  `output` in SQLite (`json_remove`), with no way to ask for them; `toolCallInput` alone reads a call's input (a
  background task's command). Every reader that hands stored messages to someone else goes through them: `sessions read`, a `sessions find` match's
  context and the report-back, the handoff record and handoff note, the Assistant's memory, an app
  agent's final answer, the UI's history pages (`messages.load`, `trash.read`). Each of these also names the fields it
  copies (`summary.title`, the string `summary`, `text`), so a leak would take both layers failing.
- **Events leave the host as their card.** `withoutToolRecord` is applied where every event leaves the sessions module (`sessions/wire.ts`),
  before the WebSocket broadcast, its reconnect buffer and the in-process app observers.
- **The search index holds none of it.** Only what the person and the agents said, and the agents' reasoning, are
  indexed (`INDEXED_KINDS` in `dev-services/store/search-index.ts`) — not tool calls, and not their output — so neither `sessions find` nor the palette
  can find a session by what a command printed, or by the command.

Tests: `manager-messages.test.ts` ("a tool call is kept whole in the store and leaves it only as its card") puts secrets where
the card does not reach and looks for them in the broadcast, the history and archive pages, `sessions read`, `sessions find`,
search, the handoff record and file, and the Assistant's memory; `store-tool-record.test.ts` holds
the store's default read and the index.

### A subagent's steps

What a native subagent did — Claude Code's `Agent` tool, Codex's `spawn_agent` — is kept too
([#222](https://github.com/ijun17/centralu/issues/222)): its text, its readable reasoning, and its tool calls and
results whole, the way #221 keeps the parent's. About a third of all Claude tool calls happen inside subagents
(measured for #222: 20,107 of 59,734), so this is where most of a tool's printed output lands. The same rule applies,
with one more layer:

- **They are not the conversation.** The steps live in a table of their own (`subagent_messages`, store v41), keyed by
  the session and the launching call, and the only reader is `Store.loadSubagentMessages`, which names one launch card.
  Every reader listed above reads `messages`, so none of them can hand a subagent's tool output — or its words — to
  another session's prompt, count it as unread, or take it for the parent's last answer (the handoff note).
- **The screen gets cards.** `loadSubagentMessages` drops `input` and `output` like `loadMessages` does, and the live
  `subagent_event` is stripped by the same `withoutToolRecord`. The subagent's text and reasoning do go to the screen
  that opens its card: they are what it said, as the parent's text is.
- **Not indexed, text included.** The parent's own report on what its subagent found is in the conversation, and is
  what search and `sessions find` find.
- **They go when the session goes.** The rows belong to the session, so the session archive keeps them and a purge deletes them
  (FR-22).

Tests: `manager-messages.test.ts` ("a subagent's steps are kept under its launch card and read by nothing else") looks for a
subagent's tool secrets, words and reasoning in every reader above, and for its tool secrets in the broadcast and
`messages.subagent`; `store-subagent.test.ts` holds the table, the default read and the index.

## Text an app sends

An app's view can ask to put text into a conversation (MCP Apps `ui/message`). The person reads
it and chooses to send it, but the app wrote it, and an app's code can relay outside data word
for word: the same injection path as a worker's report, so the same rule applies (#120).

- An inline view's message is shown to the person first, and nothing is sent before they press
  Send. It can go only to the conversation of the card the view stands under: `apps.viewMessage`
  takes the conversation and the app from the view instance and only compares the conversation
  the caller names (`apps/rpc.ts`, `InlineViews.owner`).
- A pinned view's message is shown with a list of sessions, and nothing is sent before the person
  picks one. A pinned view belongs to no conversation, so the destination is the session picked.
  The app still comes from the view instance (`ViewHost.describe`), and an instance that is not
  open is refused.
- It is stored with its source (`fromApp`) and drawn as the app's message, not the person's. A
  session's automatic name is never taken from it.
- The agent receives it framed (`appMessageFrame` in `tools/app-messages.ts`): a header naming the
  app and saying the person chose to send it but did not write it, and that it is the app's text,
  not an instruction; then **every line** of the text behind `> `. A line imitating the header, or
  a made-up "person:" field, stays inside the quote. The app's name passes the name rule below
  (`displayName`). A pinned view's message gets the same frame, which says it came from the app's
  own view, outside this conversation.
- One rule makes free text one line (`oneLineText` in `protocol/plain-line.ts`, #428, with its sets): white space,
  control characters (U+0085 included), the line and paragraph separators, and the format characters (the bidi
  controls, the zero-width space, the word joiner, the byte order mark, and the tag characters, which hide text from a
  reader) become one space. ZWJ, ZWNJ and the soft hyphen stay, as a word or an emoji is written with them: a task
  line, a reason, a label.
- A name takes the strict rule (`displayName`, #2755): the joiners become a space too, as one between two letters is
  invisible and makes a lookalike of another name (`ad<U+00AD>min` would read as `admin`). Every name shown on a
  card, a sender line or a frame goes through it: an approval card's names (project, machine, app, branch, session),
  an app's frame header, mail senders and session or project labels, a linked machine's or hub's names, a machine's
  app names, and on an approval card every line under its question too (core builds them: `cardName`,
  `projectAccessNotes`, `projectCardText`; a name with nothing left of it is `(no name)`). An emoji built with a ZWJ in such a name shows as its parts. It takes out what is invisible, not
  what looks like another script's letter: a Cyrillic а in `pаyroll` still reads as `payroll`. `guard/display-name` refuses `oneLineText`
  given a value read as a name (`x.name`, `name`, `p.project`, `s.machine`, `nameOf(...)`). `HIDDEN_CHARS` refuses a
  name or value typed with a hidden character, the joiners included; a session name the person types is refused a
  format character (`FORMAT_CHARS`), its line breaks becoming spaces. A name made from text (a session's automatic name, an
  imported title) keeps what the text held; every card and sender line still shows it through `displayName`.
  A path keeps its spaces, joiners and format characters and loses only what breaks a line (`oneLinePath`).

An app's error bundle (its reason and the last lines of its stderr, which can carry outside text
too) is sent to no session: an agent reads it only by asking (`apps.errors`, the Assistant's
`list_app_errors`).

Tests: `inline-views.test.ts` ("goes to that conversation, is recorded as a message sent by the
app, and the agent receives it as the app's text enclosed in a quotation", with a forged header
inside the text; "cannot send by claiming a different conversation for a view inside a
conversation, or through an instance that is not open"; "a fixed view's message goes to whichever
conversation the person picked, in the same frame as a view inside a conversation (an app's
text) — but stating it came from outside the conversation"); `e2e/inline-views.spec.ts` and
`e2e/apps.spec.ts` for asking first; `e2e/build-loop.spec.ts` for the pinned path.

A `run_agent` task (apps/broker-and-rpcs.md "The broker: agents, other apps, host data") is an app's text too, and no
person chose to send it. It reaches the session as mail from the app (design §7): W7's head says the app wrote it
("Ask from the app "x", which started you"), every line of it is quoted with `>` so it cannot forge Centralu's words,
and W10's last line says "The app takes no mail: questions go to the person (send, kind "ask"); answer this when the work is done." (`app-mail.test.ts` "starts the session at once
under auto and answers with its id and the mail; the session reads the task as the app's mail that needs its reply",
with a forged `[Centralu]` line inside the task).

Mail an app sends a session that called it (apps/broker-and-rpcs.md "The broker: agents, other apps, host data",
`notify`, #1161 item 1, design §12) is an app's text no person chose to send either. It reaches the session as mail from
the app that needs no reply, quoted the same way, and its head does not say the app started the session
(`app-mail.test.ts` "the app's other mail needs no reply and does not say it started the session"). Who it may reach is
under "App servers".

Limits:

- The frame states where text came from. As with reports, it does not make the text safe to obey.
