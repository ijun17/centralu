# Starting a session in another project (#371 part B)

`sessions start` with `project` is the one way a session acts outside its own project: it starts a new session in the
named project, whose report comes back to the caller by mail ([tool-matrix.md](tool-matrix.md), the role table's
`startsIn`). The Assistant starts in any project at once; every other session goes through the controls below. Under
`auto` the consent card is open and logged; the agent depth is not (#867), it binds under every preset.

- **The person's consent per pair of projects**, asked as a card in the caller's session the first
  time a session of X starts one in Y (`ensureProjectAccess`, kind `delegate`); only "always" is remembered (store
  `project_consents`), and Settings revokes it. Without consent nothing starts and no task is delivered.
  The card is the boundary, not the tool's description: a caller steered by injected text can at most raise a card.
  The card's names (projects, the machine, an app) are JSON-quoted on one line, as the handoff card's
  are, and the task is one line that says how many characters it has in all when it is cut at 160 (#838): a name
  could otherwise read as the card's own words, and a cut task looked like the whole of it. A same-project start's
  card quotes its project and branch the same way. A session of no project (an Assistant's child) has no pair to
  consent for, and is refused.
- **Never above the caller.** The new session runs under the caller's own preset, never a higher one
  (`createdPreset`), so no session gains in another project what its own preset withholds. Its approvals stand as
  cards in that session, and it works under the target project's own settings and trust. The task arrives framed as
  sent by another session, never as the person.
- **The agent depth** (#867). The new session works one level deeper than its caller while its task is open (the
  delegation the start records), so at the default depth of 1 it cannot start agents of its own, and two projects
  that consented to each other cannot pass work back and forth through new sessions without a person. No preset opens
  it. The same holds across machines (#838 item 12): the asking side sends the depth the asked session works at, the
  caller's depth plus one, with the task (`host.mail`'s `task.depth` from a hub, `hub.askProject`'s `depth` from a
  machine, #1948 step 6); the task keeps it (`facts.agentDepth`, written by the receiving host), and the session counts
  it from the delivery that gives it the task until that turn ends (`hubAskDepthKey`), so it refuses to start agents
  as one started on its own machine would. A machine or hub from before #838 neither sends nor reads it: there, a
  linked ask still counts the asked session as one the person started.
- **Trust** (owner decision 2026-10-11, #382; #2643). No session starts in a project the person has not trusted
  ([project-trust.md](project-trust.md)), so an untrusted project is never a target, and a session of one cannot be
  the caller either. A delegation out of a project that lost trust mid-turn is refused (`refusesDelegation`,
  [mailbox-and-requests.md](mailbox-and-requests.md)).
- **The caller's start.** The new session is an ordinary session of the target project, visible in its sidebar
  with its own Stop. `askedBy` names a same-project starter only, so the caller is recorded as its starter apart
  (`started_by:<id>`): `sessions stop` and `sessions archive` are the caller's, as for a child it started
  ([start-agent.md](start-agent.md) "Ownership"), and more work goes to it by `mail send` as work, reported to the
  caller ([approvals.md](approvals.md)). Every check that would refuse the start (trust, depth) runs before the card.
- **The report is someone else's words**, quoted for the caller like any session's.
- **No file comes back with the report.** A path the report names opens nothing for the caller: reading outside its
  own folder goes through its CLI's own rules, as any path does (Claude asks the person first; Codex does not restrict
  reads at all, so for a Codex caller the residual is the same as any Codex read).
- **Residual:** within an allowed pair, the task text comes from the calling model, so injected text
  in the caller's context can reach the target project as a task. The target's approvals, the
  visible session and Stop are the controls left; revoking the pair ends it.

## A linked machine's session asking this computer (#550)

The reverse direction of linked machines ([plans/remote-hub.md](../plans/remote-hub.md) §12.7). The plan treats a linked
machine as the less trusted side: a compromised server must not reach the person's computer by default (remote-hub.md §3.2). So:

- **Off by default, per machine, on this computer.** Only the hub's Settings → Machines turns it on, and the switch is
  read at every call; off refuses at once and forgets the pairs. It is stored on the machine's row and goes with it.
- **An allowlist of two calls**, `hub.projects` and `hub.askProject`, answered only through the handler the hub's link
  to that machine was given. A machine cannot reach any RPC method, the router, a session's conversation, a file, an
  app or the Assistant through it; anything else is "Unknown method". The machine is the link's own, never what a
  call says, and at most 16 of its calls run at once. A build without the handler drops such a call.
- **Mail is the one exception to the switch** (#2067, owner decision 2026-11-09: every agent may mail every other,
  across machines): `hub.mail`, `hub.mailRows` and `hub.find` are answered whatever the switch says. A message is
  written by the recipient's host through its one send, guards included, from the sender the link names (a machine's
  session is qualified with the link's machine id, never with what the call says), and the recipient reads it as
  another session's text, never as the person's (`cite` is refused across). A machine's notice is that machine's
  message, never the hub's Centralu's, and is taken only for a session that mailed one of its sessions. A machine may tell what became of mail only
  for rows of its own sessions, read off the message stored on the hub, never off the sender the row names: a receipt
  only for its session's own row, a withdrawal only of its session's own message. A hub's rows are checked the same way
  on the machine. On the machine, `host.mail` and `host.mailRows` are taken only on a connection a hub
  offered on, and only from that hub's addresses. Mail out of an untrusted project is refused across rather than held.
- **Work across a link is mail too** (#1948 step 6, [plans/linked-mail.md](../plans/linked-mail.md) §10): a hub session's
  task to a machine's session comes by `host.mail` with `task`, on a connection that hub offered on and from its own
  addresses, and the machine gives it and reports it as its own mail. `forPerson`, the hub's word that its own Assistant
  gave the work, is read only from the hub of that link and only with that origin: the task then reads
  there as the person's request, as the Assistant's own does here. A task handed over in a handoff never carries it, plain
  mail never does, and a machine has no way to send it to a hub. The Assistant is this host's own session only, never a
  session of another computer with the same id (#2274). A report comes back by `hub.mail` with `report`, taken only from
  the machine the hub's copy of that task went to; another machine's is refused and logged, and nothing is written. The
  other way, a hub's report on a machine's session's ask comes by `host.mail` with `report`, taken only from the hub
  that machine's copy of the task went to, on that hub's link; another hub's is refused and nothing is written.
  `host.mailMove` moves only open tasks a hub's own session gave there, to another of that hub's sessions, and marks
  them handed over; anything else is refused and logged. **Residual:** a hub may say `forPerson` of any send of its
  own; a hub already writes the person's answers on its machines (`host.mail` from `person`), so this gives it no
  right it did not have.
- **The hub's card for each pair**, raised in the hub's session that would get the task, so only the hub's windows can
  answer it, and raised whatever that session's preset: `auto` there answers no card of another machine (#550 review).
  It names the machine and the asking session there, quoted on one line;
  turning the switch off closes it. Approving it is remembered for the
  pair until withdrawn (owner decision 2026-10-18): the person approves each session of the machine once per project.
- **The rules of a start here** for what runs, but on an existing session: an existing ordinary session only, never created; a busy one gets
  the task as mail, held until it can take it (#1948 step 6), as one here does; the task from that session on that machine
  (its address here, `<machine>.<id>`), never as the person or an Assistant (so a session that directs would get it as
  someone else's words); the agent depth counted across the link; the switch going off withdraws its tasks not given
  yet; once the pair is approved, the
  target session works under its own preset, trust and approvals (its `auto`, if it has it, then applies to its tool
  calls, never to the pair's card); the answer cut to size; paths in it listed on the machine and none opened.
- **Residual:** the machine names the asking session itself. A compromised machine can use any pair approved for any of
  its sessions, and so reach every project of this computer that a session of that machine was approved for; that is
  what the switch and each approval consent to, and withdrawing a pair or turning the switch off ends it. While the
  switch is on, it can also raise this computer's card as often as its calls allow (16 at once), under names it chose;
  the card says which machine asks, and turning the switch off refuses every call from then on. The task text
  is the machine's agent's words, as for any start in another project (the residual above). The machine reads its own trust and depth gates
  before it asks; a caller there losing trust while this computer's card stands does not withdraw the card.

JSON framing prevents ambiguous transcript-line assembly; it does **not** make text safe
for an LLM to obey or eliminate prompt injection. Tool scopes and typed approval checks
remain the deterministic authorization boundaries.
