# Starting an agent on a linked machine

**On a linked machine** (#1038, `sessions/remote/remote-agents.ts`). `sessions` create_sub's `machine` (a linked machine's id or name) starts the
child on that machine, in a new **place** of the caller's own project, made for this start alone (#2677, owner
2026-12-12): nothing on the machine is taken to be the project, by its `origin` or anything else. A session in no
project (the Assistant, or a projectless child of it) has none to make a place of and is refused (`machineNeedsProject`);
the Assistant's refusal points to `create` in a project there.

- **What a place is.** A new folder `<worktrees>/places/<id>/<project name>` in that machine's Centralu worktrees folder,
  holding a clone of the project's `origin` on a new branch (`agentBranch`, as a local worktree's), registered there as a
  project named as the hub's, trusted, with the record `place_of:<id>` of the hub and project it was made from
  (`places.make`, `ProjectCreation.makePlace`). A linked machine is the person's own device, so a place of a trusted
  project is trusted with no card or trust step there; the hub asks only for a project it trusts, after its start gate.
  That gate is the start's, so `places.make` is a link's method (`rights: 'link'`): the limited credential cannot have
  a hub make a place of any address directly.
  Every name a session there shows is the project's (the place's folder is named for it), and the start's answer says
  what the place holds: `its worktree is a new clone of <repository>, branch <branch> from <base>: commits not pushed
  from this computer are not in it`. The repository is said by `gitRemoteKey`, never the address, which can carry a token.
- **What it is made by.** One method, a clone of `origin` (`cloneOfOrigin`, `sessions/remote/place-copy.ts`); no setting
  or argument picks another. A project it cannot copy is refused before anything is asked or made: not a git
  repository, no `origin`, or a local folder as its `origin` (`cannotCopy`). An http(s) `origin` is sent with no user or
  password in it (owner 2026-12-12, Q-A): a token written into the address never leaves this computer, and the machine
  clones with its own sign-in; with none, its clone fails in its own words (`cloneFailed`). An ssh `user@` (scp form or
  `ssh://`) is how ssh signs in, not a secret, and is sent as it is.
- **What a start leaves.** A clone that fails there leaves nothing (the folder goes, no row is written) and is answered
  in that machine's sentence (`cloneFailed`), which names the repository, never the address. A host stopped while
  making a place leaves it to its next start, which removes it (`sweepUnfinishedPlaces`, by its record still marked begun with no row). A start that fails after its place was made (the session could not be
  made) leaves a place no session is in, which that machine's next start settles as below. A machine whose build has no
  `places.make` answers that it does not know the method: the start is refused as one of an older Centralu (`older`).
