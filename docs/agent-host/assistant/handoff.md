# What a handoff carries, and what it leaves (#693, #738, #1475, #1638)

A handoff (`createSession` with `handoff.fromSessionId`, the session handoff of domain-model §1.1) that left the
original's children where they were would have their replies go to the original, which the person stopped working in
(and usually deletes next), and the new session could not stop or archive them, since only the starter may. The new
session takes the original's children over as it is created, before its first turn reads the note
(`HandoffChildren.moveChildren`, `sessions/handoff-children.ts`, owner decision on #693), and its apps with them (#1638).

| The original's | Carried to the new session | Left with the original |
|---|---|---|
| Children: sessions it started, here, in another project or on a linked machine | **Every** one, finished ones too (#738, #1475): `askedBy` and `parentSessionId` where they name the original; a linked machine's child by `RemoteAgents.moveCaller` | A child the original starts **after** the handoff stays until the original is removed (below) |
| Start cards still standing (#673) | Moved: the card closes in the original and stands in the new session, and an approval starts the child for it | Withdrawn, not moved, when the original is being removed |
| Mail | Kept original: what the moved children sent it, and the needs-reply mail it sent them (their task mail included), so their replies go to the successor (`Handoffs.handOver`, fact `handedOver`). Removed original: every unsettled row and unread mail it holds | The rest of an original that stays, which is still there to read and answer it |
| Its apps (`session_apps`) | **Copied**, before the new session's process starts, except an "Allow once" answer, which is copied only when the original goes | Its own copy |
| The note, the name and the preset | The note is the new session's first message; it takes the original's settings, preset and star | The conversation and its history |
| The original itself | | It stays, unless the window removes it as a last step (`removesOriginal`, the window's default since #1477). `handoff_session` never removes it |

- **Scope** (`kept`, `goes`, `removed`). A handoff that removes the original says so at creation (`handoff.removesOriginal`:
  `goes`), and all its unsettled mail moves in the same transaction; the window removes the original as a separate,
  last step, so if that fails both sessions stand and the children are with the session the person works in. **An
  original removed later** (a handoff that kept it, then an archive or delete) gives what it still has to the session
  that inherited its handoff, in `trashSessionOnce` (`sessions/session-trash.ts`, scope `removed`): the children it
  started after the handoff and its mail. The heir is the newest live session whose handoff marker names it
  (`Store.handoffHeirs`); successors being removed pass on to their own. The heir is told in its conversation (a
  `notice`), and poked when unread mail moved to it. A removed session that never handed over leaves its children on
  their own.
- **Mail across a link.** A moved task mail to a child on a linked machine is repointed here and the machine is told
  whose it is now (`host.mailMove`), so the reply goes to the heir.
- **The apps are copied, not moved, and before the process starts** (#1638). What moves is what one owner must hold (a
  child, the mail it owes or is owed, a standing start card), since two owners would act twice. An app is a capability, not work: two sessions can
  hold the same one, every call records the session that made it, and an original that stays may still be used, so it
  keeps what it can use. A deleted one forgets its own (`AppAccess.forget`). The copy is the original's stored list
  `session_apps:<id>` (`AppAccess.carry`), so each app keeps its server name and its consent (`always`, `auto`, `none`) as
  it was. **An "Allow once" answer is not copied** unless the original goes (`removesOriginal`, the person's own action,
  so the copy is in effect a move): it was for that attachment only (`dropOnce`), and a second holder without a card would
  outlive the moment it was given for. Using that app again in the successor may ask the person. What the new
  session may use is read again on every count under **its own** preset, trust and the person's consent, as for any
  session that holds them: `auto` counts only while the new session is `auto`, a revoked "always" takes the app from
  it, and the apps of its own project come from the project as before. The copy runs in `createSession` ahead of the
  adapter's start, not inside `moveChildren`'s transaction: Claude reads its servers as it loads, and a Codex thread
  fixes its servers at `thread/start` (the app server's `config/mcpServer/reload` takes no parameters, so it cannot carry a
  server that only this thread's start config holds, and a thread with no turn yet has no rollout to resume), so what is
  counted at the start is what the session has. The checks of what an app may see (the session's role and preset)
  are read from the host's record of sessions, which does not have the new one until its row is saved: `starting`
  (`SessionAppWiring`) gives them for that time, built from the same role and preset the row gets. A start that fails
  deletes the copied list again (`sessionGone`), so no row is left for a session that never was.
- **The note** opens with a section listing what moved: name, state (working, waiting on a card, finished), handle, and
  what the new session can do with it (stop and archive a child it now started; read another project's session; answer
  a standing card). Finished children of the original's own project are one count with the `sessions find` call, so the
  note stays short. Moved mail is listed by its first line and id. The opening message is the window's and is not changed.
- **An original that stays** is told in its conversation what went to whom (a `notice`, with `handedOffBy`'s words when
  the Assistant handed it off). Its later `sessions` stop or archive of a moved child is refused as of a session it did
  not start.
- **Who may hand over** is not checked here: `moveChildren` trusts its caller. Two callers reach it through
  `createSession`: the person's handoff (the window's RPC) and the Assistant's `handoff_session`, after
  `HandoffFlow` has checked its authority over the original ([handoff-session-and-projectless.md](handoff-session-and-projectless.md)). Any other agent-facing path must check its
  authority the same way first.
- **Atomic**: everything stored moves in one transaction (`Store.moveChildren`); the host's memory follows after the
  commit, with no await in between. A crash before the commit leaves every link on the original, after it every
  link on the new session, so a host taking over after a swap or a restart reads one owner (the mail rows). If the store refuses,
  nothing moves and the note lists nothing.
- **Where the state lives**: `ChildOwnership` (`sessions/child-ownership.ts`) holds the standing start requests (in
  memory only: a host restart ends them, design §5.7) and what a handoff gave away; `moveOwner` moves them. What a
  session owes, and to whom, is the mailbox's, moved by the mail's one move (`Handoffs.handOver`).
- **The windows** hear `session_owner` (the session's `askedBy` and `parentSessionId` now) and hang the child under
  its new owner; a linked machine's event is qualified (`Qualifier.event`) and patched into the hub's mirror.
