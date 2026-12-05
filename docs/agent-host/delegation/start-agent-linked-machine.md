# Starting an agent on a linked machine

**On a linked machine** (#1038, `sessions/remote-agents.ts`). `sessions` start's `machine` (a linked machine's id or name) starts the
child on that machine, in its checkout of the project named (or of the caller's own project): the same `origin` remote on both
sides (`projects.origin`, compared by `gitRemoteKey`, so `git@github.com:me/app.git` and `https://github.com/me/app` are
one repository). No such checkout is refused with that machine's projects and their origins; two checkouts are
refused unless one has the caller's project's name; a machine that cannot be reached is refused as unreachable. The
caller's gates are the same (a session of a trusted project, not at the last level) and are read again after
the card. The card is `agent_start` with `machine`: it names the computer, is raised every time, and offers no
"always": a remembered consent is a row tied to two projects of this computer, and a machine's project has none (#700); it is bounded like a local start's setup
(`START_AGENT_SETUP_MS`). An `auto` caller's start raises no card where the machine takes `auto` from this computer
(#1273): the hub asks it first (`host.hubAuto`, its "Allow auto from a linked computer" switch); a machine whose switch is
off gets the card, which says why the child runs under `normal` (`autoWithheld`). The child
is made over the link (`agents.createSession` there) under the caller's preset capped at `normal` (as the Assistant's create_session
over a link, #838, which carries an `auto` one the same way) with the caller's preset carried beside it (`fromHub`), which the machine turns into `auto` only for
an `auto` caller while its switch is on, read again at that start (`presetFromHub`); a child made without a card that
did not get `auto` (the switch went off meanwhile) is deleted before it is given its task. The machine marks it
`startedFromHub`, and its header shows its preset there and on the hub unless it is `auto`, the default (its sidebar row stopped showing it: the tag was noise, owner 2026-11-05; the header too, 2026-11-12, #2213). It is made with the model and effort chosen (the remembered choice, or the person's for the difficulty) and a worktree
when asked (the machine's own rules apply: a worktree needs a project trusted there). It stands at level 1 of that project there, as a
session another project's session started ([tool-profiles.md](../tool-profiles.md) "Levels").
**The limits are the hub's** (#2621). A machine judges its sessions' starts by its own preferences, and a headless one
(`serve`) has no window to change them, so the hub tells every machine how many levels a project may have (`agentDepth`) and when agents
compact (`HUB_SETTINGS`, `links/hub-settings.ts`), as a change of the machine's preferences at every connect and when one
changes on the hub (`offerHubSettings`). **The hub on the link governs** (`setPreferences`, #2632): linking a machine
means it runs under the hub's settings.
- A host takes its hub's offer whatever stamp it holds, and hands it on to its own machines. So a replaced hub (a new
  computer, a reset data folder) whose settings were never changed reaches every host below it, and a host linked to
  two hubs takes whichever offers last.
- **A change made on a host that has a hub is replaced at that hub's next connect**, on a host in the middle of a chain
  as on one that links no machines; meanwhile it reaches the host's own machines.
- The loop guard: an offer carries the time and host id of the change it holds (`HubSettingsStamp`) and the hosts it has
  passed through (`via`), each host adding itself as it hands it on. One whose path names this host came round a loop of
  links, and is taken only if strictly newer than the stamp held here; the stamp held here already goes no further. One
  that has passed through `HUB_PATH_MAX` (16) hosts is refused, and a longer path does not parse.
- **Two hosts that link each other**: each is the other's hub, so the first link to connect governs, and both settle on
  its settings, whichever was changed later; nothing loops. Changes made on both while linked settle on one of them. Telling
  such a pair from a hub above would need each host to know its machines' host ids at boot, a store change not made for a
  setup this rare (#2632).
- A change made on a host that links machines is stamped at that time, after any it holds; one made on a host that links
  none drops its stamp. A hub that never changed them offers them stamped at time 0.
- Older builds: a host from before `via` (#2621) sends none, and its offer is taken as its own; it takes only a strictly
  newer stamp itself, so it still holds a replaced hub's unchanged settings off the hosts below it. A hub from before
  stamps sends none either: its offer is taken, drops the stamp held here, and is not handed on.

Only network remotes match (`gitRemoteKey`), and a refusal names repositories, never the addresses as written. Its
task is the caller's text, sent as mail. Standing instructions for the project's sessions are its AGENTS.md, which the
checkout there carries; Centralu keeps none of its own (the project setting went, owner 2026-12-05).

**Its work is mail** (design §6). The start's task crosses the link as `host.mail` with a `task` (`LinkedTasks.send`,
`MailAcross.sendTask`): the machine writes it under the id the hub picked, from the caller's address, as mail that needs the
child's reply, and its own delivery gives it to the child; the hub keeps its copy under the same id. The child's reply crosses
back as mail answering it and wakes the caller like any mail; a report an older machine still sends settles the copy
(`mail/across-receipts.ts`). A machine whose Centralu takes no tasks from this hub is refused before the card, with a line to
update it there; a task the machine did not take answers its error as it is (owner 2026-12-05). The hub records the child
(`remote_agents`, an app setting: the machine's session, its caller, machine, name, tool, project, worktree branch, preset). The
`sessions` actions work on it through the link, by its `<machine>.<short id>`: `find` lists it with its machine and state, `read`
reads it there, `stop` stops its turn (`agents.interrupt` there, with `by`, the caller's mail address), which settles the mail it
owed and tells each sender why, naming the caller (W19, design §5.7), and `archive` moves it to that machine's session archive.
**`archive` takes the worktree made for it there too** (#1161 item 3,
`agents.deleteAgentChild` on that machine, `WorktreeSessions.deleteHubChild`), when nothing would be lost by it. Only
that one: a worktree Centralu made (`worktree.base`) on the branch the hub's record names, for a session another
session started, so never the project's own folder, a worktree session of the person's, or
one a child started without a worktree.
Only when nothing is lost: nothing uncommitted in it, and every commit of its own (its checkout's `HEAD` and the branch
made for it, which the agent may have left) on a remote-tracking ref or the trunk (`gitUnpublishedCommits`); a branch
pushed from there passes, a commit only there does not. Then it goes as a local child's does (`cleanUpWorktreeChild`:
its recovery snapshot in the session archive, the worktree and the branch removed). Otherwise the session still goes to the session archive,
the worktree stays, and the answer says what was left and why ("it holds 2 uncommitted files", "it has 1 commit that no
remote and not the trunk has: push …", work still running there, another session in its folder). A folder already gone
is said in the cleanup's own words (#715: its branch kept when it holds commits the trunk lacks), never as "nothing was
unpushed"; an archive asked again finds the session gone and says so. A turn the hub just
stopped is waited out for up to 10 s first (`STOPPING_WAIT_MS`), as the cleanup refuses a session still in its turn. A
machine whose build lacks it answers "Unknown method": the hub archives the session there without the cleanup and says the
worktree stays because of that build. A local child's worktree goes with its archive (#608). A card on that machine is the person's
there, as every card is (#2633): no caller answers it, whatever its preset, even when its child runs under `auto` there.

The person may use the same session on that machine (#1038 review, RV13): a turn belongs to no one, and nothing of the
person's turn there reaches the caller but what `sessions read` shows of it. A link that drops loses nothing: a reply the
machine could not pass on stays undelivered there and goes at the next connect. The paths its answer names are that machine's, and none is made readable here.

A hub restart loses nothing of it: the task and its copy are in the two mailboxes. A handoff gives the child to the heir, and the task its caller gave
it with the caller's other mail (`Handoffs.handOver`); the machine is told whose it is now (`host.mailMove`), so the reply goes to the
heir. A child deleted there, or whose
machine was removed, while the hub could not see it is cleared by `sessions` find and archive; the caller's session archive clears its
children's records, and a handoff gives them to the heir. In the sidebar it stands in that machine's project, among
the sessions there and with a way back to its caller in the header's ⋯ menu (#2213), since a project on another machine is a project of its own
(#1416). The caller's row carries no pointer to it (owner, 2026-10-26: a count on the caller's row was noise); the child keeps its
row, its way back and its inbox entry. The hub names the
caller as its `askedBy` in that machine's rows and owner events (`LinkDeps.ownerOf`, `LinkedHost.remoteAgentParent`)
and sends `session_owner` when it records the child, hands it to an heir, or forgets it with its caller; the mark
follows `askedBy`, so it moves with the heir and goes when the caller does.
