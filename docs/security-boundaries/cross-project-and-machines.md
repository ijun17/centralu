# Starting a session in another project (#371 part B, owner 12-05 B-21)

`sessions create` is the one way a session acts outside its own project: it starts a new session at the top level of
the named project, whose report comes back to the caller by mail ([tool-matrix.md](tool-matrix.md), the role table).
Only the Assistant's call starts one. The agent depth binds under every preset (#867).

- **Only the Assistant** (owner 12-05 B-21, 2026-12-11 #2677). Every session is shown `create`, but another session's
  call starts nothing: it sends the Assistant an ask from that session with the call in it, as that session could write
  itself, and the Assistant decides (owner 2026-12-13, #2829). A caller its own starts are refused for (its project
  untrusted, gone) asks nothing. `create_sub`, every session's, takes no `project`. A linked machine's project is another project whatever its `origin`: no two
  folders are taken to be one project. `create_sub` with `machine` makes a new place of the caller's own project there,
  with no card, like any start on a machine (#2813)
  ([start-agent-linked-machine.md](../agent-host/delegation/start-agent-linked-machine.md)). A session of no
  project (an Assistant's child) starts only children outside any project (provisional). No card asks for the pair of
  projects, and a stored `delegate` consent lets nothing and is not listed. A caller steered by injected text can
  at most mail the Assistant, which the person talks to.
  The card's names (projects, the machine, an app) are JSON-quoted on one line, as the handoff card's
  are, and the task is one line that says how many characters it has in all when it is cut at 160 (#838): a name
  could otherwise read as the card's own words, and a cut task looked like the whole of it. A same-project start's
  card quotes its project and branch the same way.
- **Never above the caller.** The new session runs under the caller's own preset, never a higher one
  (`AgentStartFlow.startAgent`), so no session gains in another project what its own preset withholds. Its approvals stand as
  cards in that session, and it works under the target project's own settings and trust. The task arrives as mail
  sent by another session, never as the person.
- **Levels** (#2633). The new session stands at level 1 of the target project, as one the person started there; what
  bounds a chain is that a session at the last level starts no session anywhere ([start-agent.md](start-agent.md)).
- **Trust** (owner decision 2026-10-11, #382; #2643). No session starts in a project the person has not trusted
  ([project-trust.md](project-trust.md)), so an untrusted project is never a target, and a session of one cannot be
  the caller either: the start gate reads trust before any card (`agentStartGateError`), and the child's own start
  reads it again where its session is made (`SessionStarts.untrusted`), so a card allowed after the trust was taken
  away starts nothing; the card needs no withdrawal of its own.
- **The caller's start.** The new session is an ordinary session of the target project, visible in its sidebar
  with its own Stop. `askedBy` names a same-project starter only, so the caller is recorded as its starter apart
  (`started_by:<id>`): `sessions stop` and `sessions archive` are the caller's, as for a child it started
  ([start-agent.md](start-agent.md) "Ownership"); mail to it is plain mail, never a task, so only the start's task is
  reported to the caller (#2633). Every check that would refuse the start (trust, depth) runs before the card.
- **The report is someone else's words**, quoted for the caller like any session's.
- **No file comes back with the report.** A path the report names opens nothing for the caller: reading outside its
  own folder goes through its CLI's own rules, as any path does (Claude asks the person first; Codex does not restrict
  reads at all, so for a Codex caller the residual is the same as any Codex read).
- **Residual:** the Assistant's task text comes from the Assistant's model, so injected text in its context can reach
  the target project as a task. The target's approvals, the visible session and Stop are the controls left.

## A linked machine's session reaching this computer (#550, #2067)

The reverse direction of linked machines ([plans/remote-hub.md](../plans/remote-hub.md) §12.7). The plan treats a linked
machine as the less trusted side: a compromised server must not reach the person's computer by default (remote-hub.md §3.2). So:

- **A machine asks this computer for nothing but mail and apps.** It has no ask into this computer's projects (`hub.projects`
  and `hub.askProject` are methods a hub does not have, [protocol.md](../protocol.md) §3.2), and no switch or card per
  machine for one: a machine's session reaches a session here by mail, like any session. What it may call is an allowlist (`ReverseCallTable`, links/reverse-calls.ts),
  answered only through the handler the hub's link to that machine was given: `hub.mail` and `hub.mailRows`,
  and its apps' `hub.apps`, `hub.appCall`, `hub.appCancel`, `hub.appNotice` and `hub.approveAppCall`. That last asks the person here
  about a hop of an app chain on the machine, only for a session here with an app call into that machine open or ended within
  an hour (`LinkedApps.calledInto`); for any other session it is refused and raises no card. `host.approveAppCall`, the hub's ask
  of a machine, follows the same rule there. A machine cannot reach any RPC method, the
  router, a session's conversation, a file or the Assistant through it; anything else is "Unknown method". The machine is
  the link's own, never what a call says. A build without the handler drops such a call.
- **Mail** (#2067, owner decision 2026-11-09: every agent may mail every other, across machines) has no switch. A message is
  written by the recipient's host through its one send, guards included, from the sender the link names (a machine's
  session is qualified with the link's machine id, never with what the call says), and the recipient reads it as
  another session's text, never as the person's. A machine's notice is that machine's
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
- **Residual:** the machine names the sender of its mail itself, within its own sessions. A compromised machine can mail
  any session here, as its own agents' words and never the person's, through the guards of the one send; what it writes
  is read as another session's text.

JSON framing prevents ambiguous transcript-line assembly; it does **not** make text safe
for an LLM to obey or eliminate prompt injection. Tool scopes and typed approval checks
remain the deterministic authorization boundaries.
