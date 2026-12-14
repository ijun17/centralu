# Mail kinds: ask, answer and note (#2689)

Every mail has a kind, and only an answer ends an ask. This plan replaces the "needs reply" mark as the agent sees it
([mailbox.md](mailbox.md) §5, §10) and the reply that settled whatever it replied to. The owner accepted it on
2026-12-11 with every default below. A `path:line` citation is a line of `main` before this change (538b547f1), where
the design was read; paths are under `packages/agent-host/src/` unless another package is named.

## Decisions in force

1. **The word for a task or question is `"ask"`**: three letters for both; `"request"` costs about 20 resident
   characters.
2. **The person's side** (§4): a mail to the person is drawn open where it was sent; an open ask is a card at the foot
   of its session's conversation in every view, with its own field; the Inbox pane's composer is the session's; no
   history line after an answer. The window part comes after the owner sees a layout mockup; the host part is built.
3. **The reminder clock** stays 5 / 20 / 20 minutes, now counted over a session's real rest in all (§3.1). A directing
   session woken every few minutes now reaches "marked handled" on a worker's question after about 45 minutes of rest
   in all, which it never did before; lengthening the second and third is the lever if that is too soon.
4. **A message from the person unshields the task** (§3.2 b), slash commands and Continue aside, even while the card is
   open, and that reminder names the card. The other choice, the pause holding until the card closes, leaves a task
   nothing ever reminds when the agent forgets to close the card.
