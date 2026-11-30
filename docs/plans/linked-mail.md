# Mail across linked machines (#2067)

Every session reaches every other session by mail, across linked machines too (owner decision, 2026-11-08). Today
mail stops at a link: a child a hub session started on a linked machine (`fromHub`) cannot mail its parent, and a hub
session's mail to that child is refused `elsewhere` (slice 1, on main). This plan replaces the store-and-forward
outline of [mailbox.md §14](mailbox.md#14-linked-machines) where the owner's decisions differ from it: there is no
per-link numbering, and the one outbox is the rows this host owes the other side (§6, §12).

## 1. Decisions in force

- **Scope:** all three items of #2067. (1) `parent` from a `fromHub` child reaches the hub session that started it.
  (2) `session:<other host>/<id>` addresses reach a session on a linked host, and the receipts (delivered, read,
  answered) come back. (3) Names of sessions on linked hosts resolve as #2066 resolves this host's, with the same
  refusal for an ambiguous name.
- **Link down:** a session's send to a computer that is linked and down now is held here and goes when the link is back
  (#2354); what is still refused at once: §12.
- **Retry:** a send the link refuses is not written anywhere, so the `repeat` guard never counts it and the sender can
  send the same text again.
- **Guards** (#2014, #2035) warn the person and never block agent mail. They run where the message is written.
- **Protocol:** additions only.
- **Who may mail whom:** every agent every other, both ways, across machines (owner decision, 2026-11-09; §5).
- **Finding the recipient** across machines is the focus of item 3: a search, ranked and capped for a model (§8).

## 2. Who owns what

**The recipient's host owns the message.** It writes the stored message and its recipient row in its own mailbox,
runs its checks and guards there (`MessageService.send`, unchanged), and delivers it with its own delivery loop, as
for mail written on that host. A message is written once, on one host, in the same transaction as its checks.

**The sender's host writes nothing until the recipient's host has answered.** The send is one call over the link,
answered with the stored message's id or with a refusal. Nothing is written on the sender's side when the call is
refused or cannot be made, which is what makes a resend after a refusal pass the `repeat` guard.

**How the other side's session is named on each host.** The hub already names a session it started on a linked machine
`session:<hub host>/<machine id>.<session id>` (its qualified id), and slice 1 made that
address known to the hub's mail as a session that is alive and `elsewhere`. A message from such a child is stored on
the hub with that address as its sender: the hub's own rules see an ordinary session of this host as sender
(`mayWrite`, the `repeat` guard by sender, the hold with no project), and a reply to it is addressed back to it.

**The link's direction.** The hub dials the machine. The machine calls the hub back only on the connection the hub
opened (`HostServer.call`, `LinkedHubs`), and the hub answers an allowlist of calls (`reverseCalls`). Mail from a
machine to a hub is such a call (`hub.mail`); mail from a hub to a machine is a host method on the machine
(`host.mail`, item 2).

## 3. Item 1: `parent` from a `fromHub` child

1. **The machine.** The tool resolves `parent` for a `fromHub` session that has no parent of its own (`askedBy`) to
   "the hub session that started it". The machine does not know which session that is, and is never asked to name
   it. It knows which hub: when `agents.createSession` comes with `fromHub`, the machine records the hub that offered on
   the connection the call came in on (`LinkedHubs.on`, never anything the call says), by its id and name, under
   `started_from_hub_by:<session id>` beside the `started_from_hub:` mark. Since #1938 the record also says whether that
   hub offered its apps then (`apps`, absent in a record from before it; docs/plans/remote-hub.md §13.5). An app setting, as the mark is: no store step,
   an older build reads only the mark, and the purge deletes both with the session.
2. **The call.** The machine calls `hub.mail` with its own session's id, the text and the send's fields (`needsReply`,
   `urgent`) on that hub's connection, and on no other: a hub that did not start the session never reads the text.
   **A session with no record** (started by a build from before it, or by a hub that had not offered on its
   connection: one from before mail with its asks switch off) is refused `elsewhere` and nothing is sent anywhere:
   nothing says which computer started it, and sending the text to every linked hub to find out would show it to
   computers that are not the parent's.
3. **The hub** (`mailFromMachine`, mail/from-machine.ts). It qualifies the session id with the machine the call came in
   on (never with anything the call says; a machine id has no dot, so the qualified id names that machine), finds the
   parent in its own record of linked children (`RemoteAgents`, `callerId`), and sends with `MessageService.send` from
   the child's address to the parent's. The parent reads the sender as `<name> on <machine>`. A refusal there (the
   parent gone, a guard) comes back as the answer, with its reason and text, and nothing is written.
   **Always a note** (`needsReply: false`, whatever the call's `needsReply` says): until item 2 neither a reply nor the
   "no longer watched" notice (`tellUnanswered`) can reach the child on its machine. A watched message would leave
   that notice in the hub's mailbox, addressed to the child and undelivered for good, when the parent stops or goes
   without answering, and would tell the parent that a reply is awaited and reminded, while its `mail reply` is
   refused. A note is never released, told or reminded (`releasedUntold` reads `needsReply` rows only). Item 2 may let
   the call's `needsReply` through once a reply and the notice reach the machine. **Item 2 does (§6).**
4. **The answer.** The child's tool (`MailTool.call`) says `Sent <hub's message id> to your parent "<name>" on <hub>,
   as a note, which asks for no reply there. Its answer reaches you as a new turn, not as mail.` Until item 2 the parent answers with `agent_session send`; a
   `mail reply` to the child's message is refused `elsewhere` with the text slice 1 gives, which names that way.

**Which hubs offer mail.** The hub already tells the machine who it is at every connect (`host.hubOffer`, with `on`
for the asks switch). The offer gains `mail: true` (an addition). The machine keeps a hub that offers mail even when
its asks switch is off, and lists or asks its projects only when `on`. A hub that removes the machine while connected
withdraws the offer (`on: false` without `mail`) whatever its switch, so the machine forgets it at once.

**Refusals on the machine**, each before anything is written:

| Case | Refusal |
|---|---|
| The send has `cite` (the person's message as their word, checked against this computer's record for the Assistant here, docs/plans/cited-requests.md) | `field_not_allowed`: `cite is checked against this computer's record of the person's messages, which your parent on another computer cannot read, so nothing was sent. Send it again without cite, quoting what the person said if it matters.` Refused rather than dropped, so the sender does not think the parent reads the person's word (`MailTool.call`) |
| A body longer than the mailbox takes from a session (`bodyLimit`, 16,000 characters) | `too_long`: `a body from this sender is at most 16000 characters`, the words local mail says (`tooLongText`), and the hub is not called |
| No hub recorded for the session | `elsewhere`: `your parent is a session on another computer, and this session was started before this computer recorded which computer that was, so nothing was sent. End your turn with the answer: …` |
| The recorded hub has not offered since this host started | `link_down`: `<hub>, which started this session, is not linked to this computer right now (or runs a Centralu from before mail crossed computers), so nothing was sent. Send it again once the link is back.` |
| The recorded hub has no live connection | `link_down`: `<hub> is not reachable right now, so nothing was sent. Send it again once the link is back.` |
| The hub answers "Unknown method" (it offered asks, not mail: a release from before this) | `older`: `<hub> runs an older Centralu, which mail does not reach. Update it there; until then your parent hears from you at your turn's end.` |
| The recorded hub answers `not_yours`: it no longer knows the session as its child, as when its parent there was archived or deleted, which forgets the parent's children | `gone`: `<hub> no longer has the session that started this one (it was archived or deleted there, or its record of this session is gone), so nothing was sent. No session there waits for this one's answer.` |
| The hub answers an error of its own (too many calls at once, a call it does not read) | `refused`: `<hub> refused the message: <its words>. Nothing was written there.` The server marks an answered error (`peerAnswer`), so it is told from a lost call, which has the same code |
| The call fails with no answer (link dropped mid-call, 30 s without an answer) | `link_down`: `the link to <hub> failed during the send (<error>), so it is not known whether the message arrived. Send it again with the same words: if it did arrive, it is not written there twice, and this computer keeps its copy then.` |
| The hub refuses it (its own rules: the parent gone, `repeat`, a body too long) | The hub's reason and words |

The last case is the one where a resend may meet the `repeat` guard on the hub: the message did arrive. The refusal
says so.

## 4. Older releases

Linked machines run other releases; the hub updates them after itself. Every send is a call that answers, so no
message is dropped without a word:

- **A machine with this, a hub without:** a hub from before this does not offer mail. While its asks switch is on it
  is called and answers "Unknown method": refused `older`, naming the cause. With its switch off it is not known to
  the machine at all: refused `link_down` with "not linked to this computer right now (or runs a Centralu from before
  mail crossed computers)", which names both causes.
- **A hub with this, a machine without:** the machine drops the offer's `mail` field. Its sessions keep today's
  refusal for `parent` ("on another computer"). Nothing reaches the hub, so nothing is lost there.
- **Item 2 (`host.mail`) to a machine without it:** "Unknown method", refused `older` on the hub with the machine's
  name.

## 5. Who may mail whom across a link

**Every agent may mail every other agent, both ways, whichever machine each runs on** (owner decision, 2026-11-09,
before #1455). Nothing depends on the asks switch or on who started whom: the person experiences their machines as one
place where all their agents are managed. The rule is one function, `mayReachAcross(from, to)` (mail/across.ts), which
allows every pair; #1455's per-direction trust, if it comes, changes that one function. The asks switch keeps gating
only what it gated before: asking a hub's projects to do work (`hub.projects`, `hub.askProject`).

Item 1's `parent` is now a case of the general rule: a hub that offers mail takes `hub.mail` from any session on the
machine, and only the resolution of the word `parent` (the hub's own record of whom it started) stays its own.

One send is not mail since #1948 ([mailbox.md](mailbox.md) §10.6.6): a hub session's `send` to a child it started on a machine (by its
`<machine>.<id>` or address) is more work for it: a task across the link (§10), with the gates a send to a child has and its report. A send to any
other session there is mail, as above. Superseded by #2633's decision: that send is mail too, as to any session there; only a start's task crosses as a task.

The hold for untrusted projects (mailbox.md §7.4) cannot hold across a link, since nothing is held there. A session of
an untrusted project that mails a session on another computer is refused `untrusted_project` at once, with words that
say why and that nothing was sent; the person trusts the project, and the session sends again. Mail from another
computer has no project on the recipient's host and is not held there, as for a session with no project.

## 6. Item 2: delivery both ways, replies and receipts

**Names on the wire are the hub's.** The hub names a machine's session `session:<hub id>/<machine id>.<session id>`,
and its own sessions `session:<hub id>/<session id>`. The hub's id is the one its own mail addresses use
(`hubSelfId`), which the offer already carries. A machine names everything on the hub's side the hub's way, so only
its own sessions need translating: the offer gains `you`, the machine's id at that hub (an addition), and the machine
reads `session:<hub id>/<you>.<x>` as its own `session:<own id>/<x>` and writes it back the same way. Another
machine's session reads `session:<hub id>/<other machine>.<x>` on both sides. A hub that offers no `you` is from
before item 2: it takes `parent` only, and every other address to it is refused `older`.

**Which host a foreign address is on.** On a hub, a session id with a dot is a machine's (a machine id has no dot). On
a machine, an address of another host id is that hub's, routed to the hub that offered under that id.

**The calls** (all additions):

| Call | Direction | What it carries |
|---|---|---|
| `hub.mail` | machine → hub | `sessionId` (the sender, the machine's own; the hub qualifies it with the link's machine). New: `to` (an address, hub naming; none means `parent`), `replyTo`, `name` (the sender's name), `notice` (the machine's notice for `to`, written as the machine's message, §6). `needsReply` is now read |
| `host.mail` | hub → machine | `from` (an address on the hub's side, or `centralu`), `name`, `to` (the machine's own session id), `text`, `needsReply`, `urgent`, `replyTo`, `notice`. Answered only on a connection a hub offered on, and only for a `from` under that hub's id |
| `hub.mailRows`, `host.mailRows` | both | the state of recipient rows of messages that crossed (below) |
| `hub.find` | machine → hub | a search of the hub's directory (§8) |

**A send.** The sender's tool resolves the address. A foreign one is sent by one call to the host it is on (a machine
calls its hub; a hub calls the machine; a machine's message to another machine goes to the hub, which passes it on
unchanged with the sender qualified). The recipient's host runs its normal send (`MessageService.send`, its checks and
guards, the sender being a session that is `elsewhere` and alive) and answers with the message id or a refusal. Only
then does the sender's host write **its copy**: the same message id, the sender's own message, with one recipient row
for the foreign address, written as delivered at hand-over so this host's delivery never tries it
(`MessageService.sentAcross`). A refused or failed call writes nothing, so `repeat` never counts it.

**An answer that was lost.** The sender's host picks the message id (`id`, additive) and keeps the send as unsure until
the other host answers. When the call fails after it may have arrived (the link dropped mid-call, 30 s without an
answer), the other host may have written it and this one has no copy. Then:

- a second send of the same words by the same session goes under the same id, which the recipient's host takes as the
  message it has, answering as for the first; the copy is written then;
- the recipient's row, pushed at the next change or connect, or a reply to it, has the sender's host keep the copy at
  once, so the reply is taken;
- unsure sends are kept in memory, 24 hours and 500 at most. After a restart a reply to such a message is refused
  `unknown_message`, with words that say it most likely arrived while the link failed, and to send the answer again
  as a new message.

A host from before this ignores `id`, and a second send there is refused `repeat` as before.

**A reply** is a send to the original sender, with `replyTo`. The original message is on both hosts under the same id
(the recipient's message and the sender's copy), so the recipient's host of the reply finds it, settles its own row as
answered by the reply, and the replier's copy does the same on its side. `mail reply` from the parent to a linked
child's message, refused `elsewhere` before, is this. With replies reaching the machine, `hub.mail` honours
`needsReply` again: the hub no longer writes every message from a machine as a note.

**Whether an answer wakes** (#2520) is the recipient's host's decision, as its delivery is: its send decides the quiet
answer (D3 of docs/plans/mailbox.md, `quietAnswer`) on its own view, and its answer says `quiet: true` when it took one in
(`HubMailResult`, `host.mail`; additive, so an older host's answer says nothing and its sender is told the usual wait).
The sender's tool tells its session then, in the words a quiet answer here gets, that the message reaches the other
session without waking it. The sender's host decides nothing of it: two hosts deciding on two views is what let a
parent's reply go in quiet. For that decision a machine reads the parent of a session a hub's session started (which
has no `askedBy` there) as the sender of its `start_agent` task, the hub session by its address there
(`ReachHost.starterElsewhere`); a handoff on the hub moves that task to the heir (`host.mailMove`), reported or not,
and so the parent with it. So a hub parent's reply to its child's note wakes the child after the task was reported, as a local parent's
does. The same parent makes the child's delivery name the sender as `your parent session`, as a local parent's does,
and a plain message of the parent's goes in as a parent's does, inline. The note a child wrote to the original before
a handoff that followed the report moves too (#2530): the hub lists it in `host.mailMove`, and the machine gives its
row there to the heir, whose reply the machine checks against its own copy's rows. `linked-children-mail.test.ts`
runs each case on a linked pair and reads the sender's tool, the machine's copy and its delivery alike.

**Receipts.** Both hosts hold a row for each recipient of a message that crossed: the recipient's host the real one,
the sender's host the copy. Each change to one is pushed to the other side over the link (`*.mailRows`), routed by the
addresses as a send is, and merged there, forward only:

- the recipient's host is the authority on delivered, read, answered (with the answer's id), settled and released;
  the copy takes them;
- the sender's host is the authority on withdrawn (the sender withdrew it or went); the recipient's row takes it.

Which side may tell a row is read off what the host that takes it has stored, never off the row: a receipt only from
the side the copy's recipient is on, a withdrawal only from the side the stored message's sender is on. Mail between
two machines passes through the hub, which keeps no copy: it passes a row on only from the machine the row is about,
and the other machine checks the sender the row names against the message it has.

A push that fails is tried again on the next change and at the next connect: a machine pushes when a hub offers mail
on a connection, a hub when a machine takes its offer. What every linked side was last told in full is kept in the store
as a time (`mail.acrossToldAt`), which a side that is away holds back and one no longer linked does not: a host that
starts again reads every crossing row settled since 10 minutes before then (a row's time can be the other side's,
whose clock may run behind), so a row settled while the link was down is told after a restart however long ago it was. The sender's `mail read` (`waiting`), its
`handled`, and the person's view of the copy read the copy as they read any row.

**Notices.** A Centralu notice the recipient's host writes to a foreign address (the "no longer watched" notice when a
recipient stops or goes without answering, `tellUnanswered`) is passed on and written there by that host. A hub's
notice is written on a machine as the hub's Centralu's, since the hub links the machine. A machine's notice is written
on the hub (and on another machine it is passed to) as that machine's message, from `Centralu on <machine>`, never as
the hub's Centralu, and only to a session that mailed one of that machine's sessions; any other is refused
`not_allowed`. The copy's row is marked released and told by the receipt, so the sender's host never tells it twice. A notice is
owed as a report is (#1948 step 6): one that cannot be passed on now (the link is down, or the send failed on the way)
stays undelivered and goes at the next connect or change, under its id, which the other side writes once; so a host that
restarts while a session works on the other side's task tells that side the stop once the link is back. A hub passes a
notice to a machine without waiting for the machine's answer to this connection's offer; one sent before it is refused
there, and an error a machine raises on the hub's call reads on the hub as the link failing, so it stays owed. The hub
tries what it owes a machine again at every answer to its offer, whatever the answer says, and a notice asked to go again
while its send is out goes once more after it. A refusal the other side gives in its answer (and an error a hub raises on
a machine's call), a machine whose offer said it takes no mail, and a side no longer linked at all drop it, said in the
host's log. This host's delivery never tries a foreign address.

## 7. Refusals across (item 2)

Each is said at once, and nothing is written on either side:

| Case | Refusal |
|---|---|
| That host is no longer linked, or that hub never offered since this host started | `link_down`, naming the computer. A host still linked whose link is down holds the mail instead (§12) |
| That host runs a release without this (`Unknown method`, or a hub with no `you`) | `older`, naming the computer and saying to update it |
| The other host answered an error of its own | `refused`, with its words and that it may or may not have taken the message (an error raised after it wrote cannot be told apart) |
| The call failed with no answer | `link_down`, saying it is not known whether the message arrived |
| A machine's session addresses a session on its own machine through the hub | `bad_address`, with the session's own id to write to instead |
| The recipient host's own rules (gone, `repeat`, too long, the Assistant's asks) | its reason and words; `gone` names the session by the address the sender used, and the computer it was on |
| `cite` | `field_not_allowed`, as for `parent` |
| The sender's project is not trusted | `untrusted_project` (§5) |
| A hub sends from an address not on its side, or a notice comes from the other side to a session here that never mailed it (§6, Notices) | `not_allowed` |
| A send names an id another computer may not give a message (one of this host's own, or not an id), or the id of another message here | `bad_value` |

**A session created before the hub's offer arrived** on that connection (item 1's open case) is recorded when the
offer arrives: the machine remembers, per connection, the sessions a hub created there with `fromHub` before it
offered, and records each under the hub that then offers on that connection.

**The task a hub gives a child on a machine** says how it reaches its parent from what the machine answered to the
offer: a machine with item 2 answers `host.hubOffer` with `mail: true` (an addition), and the task then says to
`mail` its parent; an older machine's task keeps "Mail does not reach it from here yet".

## 7a. Mail to the person from a linked machine (#1987, #2226)

The person works in the hub's window and sees all their machines there as one place (owner, 2026-11-09). A machine's
session that writes `to: "person"` writes to **the hub's person**, never to its own computer's Inbox, which the person
may not open (decided 2026-11-14 on #1987):

- **Which hub.** The hub that started the session (its `started_from_hub_by:` record, §3); else the one hub that offers
  mail here. With several and no record the message stays in this computer's own Inbox (a session a hub started is
  refused, below, since the person is on one of them), and the answer ends with
  `Several computers link this one as hubs and none of them started this session, so it stays in this computer's own
  Inbox: the person sees it in this computer's window.` No hub at all: this computer's Inbox, as before. A session a
  hub started whose record names no hub (an earlier build) is refused `elsewhere`, and one whose hub is not linked now
  `link_down` (`MailAcross.personTarget`). The hubs that offer mail are kept in the app setting `mail_hubs` (`LinkedHubs`,
  with when its link was last up: an offer, the end of its connection, or a daily write while it is connected, so a host
  that crashes finds it up within a day), so a host that starts again while its hub is
  away knows that hub before it offers, and the send is held for it (§12), not kept in this computer's Inbox unseen. A kept hub
  stands only for mail until it offers: it says nothing of apps, so a session it started keeps its own record for
  those (remote-hub.md §13.5). A hub whose link has been down 30 days is forgotten for mail at its first use, after a restart or not:
  this host cannot learn that a hub was removed while away, and 30 days outlasts a computer left off over a trip.
- **The address.** The hub names its person `person`, as always. A machine names the hub's person
  `session:<hub id>/person` (`PERSON_ID`): a foreign address, so the copy, the receipts, a link that is down and a send
  again whose answer was lost work as for any session over there (§6). No session id reads `person`. The wire carries
  the hub's naming: `hub.mail { to: "person", subject?, choices? }` and `host.mail { from: "person" }` (additions).
- **The person's word.** The person answers in the hub's Inbox; the hub calls `host.mail` from `person`, keeps the copy,
  and the machine writes the answer from `session:<hub id>/person`, which its rules read as the person (`isPerson`,
  `senderKind`): it wakes as the person's word does and is framed "message from the person … The person wrote it". A hub
  already speaks for the person on its machines (their input to a session there goes through it), so this gives it no
  right it did not have. Only a hub that links this host (one that offered here, or one kept from an earlier run) writes from that address (`MailReach.mayWrite`
  refuses it from any other host, `not_allowed`), so a stored sender of that form is always such a hub's person.
  An answer to a session that is gone there is refused in the person's words: `<name> on <machine> is in the session
  archive there or was deleted, so your answer was not sent.`
- **Mark done** is the person's own state on the hub (`MailPerson.close`): it waits for no call to the machine, and the
  row leaves the Inbox at once, link or no link (#2226). The hub's row settles `done`, and the machine's copy learns it
  with the receipts at the next change or connect (§6, `mail.acrossToldAt`). A question of the person's that the close
  withdraws goes the same way; the closed notice to the session that had it is passed on as any notice (§6, Notices),
  so while the link is down it is dropped and logged, and the withdrawal still arrives.
- **Notices about the person's mail** that the machine writes (the "no longer watched" notice when its session goes
  without answering the person) follow the person's rules (`tellUnanswered` reads the sender by `senderKind`): plain
  words with no ids, and nothing about their own Stop or deleting the session. They are passed to the hub's person
  (`passOn`, named `person` on the wire).
- **The Inbox** names a machine's session `<name> on <machine>`, with its state as the hub's mirror of that machine last
  had it (`personSessions`).
- **Refusals**, each at once with nothing written (a link that is down holds the mail instead, §12): a hub from before this,
  which reads `person` as no address (`older`: `<hub> runs an older Centralu, which takes no mail to the person from
  here. Update it there.`); a machine from before this, which refuses `host.mail` from `person` (`older`: `<machine>
  runs an older Centralu, which takes no answer from the person here. Update it there.`, shown in the Inbox); an answer
  that would go to more than one session when one is on another computer (`recipients`: `an answer to a session on
another computer goes to that session alone.`).

The refusal it replaces, `the person works on the computer that started this session, and mail to the person written
here is not seen there, so nothing was sent. Write to "parent" instead: that reaches your parent there.`, is gone; a
host whose mail does not cross at all keeps `… and mail does not cross computers from this one, so nothing was sent.
End your turn with the answer: that is how your parent hears from you.`

## 8. Item 3: finding the recipient across machines

> **As built (#2633):** finding a session is `sessions find`, whose words match a session's name, project, state and
> machine, linked machines' sessions included; `mail send`'s `to` takes a session's id (`<machine>.<short id>` for another
> machine's), and a name sends nothing: it is answered with the sessions it may mean
> ([tool-profiles.md](../agent-host/tool-profiles.md) "Naming a session"). `mail find` and the names in `to` below are item 3
> as #2067 built it.

With every agent reachable, the candidates grow with every linked machine. A session finds one by a search, and the
answer is cut for a model to read in few tokens.

**What exists today, and what this builds on.** `mail send` resolves `to` against this host's sessions by id or exact
name, refusing a shared name with the candidates (#2066). `agent_session list` and the Assistant's readers list this
host's sessions and, on a hub, each linked machine's from the hub's mirror (`LinkedMachine.lastKnown('sessions')`,
the rows the machine pushed last). `read_session` reads one. There is no second directory: **the hub's directory is
its own session list plus the mirrors it already keeps**, and a machine's is its own list plus each hub's directory,
asked over the link (`hub.find`). The hub leaves the asking machine's own sessions out of its answer; the machine adds
its own from its list, under its own addresses.

**The call.** `mail(action: "find", to: "<words>")`: one more action of the tool, with no new field. The words match,
in any case and any order, a session's name, its project's name, its machine's name and its role (`assistant`,
`coordinator`, `session`, `child` for one another session started). Every word must match one of them; a word that
matches the name counts most, then the project, the machine and the role. Among equal matches, sessions at work come
first, then those that waited or started most recently. An empty query lists the most recently active.

**The answer.** At most 8 lines, one per session, each with the exact address to mail, then the name, project,
machine (absent for this computer), role and state. A mirrored row's state is read as the machine reads its own
(`agentLook`): its open cards, a cut-short turn and its background work come with the row, so it says `waiting`,
`stopped` or `paused` there as here:

    3 of 41 sessions match "review". Mail one by its address.
    session:hub-1a2b/m3.01JD... "PR review" · project centralu · on Desk · session · working
    ...
    38 more: add a word (a project, a machine or a role) to narrow it.

A machine that did not answer is named on one line at the end, with why; its sessions are not listed. At most three are
named so; the rest are counted on one more line. Each part of a line is cut short (a name at 40 characters, a project
and a machine at 30), except the address. A hub that is
down makes a machine's search say so at once and list this computer's sessions only.

**Names in `to`.** `mail send` with a name looks across too: on a hub, the mirrors (no call); on a machine, each hub's
directory, asked for the exact name. A name found once is sent to; a name found more than once, here or elsewhere, is
refused `ambiguous` with the candidates' addresses, as #2066 does on one host. A hub that does not answer the lookup is
left out of it, and the refusal for a name found nowhere says which computers could not be asked (the first three, and how many more).
When a session here has the name, a hub is waited for only as long as a reachable one answers (0.6 s), not the 4 s a
search waits: one that does not answer by then leaves the send to the session here.

**Cost.** The answer is capped, so its size does not grow with the number of sessions, the length of their names or the
number of computers that could not be searched. Measured with the repository's token estimate (characters ÷ 4) on
generated directories, for a query that matches every session:

| Sessions | Names | Computers not searched | Characters | Tokens (estimate) |
|---|---|---|---|---|
| 10 | short | 0 | 996 | 249 |
| 200 | short | 0 | 1,031 | 258 |
| 200 | short | 30 | 1,227 | 307 |
| 200 | 120 characters | 0 | 1,201 | 301 |
| 200 | 120 characters | 30 | 1,397 | 350 |

Before the caps, the last row was 3,412 characters (853 tokens). With every field at its longest (names of 120
characters, projects and machines of 80, 30 computers with long names and reasons) the answer is 1,980 characters
(495 tokens). Tests pin both ceilings (`mail/find.test.ts`).

## 9. Pull requests

1. **Item 1** (#2145, landed): `HubOffer.mail`, `hub.mail` on the hub, the machine's `LinkedHubs` keeping mail hubs,
   and the tool's `parent`.
2. **Items 2 and 3, with the trust decision** (one change on `dev`): `mayReachAcross`, `host.mail` and the extended
   `hub.mail`, the sender's copy and receipts both ways, notices across, replies, `needsReply` honoured, the follow-ups
   of item 1's review, and `mail find` with names resolved across machines.

## 10. Work across a link (#1948 step 6)

> **As built (#2633):** a session gives this work with `sessions start` (on a machine: `machine`) and with `mail send` to a
> session it started; a first start in another project raises the project-pair card `ask_project` raised. The tool names
> below are those of #1948 step 6. `hub.askProject`, a machine's session asking its hub, remains.

Since #1948 step 6, the work a hub session gives a session on a linked machine is mail too, as it is between two sessions
of one host ([mailbox.md](mailbox.md) §10.6): `start_agent`'s task to the child it made there, `agent_session send` and a
`mail` to that child, the Assistant's `send_to_session` and `create_session` first message, and `ask_project`'s task to
a machine's session either way (below). Before, the hub sent the
words into the machine's session (`host.send`) and followed its turns over the link to report them itself
(`LinkedReports`, `RemoteAgents`); that copy of the machine's engine is gone.

- **The task.** `host.mail` with `task: { origin, note?, forPerson?, depth? }` (an addition; `depth` is the agent depth the
  session counts while it works on it, [security-boundaries/ask-project.md](../security-boundaries/ask-project.md)). The machine writes it as a task (a
  note) from the hub's session, under the id the hub picked, undelivered, and its own delivery gives it: at once at rest,
  into a turn whose tool takes input, else held until the session is free, as a busy session's task here is (#2189). The
  hub's copy is a task too, so receipts, a withdrawal and a reply go as for any message that crossed. Unlike other mail
  (§6) it is written before the task leaves, so the report finds it whenever it comes, after a restart of the hub too, when
  nothing of the send is remembered; the machine's refusal deletes it, and a send whose answer was lost keeps it, as the task
  it may be. At every connect the hub's offer lists its open tasks there (`open`, oldest first, at most 500; the rest are
  asked at a later connect), leaving out any whose send is under way, and the machine answers those it never received
  (`lacks`, #2289). The hub deletes each such copy, as a refusal does, and tells each sender in one notice, woken once as for
  a stop: `Your task to <name> on <machine> did not arrive: the link failed while it was being sent, and nobody is working on
  it. Give it again if it is still needed.`, or for several `<n> of your tasks did not arrive: <id> to <name> on <machine>, …`
  (ten named, the rest counted). Only copies younger than what a machine keeps a settled task (`MAILBOX_RETENTION.settledMs`,
  less a day for clocks that differ) are listed: a task the machine had, settled and swept has no record there and would
  read as never arrived. The machine answers only ids its offering hub minted (`<hub id>.m_…`), so another hub that links it
  learns nothing of what it stores and cannot have this hub's task refused; it remembers, per hub, what it said it lacks and
  refuses such a task from that hub that comes later (a send on a link the hub already counted as dead can still land): in
  memory, since no connection outlives the process. One case reads wrongly: a session sent to the trash releases its open
  tasks `gone` ([mailbox.md](mailbox.md) §10.6.1) and the release crosses as a receipt (§6); if the trash is emptied
  before that release reached the hub, the machine keeps no record of the task, so the hub tells its sender it did not
  arrive. Nobody works on it either way, and giving it again is still the
  remedy; the machine does not keep a record of every purged task to tell the two apart. A machine from before it answers
  no `lacks`, and the hub keeps every copy, as before. A machine not connected is not sent to, and nothing is written.
- **The report.** The machine's own engine reports the task's turn, pauses on background work and waits on a card
  included ([mailbox.md](mailbox.md) §9.3, §10.6.3). Its report, Centralu's message to the hub's session, goes back by
  `hub.mail` with `report` (the outcome and its facts). The hub words it from those facts in its own sentences (`reportWords`,
  the same as a returning call's report here), naming the child as the hub does, `<machine>.<id>`: the machine's text is never
  the hub's Centralu's words, and its answer, error and reason stay facts. The hub writes it as its own report on its copy, which answers the task (`answers="<id>"`) and settles it, so its caller
  reads it as a local child's. The hub takes it only from the machine its copy went to. The machine's rows of the task
  settle the hub's copy in every way but `reported`: that is the report's, which carries the answer, so a row that is told
  first does not make the report a stale one. A report that covers the giver's other tasks (`covers`, #2348, mailbox.md §10.6.3) names them by the
  ids they have on both sides, and the hub settles those of its copies that the same session gave the same child and that are still open, by the same report; a hub
  older than it drops `covers`, and those copies stay open. The answer, error and reason are cut to what a report across
  takes (2,000 and 200 characters), so a long one still crosses as what it says, never as a bare `finished`.
- **A report is owed, not dropped.** As a notice (§6, Notices), a report the hub cannot take now (its link is down,
  or the call failed) stays undelivered on the machine and goes at the next connect; the hub's report dedupe takes a second
  one as the first. Kept reports are swept with other mail. A hub that no longer links the machine at all will never take
  it: the machine's person is told once, with where the session's answer is (`uncrossed`).
- **For the person.** The Assistant's `send_to_session` words act for the person ([mailbox.md](mailbox.md), #2258). Across a
  link that is the hub's word, `forPerson`, which it says only for its own Assistant's `send_to_session` and which the
  machine reads only from the hub of the link it came on (fact `hubAssistant`). A handed-over task, plain mail, a session
  of another computer with the Assistant's id (#2274) and a machine's mail to a hub never get it.
- **`ask_project` both ways.** A hub session's ask of a machine's session is such a task (origin `ask_project`), given
  after the card; the call waits for its report up to its bound, and past it answers `working`, its next call with no task
  waiting again. A machine session's ask of a hub (`hub.askProject`, kept for its gates and card) is a task the hub writes
  from the asker's address there (`<machine>.<id>`); the hub answers with the report's words, or `working` with the task's
  id (`taskId`, an addition). Then the machine keeps a copy (sent across, origin `ask_project`), and the hub's report comes
  as `host.mail` with `report` (an addition, `replyTo` the task), taken only from the hub the copy went to, owed as the
  machine's are; a report the answer to the call carried is not sent again, and one in as the call's wait reaches its bound
  is answered with, not sent behind the answer, where it could reach the machine before its copy. A machine with no copy (an older build) asks
  again and is answered from the report the hub kept; a hub that gives no `taskId` (an older build) is asked again. The
  machine's switch going off withdraws its tasks not given yet. A later call with no task, once the report is in, reads the
  session's words only while they are still that turn's; once it has said more since, the report's words.
- **A handoff** on the hub keeps such a task under its one id (the child's turn there is that task's): the hub re-points its
  copy to the heir at once, so the report that comes back is the heir's, and tells the machine (`host.mailMove`, an
  addition), which re-points its own and marks it handed over. Only a hub's own sessions, and only tasks they gave there;
  a machine that cannot be told now is told again at the next round of receipts (in memory: a hub that restarts first
  forgets it). Until then its copy names the old sender: the report still reaches the heir, and the machine's receipts on
  the task, which name that sender, are still taken by the hub (they are the machine's to tell) and make the hub tell
  the move again.
- **Older builds.** A machine that does not answer the offer with `tasks: true` gets no work from the hub: `start_agent`
  and a send to it are refused, naming the machine to update. Until a connection's offer is answered that is not known:
  a call that needs the machine (`settleForCall`, after it tried a machine that was down) waits for the answer to the
  latest offer on the connection, a connect's or the person's switch, one bounded wait (10 s) that every call shares, so
  a start or send right after a reconnect reads the answer. Past the bound it is refused as still connecting, never as an
  older machine; a machine that does not know the offer at all ("Unknown method") is an older one. A newer machine linked by an older hub takes `host.send`
  as before (`sendFromHub`); that path goes with the release floor.
- **At the update.** A hub record of a child whose report the old path still owed (`owed`) is lost with that path: its
  caller is told once, in one notice for all its children, that the report no longer comes, and how to read where the child stands. Notes the old hub held for
  a busy child (`queued`) are not sent by the new one; their caller is told once too.

## 11. Tasks across machines (#2268)

The person sees every linked machine as one place (owner, 2026-11-09), so the hub's Inbox Tasks lists the linked
machines' open work beside its own, and a row from a machine opens there.

- **One list.** `mail.tasks` is a merge on the hub (`links/routes.ts`, `router.ts`): the hub's rows, then each reachable
  machine's, read in the hub's terms. A machine's parties are named as the hub's mail names them (§6, `inHubTerms`): its
  own session is `session:<hub id>/<machine id>.<id>`, named `<name> on <machine>` as §7a names one; the hub's person,
  which the machine names `session:<hub id>/person`, is `person`; its app's project is qualified. What the machine names
  on the hub's side already, the person and Centralu stay as they are. The hub learns the machine's own id in mail
  addresses from its answer to the offer (`host.hubOffer` answered with `host`, an addition): nothing else the hub hears
  from a machine says it, and a machine linked by two hubs holds the other hub's sessions under an id of the same shape.
  A machine from before it says none, and its own sessions keep its terms until it is updated.
- **One row per message and recipient.** Mail that crossed is stored on both hosts under one id (§6), so two hosts list
  it. The rows are matched by the message id and the recipient's address in the hub's terms. The hub's own row is kept:
  it opens on the hub, where the person answers or closes it as before. It takes `state`, `outcome` and `updatedAt` from
  the row of the machine its recipient is on, which is the authority on that row (§6, Receipts) and alone knows
  `running`. Mail between two machines, which the hub passes on and keeps no copy of, keeps the row of the machine its
  recipient is on. A row's `id` (the message) stays as it is, being every host's; its `root` is `<machine id>.<root>`.
  Which host a row comes from is read off its `root`, the hub's own never reading as a machine's (below).
- **Not the machine's own Inbox.** A machine's row its own person gave or has (`person` in the machine's terms: the
  machine's own window, not the hub's person, who is `session:<hub id>/person` there), and one held there for that
  person to act on, are left out. The hub shows nothing else of that computer's Inbox: its `mail.list` and `mail.held`
  are the hub's own, so such a row could be neither answered, closed nor released here, and would stand in the hub's
  Needs you as the hub's person's own. That person sees them in the machine's own window, as before.
- **Read-only opening.** `mail.thread` goes to the machine its `threadId`'s prefix names when what follows the prefix is
  itself a mail id (`<host>.m_…`, or an old `<host>.t_…`). A hub's own ids start with its host id, `hub-` and 8 hex
  digits, which is shaped as a machine id too: `hub-<8 hex>.m_…` is never read as a machine's chain, since `m_…` is no
  mail id. The hub asks it with `lookIn: true` (an addition, default false), so the machine reads nothing in it for its
  own person: read-only writes nothing. A machine from before it drops the field and reads what is its person's there,
  as opening it in its own window would. The machine's answer is named as the rows are and comes back with
  `lookIn: true` and `canReply: false`, so the Inbox offers neither reply nor close: the person's reply and Mark done
  are the hub's mailbox's (`mail.reply` and `mail.close` stay on the hub).
- **News.** A machine's `mail_changed` reaches the hub's windows with its `threadId` qualified, `toPerson: false` and no
  `arrived`: the window reads Tasks and its list again (each read coalesced) and the machine's chain if one is open, and
  raises no notification. What the machine's own Inbox holds is not news for the hub's person; mail to them reaches the
  hub's mailbox, which tells them itself (§7a).
- **A machine not reached is named.** A machine that is not reachable, or whose `mail.tasks` fails, is named in the
  answer's `unreached` (`{ machineId, name }[]`, an addition whose default is none), as `trash.list` names one, and the
  Inbox says under the list `Not listed: the tasks on <A>, <B>, which could not be reached just now.` `capped` is null
  unless a host capped its list; then it is how many open rows the merged list shows, counted once de-duplicated, as
  the window counts its rows.
- **An older machine is left out, unnamed.** A machine that answers `mail.tasks` "Unknown method" (a build from before
  Tasks) has none to list and is not named. Machines follow the hub's update, so such a machine is a passing state of an
  update, not one the person acts on; naming it as not reached would say it is down when it is not.

## 12. Mail held while a link is down (#2354)

A session that mails a computer whose link is down for a moment would have to notice a refusal, remember the message
and send it again, and most do not. So the sending host keeps it and sends it itself when the link is back, through the
outbox it already has for Centralu's own notices and reports (§6).

- **What is held.** A session's message or task (`MailAcross.send`, `sendTask`) to a session on a computer that is
  linked and not reachable now, mail to the hub's person included (the person's address is a session of the hub, §7a). Its copy is written at once (`sentAcross` with `held`), under the id `idFor` gives, with
  its one row undelivered and `held = 'link'` (`LINK_HOLD`; the column is free text, so no store step). The copy keeps
  what goes later: a task's depth and whether the Assistant gave it for the person (`agentDepth`, `hubAssistant`), a
  question's subject and choices. What a held reply answers is settled when it goes (`heldWent`), not before. The answer
  is ok and says the mail is held and goes when the link is back (`heldLine`, one wording for the mail tool, a
  delegation's notice, `sessions start` and the unread mail); ask_project answers
  `working` at once, as there is nothing to wait for yet. Still refused: mail from the person (they write in the
  Inbox, and a held message waits on its sender's mail tool), a computer no longer linked, an older build, a machine still
  connecting, a body that is too long with the line it goes with, and `parent` from a hub's child, whose address only
  the hub names, so there is no recipient to hold a copy for (§3).
- **Who acts on it.** The sender, never the person: the person's held list (`heldRows`) leaves `link` out, and a task
  held so is not in a machine's offer (`openTasksToward`), which would read it as lost there (§10). The sender's unread mail
  (`mail read`) lists it as held. However it ends before it goes, it ends one way: settled, a row is held no more and never goes
  (`linkHoldEnds`, in every store write that settles a row, also one the other side's receipts settle). So `handled` on it (`MailAcross.dropHeld`) withdraws a question or task as `mail done`
  withdraws one sent, and so do a stop or deletion of the child a held task is for and the sender going to the trash;
  a message no one watches is deleted, as nothing went. A withdrawal is told across as any is; a side that never got
  the message has no row to take it. `handled` is refused `busy` while it is going or once a send of it lost its
  answer, as it may be written there already; to replace it, the sender drops it and sends again (`mail send` with its
  id takes no new words). A task dropped or refused stands as ended (`LinkedTasks.standing`).
- **When it goes.** At a connect or any change (`retryOwed`, the one loop that passes what is owed to the other side), a
  held row whose side can take it now (reachable, and a machine past this connection's offer, before which it takes no
  mail) goes by itself if it was written less than `LINK_HOLD_MS` (10 minutes) ago, under its own id, one after another
  in the order written. Its words go led by when and on which computer they were written (`writtenLate`), so a reader
  knows it is late; this is in the text, so a build from before this shows it too. The other side writes it as any send (a second send of
  an id it has is taken as the one it has), and the row here is then delivered and no longer held. A refusal there, or a
  computer no longer linked, deletes the copy and tells the sender why, and that it may have arrived when a send of it
  lost its answer. An answer lost keeps it held, and it goes again
  under its id at the next connect whatever its age, since it may be written there already (`mayHaveGone`; kept in
  memory, so a restart judges it by its age again).
- **Older than `LINK_HOLD_MS`.** It does not go by itself: what was news when written may be out of date, and only the
  sender knows. The sender gets one Centralu notice for all it holds then (id, to whom, first line), with what to do per
  message: `mail send` with `thread` = its id sends it now, `handled` drops it. The rows are marked told (`told_at`:
  the sender was told what became of the row), so no row is named twice. Ten minutes covers a link that drops and comes
  back by itself, which is most of them; a computer off for the night is the case where asking first is right.
- **A sender gone to the trash** follows the rule for its mail not held (`partyGone`): a watched one, a question or a
  task, is withdrawn as above, the record one not held keeps, and is never sent; any other goes when
  the link is back whatever its age, as one not held is delivered, since no one is left to decide. Nothing stays held
  for it.
- **A restart.** Held rows are in the store, so they outlive this host and the other one. After a restart they go at the
  first connect, under the same age rule, measured from when each was written; a send is never made twice by this host
  at once (`sending`), and the other side takes a repeated id as the message it has.
- **App calls** across a link that is down are still refused (`awayRefusal`) and never replayed: a call may have effects
  its caller has to watch.