- **Its apps never run there** (owner 2026-12-15, #2932). The app files come with the copy, but a project's apps run only
  from the hub's own project folder: the machine holding a place never scans, watches, lists, starts or resumes an app in
  it (`ProjectRegistry.appRoots`, the project rows that are not places, is all the app runtime reads). One rule says what a
  place is, for this and for settling (`isPlace`, projects/places.ts): a project row with a `place_of` record, or one with a
  uuid id whose folder is inside this host's `places/<id>/`, as a #2837 build left the places it kept. An agent in a
  place reaches its project's apps on the hub, through the link (`hubAppCalls`).
- **When no session is in it any more** (owner 2026-12-12, #2677 D2). The machine settles a place once the last live
  session in it is archived, by any door (the hub's `sessions archive`, either window), after the archive has answered,
  and at each of its starts for every place no session is in (one whose sessions were archived before, or whose start
  failed): `settlePlace` (projects/places.ts), through `ProjectDeletion`. It goes, project, record and folder, when nothing
  in it could be lost, as an archived session's worktree is removed (`WorktreeSessions`) but over the whole clone, which goes
  whole: a clean tree, no worktree of the clone, no commit that no remote has on any ref or HEAD (a detached HEAD, a tag
  and the stash included), and no session working in it; what git ignores (`.env`, build output) goes with it, as with a
  worktree. The folder is first moved aside whole (`places/.gone-<id>`). Windows refuses to move a folder something inside is
  watched or held in, and a window watching a place's folders holds its whole root, so the host first lets go of the
  folders windows watch in that place alone (`ProjectFiles.releaseWatchers`), watching them again if the place stays
  (#2932). A move something else still holds (the archived session's process
  and its children, still ending) is tried again for about ten seconds (`moveAside`); one that still cannot be moved leaves
  the place as it was, kept, for the next archive or start to try again, and one a stopped host left aside goes at its next start. Otherwise it is kept as a place, its record and trust as they were (owner 2026-12-15, #2920: a place never becomes
  a project of its own; #2837 had let its record go, which drew it as that machine's project). A kept place is settled again
  as any later session on that machine is archived (`ProjectDeletion.settleAfterArchive`, the places this host kept) and at
  each start, so it goes once its reason has (a leftover worktree removed, its commits pushed). At each start a project row
  with a uuid id whose folder is inside this host's own `places/<id>/` and that has no record (one a #2837 build let go of)
  is settled as the place it was made as; kept, it stays a project of that machine, since what it was made from went with
  its record, and is tried again at the next start. Nothing is said to the session that archived it; the machine's log has
  a line either way. A local worktree's archive removes nothing, so this is a rule
  of places alone. A machine whose build has no D2 keeps its places as before.
- **The hub's view.** The place's `ProjectInfo.placeOf` names the hub and its project; the hub passes it on to its
  windows only for a place of its own project (`Qualifier.project`, by `LinkDeps.hubSelf`), and to `sessions find` as
  `LinkedProject.placeOf`: both draw the place inside that project (`sidebarProjectOf`). Deleting the project on the
  hub, or removing the link, leaves its places on the machine, each settled as above once no session is in it;
  meanwhile the places of that project share one block, named as the project, with their machine's badge.
- **The view on the machine that holds the places** (owner 2026-12-15, #2920). Its window has no project of the hub, so
  the places of one hub project share one block there: named as the project, with the hub's name as its badge
  (`ProjectInfo.placeOf.hubName`, the name the hub had when the place was made; a window of an older host gets none
  and draws no badge), every session of those places inside it, keyed by the hub and its project so its fold stays as
  the places come and go (`sidebarProjectIdOf`, `blockProjectIds` in ui/src/store/names.ts). The block has no
  actions menu, no apps, no tooltip and no drag: each of those acts on one project, and the block stands for several
  places (a new session in a place is the hub's `create_sub`). `sessions find` lists them under one heading, the first
  place's (`placesInto`, tools/sidebar-list.ts).
- **A linked project named.** The Assistant's `create` in a linked machine's project is made in that project as it is,
  on its machine, with no card and no place.

A machine that cannot be reached is refused as unreachable. The
caller's gates are the same (a session of a trusted project, not at the last level). No card is raised, under either
preset (owner 2026-12-12, #2813): a linked machine is the person's own device, so a start that needs none here needs
none there. The child
is made over the link (`agents.createSession` there) under `ask` (`REMOTE_PRESET`; as the Assistant's create_session
over a link, #838, which carries an `auto` one the same way) with the caller's preset carried beside it (`fromHub`), which the machine turns into `auto` only for
an `auto` caller while its switch is on, read again at that start (`presetFromHub`); the start's answer to an `auto`
caller says which it got and why (`autoNote`). A child made above its caller as the caller is then (it left `auto`
meanwhile) is deleted before it is given its task. The machine marks it
`startedFromHub`, and its header shows its preset there and on the hub unless it is `auto`, the default (its sidebar row stopped showing it: the tag was noise, owner 2026-11-05; the header too, 2026-11-12, #2213). It is made with the model and effort chosen (the remembered choice, or the person's for the difficulty) and a worktree
when asked (the machine's own rules apply: a worktree needs a project trusted there). It stands at level 1 of that project there, as a
session another project's session started ([tool-profiles.md](../tool-profiles.md) "Levels").
**The limits are the hub's** (#2621). A machine judges its sessions' starts by its own preferences, and a headless one
(`serve`) has no window to change them, so the hub tells every machine how many levels a project may have (`agentDepth`) and when agents
compact (`HUB_SETTINGS`, `preferences/hub-settings.ts`), as a change of the machine's preferences at every connect and when one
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

Its task is the caller's text, sent as mail. Standing instructions for the project's sessions are its AGENTS.md, which
the place's clone carries; Centralu keeps none of its own (the project setting went, owner 2026-12-05).

**Its work is mail** (design §5, §6). The start's task is mail from the caller that needs the child's reply, sent across the link
as every mail across is (`LinkedMail.send`, `MailAcross.send`, `host.mail`): the machine writes it under the id the hub picked,
from the caller's address, and its own delivery gives it to the child; the hub keeps its copy under the same id. The child's reply
crosses back as mail answering it and wakes the caller like any mail. A task the machine did not take answers its error as it is
(owner 2026-12-05). The hub records the child
(`remote_agents`, an app setting: the machine's session, its caller, machine, name, tool, project, worktree branch, preset). The
`sessions` actions work on it through the link, by its `<machine>.<short id>`: `find` lists it with its machine and state, `read`
reads it there, `stop` stops its turn (`agents.interrupt` there, with `by`, the caller's mail address), which settles the mail it
owed and tells each sender why, naming the caller (W19, design §5.7), and `archive` moves it to that machine's session archive.
It goes through that machine's `agents.deleteSession`, so its worktree is treated as a local archive treats one (one archive rule, design §6). A card on that machine is the person's
there, as every card is (#2633): no caller answers it, whatever its preset, even when its child runs under `auto` there.

The person may use the same session on that machine (#1038 review, RV13): a turn belongs to no one, and nothing of the
person's turn there reaches the caller but what `sessions read` shows of it. A link that drops loses nothing: a reply the
machine could not pass on stays undelivered there and goes at the next connect. The paths its answer names are that machine's, and none is made readable here.

A hub restart loses nothing of it: the task and its copy are in the two mailboxes. A handoff gives the child to the heir, and the task its caller gave
it with the caller's other mail (`Handoffs.handOver`); the machine is told whose it is now (`host.mailMove`), so the reply goes to the
heir. A child deleted there, or whose
machine was removed, while the hub could not see it is cleared by `sessions` find and archive; the caller's session archive clears its
children's records, and a handoff gives them to the heir. In the sidebar it hangs under its caller, inside the caller's
project, since its place is a copy of that project and not a project of its own (#2677, `sidebarProjectOf`); its row
carries its machine's badge (owner 2026-12-07, B12), and `sessions find` lists it there too, its line ending `· on <machine>`.
The place has no row of its own while that project is listed; once it is gone the places of that project share one block,
named as the project, with that machine's badge (#2920). Its session header's ⋯ menu keeps the way back to its caller (#2213). The caller's row carries no
count of it (owner, 2026-10-26: a count on the caller's row was noise); the child keeps its row, its way back and its inbox entry. The hub names the
caller as its `askedBy` in that machine's rows and owner events (`LinkDeps.ownerOf`, `LinkedHost.remoteAgentParent`)
and sends `session_owner` when it records the child, hands it to an heir, or forgets it with its caller; the mark
follows `askedBy`, so it moves with the heir and goes when the caller does.