5. Agent-facing wording outside §1 (the caller's own mail and a third party's mail as read, an app's heads, the list
   of several mails, a handoff's result, the remaining "reply" words, argument descriptions): as built; each sits where
   its text already lives, so a change of word is one line.

6. **After the deep review** (orchestrator's rulings): a reply from a peer without `mailKinds` answers only the mail
   it names, never an ask above it (§5); the copy side's receipt merge (the second one-line fix under "Receipts", §5)
   is not built, as no case needs it: a late answer ends a `done` row on both sides as it is written.

Design defaults, one line each:

- A note under a note wakes, and the rest total is in memory.
- An ask or note to an app is refused: an app takes no turn, so the ask could never be answered.
- A late answer counts as the answer for any ask marked handled: a result that exists should reach the one who asked.
- The person's reply to a note is a note: the agent is woken either way.
- Only the answerer's own asks are withdrawn with an answered ask, and never past another ask it still owes.
- A question is not paused by its reader's new conversations to agents; a task is.
- No duplicate check; Markdown is one fixed sentence in the result; `read` keeps its form.
- Nothing is put in front of the person's own message: its stamp, Stop and slash commands stay as they are.

## 0. The design in six sentences

1. Every mail has a `kind`. `"ask"`: its reader must answer it. `"answer"`: the caller's answer or result to an ask it
   got. `"note"`: nobody owes anything.
2. `kind` is required on `send` (`"ask" | "note"`) and on `reply` (`"answer" | "ask" | "note"`). `needsReply` leaves the
   tool; the wire and the store keep it.
3. Only an answer or `handled` ends an ask. An ask or a note never ends anything.
4. An answer goes to the first ask the caller was sent, from `mailId` up the reply chain. If that ask still waits (or was
   marked handled), the answer ends it. Otherwise it is delivered as a note and the result says so.
5. A wrong answer is told to both sides at once (the result names the ask it ended; the reader's frame says "It ends
   your …"), and the requester undoes it with one call (a `reply` of kind `"ask"`).
6. A debt is set aside from reminders only while its reader waits on an ask it sent *under* that debt, on the person
   (until the person next writes to it), or, for a task, on a new conversation with another agent.

## 1. The agent-facing surface

Five actions, as today (tools/mail-tool.ts:93-191). `find`, `read` and `handled` keep their code; only words change.

| Action | Arguments | |
|---|---|---|
| `send` | `to, kind, text, choices?` | kind `"ask" \| "note"`; a new conversation |
| `reply` | `mailId, kind, text?, choice?, choices?` | kind `"answer" \| "ask" \| "note"`; to the other side of that mail |
| `find`, `read`, `handled` | unchanged | |

### 1.1 Description (layer 2, resident): 603 characters

```
Use this for every message between agents, and to the person. Every mail has a kind. "ask": its reader must answer it. "answer": your answer or result to an ask you got. "note": nobody owes anything.
Actions:
- find: mail, sent and received.
- read: one mail, with what it answers and its replies.
- send {to, kind, text}: a new ask or note to "person", "assistant" (for what you cannot do yourself), "parent" or a session id.
- reply {mailId, kind}: an answer, ask or note to that mail.
- handled {mailId}: a mail you got that needs nothing from you, or one you sent that no longer needs an answer.
```

**The line-by-line trim (owner 12-12, #2749 item 5).** The description was 1,095 characters. Each line was run against a
real model with and without it (docs/tool-cost.md "Budgets"), and none of these made a difference there, so each went
to the layer that is already before the mistake. The reminder tells a reader that rests ("is reminded if it rests"). A
note or ask sent to an ask still owed says so in its result ("only this or handled ends it"). "Do not mail only to
acknowledge…" moved into the ask and answer frames (§1.5), which are read just before such a mail. "To see how another
session's work is going…" moved into the result of an ask sent to a session the sender can read (§1.3) and of a start. The two "With no
args" sentences moved to help (§1.2). The handled result says the sender is told. "A question back is an ask" made no
difference (2/8 with it, 2/8 without); the ask frame and help say it at the reply. Optional argument names left the
action lines (#2678); help lists them.

### 1.2 Help (layer 3)

- `find` detail: `With no args: your unread mail and mail waiting for your answer.`
- `read` detail: `With no mailId: your unread mail.`
- `send` detail (222): `kind is required. "ask": a task or question its reader must answer; add choices to offer answers to pick from. "note": it needs no answer. To the person, write Markdown: the question first, then short paragraphs or a list.`
- `reply` detail (296): `kind is required. "answer": your answer or result; it ends the ask you owe at mailId or nearest above it. On an ask with choices give choice (its number), or text to answer in words. "ask": the other side must answer it; what you owe stays yours. "note": more to say; nobody owes anything for it.`
- `kind` is a zod enum per action, so a missing or unknown kind is answered with that action's usage (action-tool.ts:152-156). `choice`: integer from 1.

### 1.3 Results (layer 4)

| Call | Result | Chars |
|---|---|---:|
| `send` ask | `Sent to "w1" (9f8e7d6c) as m_01T. You are woken when it answers; meanwhile do other work or end your turn.` (today's, tools/mail-tool.ts:161) | 106 |
| `send` or `reply` note | `Sent to "w1" (9f8e7d6c) as m_01N, a note. It needs no answer.` | 61 |
| `reply` ask | `Asked "orch" (a1b2c3d4) as m_01Q. You are woken when it answers; meanwhile do other work or end your turn.` | 106 |
| `reply` answer that ended an ask | `Answered m_01T "Fix the flaky inbox test" from "orch" (a1b2c3d4) as m_01R: it no longer waits on you.` | 101 |
| `reply` answer with no waiting ask to end (here, or as the other computer said: §5) | `Sent to "orch" (a1b2c3d4) as m_01R, a note: nothing there waited for your answer.` | 81 |

Added sentences:

| When | Added | Chars |
|---|---|---:|
| **still-owes**: after a note, or an answer of either outcome, the caller still owes the other side an ask in this conversation | ` m_01F "Add a test?" still waits for your answer.` | 49 |
| after `reply` ask, when the caller owes an ask above it | ` m_01T stays yours to answer; no reminder of it comes while this waits.` | 71 |
| after an answer that ended an ask, when the caller's own asks under it were withdrawn (§2.2 rule 3) | ` Withdrawn with it: your m_01Q "Which branch?".` | 47 |
| `send` (either kind) to a party the caller owes an ask | ` You still owe it the answer to m_01T "Fix the flaky inbox test": the result goes there as mail(action="reply", args={mailId: "m_01T", kind: "answer", text: "…"}), a question about it with kind: "ask".` | 201 |
| `send` or `reply` to the person | ` The person reads it as Markdown.` | 33 |
| `send` ask to a session the sender can read (not the Assistant, not a hub's session from a machine; #2749 item 5) | ` To see how it is going without interrupting it: sessions(action="read", args={sessionId: "9f8e7d6c"}).` | 103 |
| an ask to the person | ` If they answer in the conversation instead of on its card, close it: mail(action="handled", args={mailId: "m_01P"}).` | 117 |

"Still owes" is one helper over `owedBy` (dev-services/store/mail-replies.ts:62-64), filtered to the other side and the
conversation. The last sentence is a constant; the reminder repeats it when it matters (§1.5).

`read` and `find` keep today's form (tools/mail-tool.ts:135-139) with the state words `needs your answer`,
`you answered it`, `waits for its answer`, `answered`, `handled` (tools/mail-reading.ts:33-45, words only).

### 1.4 Refusals: four

| When | Text | Chars |
|---|---|---:|
| `choices` with a kind other than ask | `Not sent: choices are answers to pick from, so they go with kind: "ask".` | 72 |
| `choice` with a kind other than answer | `Not sent: choice picks from the ask you answer, so it goes with kind: "answer".` | 79 |
| no text (and, on an answer, no choice) | `Not sent: give text (an answer may give choice instead).` | 56 |
| `reply` ask or note whose other side is an app | `Not sent: the app takes no mail, so only an answer goes to it. To ask something first, ask the person: mail(action="send", args={to: "person", kind: "ask", text: "…"}).` | 168 |

Kept from today: `no_choices` and `choice_needed` (tools/mail-texts.ts:81-84), and every refusal about parties and
reach (:75-107). Removed: `choice_zero_text` (:85-86) and the "0. None of these" line (tools/mail-reading.ts:108).

### 1.5 Text Centralu inserts (layer 5): four frames, one head builder

Head, one function (`headOf`, tools/mail-reading.ts). Shortened by the owner on 2026-12-13 (#2842): the frames ride in every request
until a compaction, so a word the tool's description or help already says is not repeated in them; measured over one orchestrator
day, 62 frames went from 21,279 to about 13,200 characters.
`[Centralu] <Ask|Answer|Note> from <who>[, in reply to <id> "<first line>" | to your <id> "<first line>"]. [<needs>] Id: <id>`

- `<who>`: `agent "<name>" (<id>)` for a session (the kind of sender, one word before the name), `the person`, `the app "<app>"`;
  the starter's ask: `your starter "<name>" (<id>), at the person's request` (#2777: the child takes it as its own work); an app's
  task: `the app "<app>", which started you`.
- `<needs>`: for an ask still owed, `Needs your answer.`; **for an ask already settled, today's settled words**
  (`settledWords`), and then neither choices nor an answer line follow; for an answer, `Needs no reply.` (kept: the thanks after an
  answer, #2749 row D6, was measured with it); for a note, nothing (its kind says nobody owes anything).
- **The kind is read from the store, never from `reply_to`**: an ask has `needs_reply`; an answer is a mail some
  recipient row names in `answer_id`; anything else is a note.

Frames:

- **Ask.** `[Centralu] Ask from agent "orch" (a1b2c3d4). Needs your answer. Id: m_01T`, the body quoted, then:
  `Reply with kind "answer" when you have the result; nothing before it unless you need something (a question first: kind "ask"). Back what you say with evidence.`
  The call itself is the tool's to give (its description and help). With choices the list is headed
  `Choices (answer with choice: <number>, or in words):`. A withdrawn one reads:
  `[Centralu] Ask from agent "w1" (9f8e7d6c), in reply to m_01T "Fix the flaky inbox test". Its sender withdrew it; it needs no answer. Id: m_01Q`.
  An app's task ends: `The app takes no mail: questions go to the person (send, kind "ask"); answer this when the work is done.`
- **Answer.** `[Centralu] Answer from agent "w1" (9f8e7d6c) to your m_01T "Fix the flaky inbox test". Needs no reply. Id: m_01R`,
  the body, `It picks choice 1: "…".` when it picked, and a line only when it carries a fact: `It picks none of your choices.`
  when the ask offered choices and it picked none, and **when the reader still owes that sender an ask in the conversation**
  `You still owe "orch" (a1b2c3d4) the answer to m_01T "Fix the flaky inbox test".`
- **Note.** `[Centralu] Note from agent "orch" (a1b2c3d4), in reply to m_01T "Fix the flaky inbox test". Id: m_01N`. No call under it.
- **Reminder** (replaces tools/mail-texts.ts:45-49). Head (48): `[Centralu] Notice: You rested without answering:`; per
  owed ask (132): `- m_01T from "orch" (a1b2c3d4): "Fix the flaky inbox test" → mail(action="reply", args={mailId: "m_01T", kind: "answer", text: "…"})`;
  foot (128): `A question first: the same call with kind: "ask". If one needs nothing from you: mail(action="handled", args={mailId: "m_01T"}).`
  **When the reader has open asks to the person**, one more sentence per ask (173):
  ` You also have an open ask to the person, m_01P "Target main or dev?": if they answered it in the conversation, close it with mail(action="handled", args={mailId: "m_01P"}).`
  It names every open ask the reader sent to the person, also one sent before the reminded debt arrived: the reader's
  open asks with no `since` cutoff, filtered to the person.
- Several mails in one delivery: `[Centralu] 3 mails; read them before you act:`, then a line per mail naming its kind.
- Notices keep their words without `Needs no reply.`: a notice never needs one (agent-interface.md layer 5).

## 2. The state model

### 2.1 Facts: nothing added

| Fact | Meaning |
|---|---|
| `mail.needs_reply` | 1 for an ask: its reader must answer it. Set once, never changed |
| `mail.reply_to` | the mail it was said to. An answer's `reply_to` is the ask it ended |
| `mail_recipients.settled`, `answer_id` | how that reader's debt ended, and by which mail |

**Owed** = a mail with `needs_reply` whose reader's row has `settled IS NULL` and `answer_id IS NULL`: today's `owedBy`
(dev-services/store/mail-replies.ts:62-64).

### 2.2 The rules

1. **Answer.** `reply` first checks the caller sent or was sent `mailId` (`own`, mail/mailbox.ts:284-288). From
   `mailId`, walk `reply_to` upward to the **first** ask the caller has a recipient row for. With `choice` and no text,
   the text is that ask's choice in words, set here, before anything is stored or sent across; no such ask or
   no such choice is today's `no_choices` or `choice_needed` refusal.
   - Its row is owed, or `done`: it becomes `answered` with `answer_id`; the answer is stored with `reply_to` = that
     ask. One store method beside `settle` (dev-services/store/mail-replies.ts:13-22) whose condition is
     `(settled IS NULL AND answer_id IS NULL) OR settled = 'done'`, the same "owed" `owedBy` and `handled` read
     (mail-replies.ts:63, mail/mailbox.ts:241).
   - Anything else (`answered`, `withdrawn`, or no such ask): stored as a note under `mailId`; the result says "a note:
     nothing there waited for your answer", plus still-owes.
2. **Ask and note** are stored with `reply_to = mailId`, `needs_reply` 1 or 0, and settle nothing. Today's two settling
   lines (mail/mailbox.ts:144-145) go.
3. **The answerer's own questions about it end with it.** When an answer ended ask M, the answerer's own open asks under
   M are withdrawn and named in the result. "Under M": walking up `reply_to` from the ask reaches M **without first
   meeting another ask the answerer still owes**, so a question about a still-open follow-up is kept. It is the
   sender's own withdrawal (what `handled` does, mail/mailbox.ts:233-238), made on the answerer's host once the answer
   is known to have ended M, whether M's sender is here or on another computer; a withdrawal crosses a link as any
   sender's does (the recipient side takes exactly that, dev-services/store/mail-moves.ts:53-55).
4. `handled` is unchanged (mail/mailbox.ts:229-246).
5. Unchanged: two reminders unanswered → `done` (mail/owed-replies.ts:60-68); the reader fails, hits its limit, is
   archived or deleted → `done`; stopped by the person or its parent → still owed (:76-95); the sender archived with no
   heir → `withdrawn` (:98-108); retention.
6. `choices` only on an ask; `choice` only on an answer and only a number the ask the walk stopped at offers
   (`pickedChoice`, mail/rules.ts:114-124, without its 0 branch, `choice` optional). An ask with choices answered in
   words is answered.
7. **Apps read only answers.** `appAnswers` (mail/mail-reads.ts:109-118) says `answered` only when a recipient row has
   `answer_id`, and lists the mails those rows name; today any reply does (:113). An ask or a note to an app is refused
   (§1.4), since an app takes no delivery (mail/mailbox.ts:213-215, :221).
8. **The person** needs no kind: `PersonMail.answer` (mail/person.ts:82-96) sends an answer when the person owes that
   mail and a note otherwise.

## 3. Reminders

### 3.1 The clock: cumulative real rest, in memory

Today a reminder is due when one unbroken rest reaches the threshold (mail/reminders.ts:52-58), so a session woken more
often than every 5 minutes is never reminded.

New: `restedAt` and `rested()` stay as they are (mail/reminders.ts:22, :42-44; mail/host-mail.ts:245). A second map
holds each session's rest total. At each 60 s sweep (mail/delivery.ts:78, :155-167), for a session at rest
(mail/reminders.ts:49-51) with an unpaused debt, the total grows by
`max(0, min(now − previousSweep, now − restSince, sweepEveryMs))`: only rest that really passed since the turn ended,
never more than one sweep, so a short pause between long turns counts as itself and a machine's sleep counts as one
sweep. The total replaces `now − restSince` in the comparisons (:55, :58), is set to 0 when a reminder is given (:64),
and is dropped when nothing unpaused is owed. **A debt never reminded is not named before it has itself been with its
reader for the first interval** (`now − deliveredAt ≥ REMINDER_MS.first`), so a total earned on an older debt cannot
remind of a fresh one. Thresholds unchanged (:12): 5 minutes, then 20, then 20 and the ask is marked handled and its
sender told. The reminder count is in the store (`reminded`, dev-services/store/mail-replies.ts:57-59); a host restart
loses only the running total.

### 3.2 The pause

Today any ask the reader sent after it got M pauses M, and the query looks at only the newest one (`limit: 1`,
mail/owed-replies.ts:41; newest first, dev-services/store/mail-messages.ts:154). New: the `limit` goes, and M is set
aside only while its reader has an open ask q, sent after M reached it (today's `since`), that is one of:

- **(a) under M** (q's `reply_to` chain reaches M): a question about M;
- **(b) to the person** (`isPerson`, kernel/address.ts:36-40; a new conversation or a reply alike), and the person has
  not written to the reader since q;
- **(c) a new conversation to another agent, when M is itself a task** (M starts a conversation): work delegated
  for M. The person is not "another agent", so (c) never keeps a pause that (b) ended.

M is also set aside while **its reader said it answers later** (#2896, owner 2026-12-14): `reply` with kind `"note"` and
`later` (minutes, 1 to 1440) on an ask the caller owes, at `mailId` or above it. The note is written under that ask with
`facts.later` (the time, and the clock as the reader's host reads it, `HH:MM`), and the ask's `reminded` is set to 1, so
no reminder comes and it is not marked handled until then. After the time the ask is reminded once, after 20 minutes of
rest as any second reminder, naming the time it was expected, and is marked handled 20 minutes of rest after that. A
new `later` note renews the mark, the newest one counting even when it is earlier (no cap). The asker reads "Answers later, by about HH:MM." in the note's head and ", answers later by about HH:MM" in its
own mail's state; across machines the time crosses as `later` on `hub.mail` / `host.mail` (an addition; an older peer
drops it and shows the note only). The person's Inbox shows no mark (owner, C3).

M is also set aside while **its asker's computer is away** (#2891, owner 2026-12-14; `MailAcross.away`, read in
`MailReminders.sweep`): no reminder, no rest counted and no "did not answer", since an answer could not be sent there.
Reminders and that judgment run only on the reader's host, so this one rule covers both. When the computer is back the
clock starts again from nothing. Limits: a machine knows only whether its hub is away, not the hub's other machines,
so an ask from a sibling machine that is away while the hub is up is not set aside; a short reconnect a sweep happens to
see counts as an absence; and the rest total is the reader's, so a reader that keeps owing an unpaused ask carries it
over to an ask that comes back from a pause.

About 14 lines in `unanswered()` (mail/owed-replies.ts:37-44).

"The person has written to the reader since q" is one new store read beside `newestPersonMessage`
(dev-services/store/messages.ts:290-301), with the same `byPerson` conditions plus `ts > q.created_at`, and in the SQL
itself not a slash command (`ltrim(text) NOT LIKE '/%'`, so leading spaces do not hide one) and not the fixed Continue words (`CONTINUE_WORDS`,
sessions/session-events.ts:458), so `/compact`, `/usage`, `/goal` or a press of Continue does not count, and a later
one does not hide an earlier real message.

What each clause is for:
- (a) alone removes the r4 deadlock (scenario 7): pause edges follow increasing time and point under the debt.
- (b)'s bound is what makes the forgetful case loud: once the person has written to the session, the ask to the person
  stops shielding the task, the task's ordinary reminder fires, and that reminder names the open ask to the person
  (§1.5). While the person is simply away the pause holds, which is right: the agent can do nothing, and "did not
  answer" would be false.
- (c) keeps today's rule for a worker that delegates its task to a child, and no longer lets an orchestrator's new
  tasks shield a worker's **question** from reminders.

### 3.3 When telling stops

When the ask ends, while it is paused, and while the reader is stopped by the person or its parent
(mail/reminders.ts:51). Every mail wakes its reader, as today; delivery, the stop rule (mail/delivery.ts:213-215) and
the `waiting` hook (mail/host-mail.ts:242) do not change.

## 4. The person's side

- **Noticing.** Waiting is "mail to the person that needs their reply" (mail/person.ts:56-67); the notification carries
  `needsReply` (:131-135). An ask sent as a reply is such a mail now (#2689).
- **A mail to the person is drawn where it was sent, by the host, when it is committed.** The one place every agent's
  `send` and `reply` pass is the mail port (mail/mail-ports.ts:58-68); after the mailbox, here or on the hub, has taken
  a mail whose recipient is the person (`isPerson`, also a hub's person, so a machine's session's mail to it too), it puts one line in the sender's conversation through the path that already writes mail lines (`note`,
  mail/mail-sessions.ts:208-210). **Protocol: no new shape.** The `notice` event already has `from`, `label`,
  `audience`, `summary` and `mail` (protocol/src/events.ts:338-348). The line is `from: 'Centralu'`, `label: 'mail'`,
  `audience: 'you'`, `text: To the person: "<first line>"`, **`summary`: the mail's whole body**, `mail: [that id]`.
  The body is the one the mailbox stored, so an answer by choice alone carries the choice's words rule 1 set,
  never the call's empty text.
  - **A new window** keeps `audience` and `summary` on a mail line (ui store/transcript.ts:397 drops them today) and
    draws such a line open, the body through `Markdown`, from the event itself: no `mail.read`, so nothing is marked
    read by a pane that merely mounted, nothing waits on a fetch, and a linked machine's session reads the same while
    that machine is away. Today's mail line draws six clamped lines of plain text read by id
    (ui features/session/MailMark.tsx:60-70); this is a second, short branch of that row.
  - **An older window** ignores both fields and shows the folded mail line it shows for a delivery, which opens to the
    mail by its id as today.
  - It is not a tool row, so no run folds it (ui features/session/chat-stream/foldRuns.ts:34-36). All five adapters,
    `send` and `reply`, an ask and a note alike; a refused call draws nothing. The body is stored once more, in the
    conversation's row (at most the mailbox's body limit).
- **An open ask to the person is a card at the foot of that session's conversation, in every view.** `SessionPane`
  reads the session's open asks from `s.mail.waiting` itself (loaded at connect and on every `mail_changed`, outside
  the Inbox too: ui store/connection.ts:317, :434; store/mail.ts:131-138) and renders one `WaitingMail` per ask
  in the `asks` slot (ChatStream.tsx:463), whatever the header. Scope list:
  - `SessionView.tsx:320` drops `shown.header === 'compact' ?`; the `asks` prop and `InboxPanel.tsx:99` go.
  - That covers the focus view, the Inbox pane (a mail row and a session row alike, every open ask of the session),
    Grid, Project and Assistant (GridView.tsx:280, ProjectView.tsx:222, AssistantView.tsx:108), with no code per
    view.
  - `WaitingMail` (ui features/inbox/WaitingMail.tsx:19-65) gains a text field of its own, a `<textarea>` whose draft
    is kept in `replyDrafts` (ui store/mail.ts:117-122).
  - Tab in the Inbox goes to the first `TEXTAREA` in the pane (InboxPanel.tsx:148); the card sits above the composer,
    so that is the card's field. A test pins it.
- **The composer stays the composer.** The Inbox pane no longer hands `SessionPane` the mail's reply mode
  (InboxPanel.tsx:89, :98). `replyMode` and `ReplyBox` stay for a mail with no session here (`MailView`,
  InboxPanel.tsx:103), with choice 0 removed (ui features/inbox/replyMode.ts:9).
- **Answering.** A press is an answer with that number (ui features/inbox/useMailPick.ts:12-17). Words in the card's
  field are an answer without a choice and end the card. Done is `handled` (mail/person.ts:99-102).
- **If the person types in the composer instead**, the message goes to the session exactly as today: nothing is put
  in front of it, so its stamp as the person's own, Stop's give-back, the interrupt and slash commands are untouched
 . Two things then work on the card: the agent's `send` result told it to close the card when the person
  answers in the conversation; and if it forgets, the task above is unshielded (§3.2 b) and its reminder names the
  open card with the call that closes it. **Meanwhile the person's side shows the card as it was**: at the foot of the
  conversation, in Waiting and in its count, until the agent's `handled` or the person's Done. Nothing on screen
  claims it was answered.
- **After an answer** the card leaves; the answer reaches the agent as mail, which the conversation shows as today's
  line (mail/delivery.ts:230).
- A layout mockup goes to the owner before the UI is built.

## 5. Wire and older peers

- **`ends`.** `HubMailParams` and `HostMailParams` (protocol/src/machines-hub.ts:26-45, :58-72) gain optional
  `ends: boolean`, absent meaning true. With `replyTo`: an answer is `ends: true`; an ask is `needsReply: true`; a note
  is `needsReply: false, ends: false`. It is added to the three places a mail's fields are copied: the kept fields
  (mail/across.ts:93-100), the hub's relay (`pick`, :337-339) and the retry's sameness test (`sameMessage`,
  mail/across-core.ts:95-101). The receiving side (mail/across.ts:292-295) and the sending side
  (mail/remote-mail.ts:25) read the kind from them instead of settling on every `replyTo`; the person's reply across
  (mail/person.ts:88) carries `ends` = whether they owed it.
- **`ended`.** `HubMailResult` (protocol/src/machines-hub.ts:48-53) gains optional `ended: boolean` on success: whether
  the answer ended an ask on the host that holds the reader's row. **Every place that carries the result carries it**
 : the second declaration of the same result for `host.mail`
  (protocol/src/commands/methods/host.results.ts:88-91), the parsed answer rebuilt field by field
  (mail/across-core.ts:292, and its `Answer` and `AcrossSent` types: :114, :20), `wrote` (mail/across.ts:199),
  the hub's relay (:234), and the answer to a send made again after its answer was lost (:274-276), which says
  `ended` by whether a recipient row names that message in `answer_id` (the read §1.5's kind uses). The sender's copy (`sentAcross`, mail/mailbox.ts:111-124) settles what it answers
  **only** for an answer the other side said ended (`ended !== false`), through rule 1's method; today it settles on
  every `replyTo` (:122). The tool result and rule 3 follow the same word. So an answer that raced a withdrawal is a
  note on both computers, the caller reads "a note: nothing there waited", and the withdrawal's receipt then lands on a
  row still open. An older peer says no `ended`; it settled on every reply, so absent means ended.
- **`mailKinds`.** `HubOffer` gains optional `mailKinds: boolean` beside `mail` and `apps`
  (protocol/src/machines-hub.ts:15-20); the machine's answer to the offer carries it too, in its own declaration
  (protocol/src/commands/methods/host.results.ts:81-86), and the hub keeps it per connection (machines/rpc.ts:182-186, linked-machine-life.ts:613-614).
- **One downgrade function, at every hop that hands mail to a peer without `mailKinds`**: the sender's own send
  (mail/across.ts:103-107, :178) **and the hub's relay to a machine** (:233). An answer goes as today's reply, with
  `choice: 0` when it answers an ask with choices in words (the old side refuses a missing choice, mail/rules.ts:119);
  an ask or a note goes without `replyTo`, its text headed `Re <id>:`. So a new machine's question back through a new
  hub to an old machine arrives there as a new mail, not as a reply that settles the task. The sender's copy keeps
  `reply_to`. The `choice: 0` goes to a peer that reads kinds too, which takes it as words: a hub passing a
  machine's answer on to an older machine keeps no copy of the ask, so only the sender can tell it had choices (#2780).
- **What an older peer sees.** An answer: exactly today's reply (`replyTo`, text, `choice` when picked; a choice-only
  answer carries the choice's words as its text, set by rule 1 before `across.send`'s empty check, mail/across.ts:92,
  and the schema's `min(1)`). An ask back or a note: a new mail starting `Re <id>:`. From an older peer: a `replyTo`
  without `ends` is an answer, which every older reply was; `choice: 0` is read as "in words".
- **Receipts**. A sender's withdrawal already crosses with the rows' sync, no new call (
  mail/across-receipts.ts:132-158; the receiving merge, dev-services/store/mail-moves.ts:53-55). Two one-line fixes
  there: when a merged row is the person's, the windows are told (`mailbox.announce`, mail/mailbox.ts:134-136, after
  `mergeAcross` at mail/across-receipts.ts:199), so a card a machine's session withdrew leaves the hub's screen; and
  the copy side's `settled = COALESCE(settled, @settled)` (mail-moves.ts:63) lets `done` become `answered` when the
  other side says `answered`, so a late answer's receipt is not lost.
- `MailItem` and the session events do not change (§4).
- Separate follow-up, not in this change: a handed-off session's asks to the person and to peers keep the old sender,
  and `hub.mailMove`.

## 6. Moving from today

- **No store step.** Rows written before need nothing: every stored reply already settled its target. A build of
  before, serving during a swap, reads an ask sent as a reply as mail that needs a reply (tools/mail-reading.ts:79,
  :84-90).
- **Removed:** `settleAnswered` as written (mail/mailbox.ts:142-146); `needsReply: false` fixed on replies
  (mail/mailbox.ts:220, mail/remote-mail.ts:25); choice 0 (mail/rules.ts:120-123, tools/mail-reading.ts:108,
  tools/mail-texts.ts:85-86, ui replyMode.ts:9); "choices, needs no reply" (tools/mail-reading.ts:35, :86;
  tools/mail-texts.ts:33); `needsReply` as a tool argument and in the calls other tools print
  (tools/sessions-tool.ts:75, :89, :166; tools/start-texts.ts:72; tools/mail-reading.ts:114, :116); the "send a new
  one" sentence (tools/mail-tool.ts:198); the reply mode as `SessionPane`'s composer and the `asks` prop
  (ui InboxPanel.tsx:89, :98, :99); `appAnswers`' "any reply" rule (mail/mail-reads.ts:113); the pause query's
  `limit: 1` (mail/owed-replies.ts:41).
- **Documents in the same PR:** agent-interface.md, tool-profiles.md "Mail", plans/mailbox.md, tool-cost.md, the mail
  feature map, linked-mail.md (`ends`, `ended`, `mailKinds`, the downgrade at each hop), protocol.md,
  apps/what-an-app-is.md (`answers` lists answers only; a task marked handled becomes answered if its session answers
  late).
- **Tests** (each fails with its fix disabled): the recorded cases that send `needsReply` redone; golden protocol
  fixtures with the optional fields; the pause chain of scenario 7, also with the orchestrator sending new tasks
  meanwhile; two open asks with only the older under the debt (`limit`); the task reminded, with the open card named, after the person wrote in the composer, and not after `/compact` or
  Continue; a task paused by an ask to the person and nothing else; an app's task with a note refused and only the answer read; a correction that does not end the task
  above; a late answer to a `done` task; rest counted over short rests, a fresh ask not reminded early, a sleep counted
  once; a note relayed hub-to-machine that ends nothing; a question back through a new hub to an old machine; an answer
  racing a withdrawal across; a choice-only answer across; the withdrawn ask's frame; a note not labelled an answer;
  the question about a follow-up kept; the mail line for each adapter family and for `reply`, none for a refused send, and no `mail.read` from drawing it;
  `ended` through the relay and on a send made again; the hub's card leaving on a machine's withdrawal; `done` to
  `answered` by receipt;
  the card in each view and the Inbox's Tab.

## 7. The thirteen scenarios

O asks, W works; both agents unless said. **owed** = `needs_reply`, the reader's row open. **live** = owed and not
paused.

1. **A task and its result.** O: `send {to: W, kind: "ask"}` → T, owed by W, live. W is woken with the Ask frame. W:
   `reply {T, kind: "answer"}` → R. T ends. O is woken with the Answer frame, whose head says "to your T" and "Needs no reply."
2. **W asks before finishing.** W: `reply {T, "ask", "Which branch?"}` → Q. Result: "Asked … T stays yours to answer;
   no reminder of it comes while this waits." T: paused (a). Q: owed by O, live. O: `reply {Q, "answer"}` → A; Q ends;
   T is live. W is woken with A, whose frame ends "You still owe orch the answer to T". W: `reply {T, "answer"}`, or
   `reply {A, "answer"}` (the walk passes A and Q, which are not asks W was sent, and stops at T). *If W answers T
   before O answers Q:* T ends, Q is withdrawn by rule 3, W's result says so; if Q was already on its way to O, O reads
   "Its sender withdrew it; it needs no answer" with no answer call.
3. **A reply to a reply to a reply.** T (O→W), Q (W→O under T), Q2 (O→W under Q). T: paused by Q. Q: paused by Q2. Q2:
   owed by W, live. W: `reply {Q2, "answer", "Both"}` → A2: Q2 ends, Q is live. *A correction:* W:
   `reply {A2, "answer", "Correction: only e2e"}`: the walk stops at Q2, already answered → a note; W's result: "a
   note: nothing there waited for your answer. T 'Fix…' still waits for your answer." T and Q are untouched; O is
   woken with a Note frame, not an Answer frame. One of {T, Q, Q2} is live at every step.
4. **A side question while a choice is open.** O sends C with choices. W: `reply {C, "ask"}` → S; C stays open, paused
   by S. O answers S with A. W: `reply {A, "answer", choice: 1}`: the walk stops at C; the text is C's first choice;
   C ends.
5. **W forgets and rests.** After 5 minutes of real rest in total: the reminder. After 20 more: again. After 20 more:
   T is marked handled and O told (tools/mail-texts.ts:50). If W answers T after that, it is the answer: T becomes
   `answered`, and O is woken with the Answer frame.
6. **W finishes without saying so.** (a) W rests: the reminder. (b) W: `reply {T, "note", "Done"}`: "…, a note. It
   needs no answer. T 'Fix…' still waits for your answer."; then the reminder. (c) W: `send {to: "parent", kind:
   "note", "Done"}`: the result adds "You still owe it the answer to T: the result goes there as …". (d) W answers the
   latest mail instead of T: the walk reaches T and ends it, unless an ask W was sent sits nearer; then that one is
   ended or the answer becomes a note, and the result says which and that T still waits.
7. **O forgets W's question** (r4 high: the pause deadlock). T (O→W), Q (W→O under T). T is paused: W's Q is under T.
   Q is **live**: O's only open ask in that conversation is T, sent before Q reached O and not under Q. O then sends
   new tasks T2, T3 to other workers; they start new conversations, but Q is a question, not a task, so clause (c)
   does not apply and Q stays live. O's rest adds up across its short rests: at 5 minutes in total, the reminder to O
   naming Q; 20 more, again; 20 more, Q is `done`, W is told "orch did not answer your Q after two reminders", and T
   is live for W. Under "any open ask in the same conversation pauses", T and Q paused each other and nobody was
   reminded.
8. **An agent asks the person with choices.** W: `send {to: "person", kind: "ask", text, choices}` → P; the result adds
   "The person reads it as Markdown. If they answer in the conversation instead of on its card, close it: …". In W's conversation: the mail drawn where it was sent, and the card at the foot,
   in every view; in Waiting; a "Question" notification. The person presses a choice: an answer with its number; the
   card leaves; W is woken with the pick.
9. **The person answers in words.** *In the card's field:* P is answered with no choice; the card leaves; W is woken
   with an answer to P whose frame says "It picks none of your choices." *In the composer*
   (end to end): O gave W task T; W asked the person P, "Target main or dev?"; T is paused by clause
   (b). The person types "main" in W's composer; it reaches W as any message of theirs.
   - W remembers: it calls `handled {P}` (its `send` result said so); the card leaves; it finishes and answers T.
   - **W forgets both P and T** and rests. The person has written since P, so (b) no longer holds; (c) does not apply
     to the person; T is live. After 5 minutes of rest: "You rested without answering: - T from orch … You also have
     an open ask to the person, P 'Target main or dev?': if they answered it in the conversation, close it with …".
     W closes P and answers T. If it ignores that too: a second reminder 20 minutes of rest later, then T is marked
     handled and O is told "did not answer", so O is never left waiting silently.
   - On the person's screen, until W's `handled` or their own Done: P's card at the foot of W's conversation and its
     row in Waiting, unchanged.
   - The person typed `/compact` instead: it does not count as writing; T stays paused.
10. **Stopped or archived with owed mail.** Unchanged (mail/owed-replies.ts:76-108). Stopped by the person or parent:
    still owed, the sender told once. Error, limit, archive, delete: `done`, the sender told; an answer from the same
    session when it runs again makes it `answered`. An archived session's own asks are withdrawn, so its cards leave.
11. **A handoff.** The heir gets the unsettled rows and unread mail (dev-services/store/mail-moves.ts:81-87); a reply
    to the gone session goes to its heir (mail/mailbox.ts:215, :279-281). The heir answers T as its own. The
    predecessor's question back under T is not the heir's own ask, so rule 3 leaves it; O answers it or marks it
    handled.
12. **Across machines.** *All new:* W on machine B asks back under T from O on the hub: `replyTo: T, needsReply: true`;
    owed on the hub. O's note crosses with `ends: false` and ends nothing, also when the hub relays it to a second
    machine. W's answer crosses with `ends: true`; the hub answers `ended: true`; B settles its copy and withdraws W's
    own questions under T. *A race:* O withdrew T first; the hub stores W's answer as a note and says `ended: false`;
    B leaves its copy open, tells W "a note: nothing there waited", and the withdrawal's receipt settles the copy; a
    send made again after a lost answer says `ended: false` again. *A card withdrawn from a machine:* the hub's
    window is told and the card leaves.
    *An old machine behind a new hub:* a question back is handed to it as a new mail headed `Re <id>:`; its answer is
    today's reply. *By choice alone:* the text is the choice's words before it is sent.
13. **A weaker model.** One required word on every mail, three values, printed in every frame and reminder. Left out:
    the action's usage. Paired wrongly with choices or sent to an app: a one-line refusal. A note where an answer was
    meant: "still waits for your answer", then the reminder. An answer where it was not meant: the result names the
    ask it ended, and the requester's frame gives the call that asks again. The person's words arriving in the
    composer while a card is open: the reminder of the task names the open card and the call that closes it. On OpenCode, Antigravity and
    Grok a mail to the person is drawn as on Claude, since the host draws it.

**An app's task.** The board app B starts session S with task T (`appMail`, mail/host-mail.ts:248;
apps/app-sessions.ts:190). S: `reply {T, kind: "note", "Started"}` → **refused**; B still reads `waiting`. S:
`reply {T, kind: "ask", …}` → **refused**, with the call that asks the person, so no ask to an app can exist and pause
T for good. S asks the person (P pauses T by clause b), the person answers, S: `reply {T, kind: "answer", "Merged"}` →
B reads `answered` with that one mail. Before, B read the first note as the answer (mail/mail-reads.ts:113).

## 10. Open risks

1. **`kind: "answer"` on something that is not the answer still ends an ask.** Loud on both sides, undone in one call.
   No model has been measured; the run in agent-interface.md "Measuring" should cover a note, a question back, a
   correction, an app task, a late answer and the composer case of scenario 9, on Claude, Codex and one ACP tool.
2. **An ask to the person with no task above it has no reminder to ride on.** If the person answers it in the
   composer and the agent does not close it, the card stays until the person presses Done; only the `send` result's
   sentence asks the agent to close it. The same holds with a task above it when the agent answers the task and
   forgets only the card: the card is its own conversation, so rule 3 does not withdraw it, and with the task settled
   no reminder fires. No agent stalls in either case.
3. **§3.2 (b) unshields the task after any real message from the person**, also one that did not answer the card
   ("show me the diff first"). The worker is then reminded of its task while it still waits on the person, and after
   two reminders the task is marked "did not answer". The worker can answer or ask its requester; the requester can
   read the session. The owner accepted this as the price of never stalling silently (decision 4 below).
4. **§3.2 (c) does not pause a question** while its reader delegates work to answer it: the reader is reminded after 5
   minutes of rest.
5. **Notes wake**, so two agents can trade acknowledgements; the description forbids it and a note's frame prints no
   call. The existing warning counts mail-woken turns per pair and stops nothing (mail/delivery.ts:247-250).
6. **A host restart resets the rest totals**: a reminder can come up to 20 minutes late.
7. **A late answer re-settles an ask whose sender was told "marked handled"**; the Answer frame and one `ask` back are
   the guard.
8. **A handoff leaves the predecessor's question back open** until its reader answers or handles it.
9. **The mail line holds the body a second time** (once in the mail, once in the conversation's row), and `summary` is
   a field whose other use is the host's explanation of a tool's notice; here it is read only on a line with
   `label: 'mail'`. Opening the mail in the Inbox from a linked machine's line is not part of this change (the id on
   that line is the machine's; links/qualifier.ts:170-177). **Who can read that `summary`:** it is not search-indexed (a notice is stored as a `marker` row, and only `text` and `reasoning`
   rows are indexed: sessions/session-record.ts:161, :178-179; dev-services/store/search-index.ts:16, :19-23); no
   agent reads it (`sessions` read, handoff records and the transcript views skip marker rows:
   sessions/session-lines.ts:69-93, tools/handoff-entries.ts:48-86, sessions/transcript-view.ts:85); external apps
   have no event stream and no `messages.load` (apps/external/broker.ts:141-225). A limited-credential client does
   receive it, through the event stream and `messages.load` (transport/server.ts:467-469, sessions/rpc.ts:214-220),
   while `mail.read` needs the window's rights (mail/rpc.ts:38-44). That crosses no boundary: such a client already
   reads every session's text rows (docs/security-boundaries/credentials.md:19-21, :55), and the line holds only the
   sender's own mail to the person, never mail between agents or from the person.
10. **"Done, and one more question" is two calls.** `needsReply` is in the context of
    sessions alive at the update: one usage answer each.
