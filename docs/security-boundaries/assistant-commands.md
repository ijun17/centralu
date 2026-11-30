# The Assistant's commands: sessions, linked machines, proposals and the `centralu` tool

**The Assistant's `sessions start` in a project** (#838) starts the session under the preset it names, or else under
the Assistant's own (owner decision 2026-11-05), never above the Assistant's own: a preset named above it is refused with nothing made
(`createdPreset`). No session starts in an untrusted project (#2643), so trust caps nothing here. A turn a session's
request started is no different: the asking session's preset is no cap (#2411). There is no card for the caps:
the cap is the rule. So an `auto` assistant may create `auto` sessions in trusted projects, and a `safe` one only
`safe` ones. On a linked machine the request carries `normal` at most, and an `auto` one goes as the caller's preset
(`fromHub`), so it runs `auto` there only while that machine's own "Allow auto from a linked computer" switch is on
and the project there is trusted (`presetFromHub` reads its trust), as a same-project start's child there. Its first message is
stored and shown as the Assistant's (`from`), not the person's. Both hold so that a `safe` assistant that read a
planted instruction cannot start a `normal` session carrying it without a card, nor have it read as the person's.

**`sessions start` with `machine`** (#1038) runs the child on that linked machine under the caller's preset. A `normal` or `safe`
caller's is carried as it is, behind the card naming the machine, raised every time (`askHost`'s `alwaysAsk`) with no
"always": nothing is remembered for another machine's project.

An `auto` caller's child runs under `auto` there too (#1273, owner decision 2026-10-19), and then no card is raised: the
person let that session act without asking, and the Assistant's own remote work would otherwise go back to a
hand-written script that makes `auto` sessions there directly. What is carried is the caller's preset only, as
`agents.createSession`'s `fromHub: { callerPreset }`; the machine decides. It takes `auto` that way only while its own
Settings → "Allow auto from a linked computer" switch is on (`UiPreferences.hubAuto`, on by default, so a person can
refuse it on a machine they share; a record that cannot be read, or a value that is not true or false, reads as off,
#1273 review); it reads the switch at each start (`presetFromHub`), and anything else sent with
`fromHub` runs `normal` at most there. The machine does not tell the hub's call from any other holder of its token:
whoever holds the token could already ask for `auto` outright (`permissionPreset`), so `fromHub` gives no one more. The hub asks the
machine first (`host.hubAuto`): a machine whose switch is off keeps the card, which says the child runs under `normal`
and why (`autoWithheld: "machine_off"`; a hub of 0.1.0-beta.45 also sent `"older"` for a machine from before #1273, which
a window still reads); the start's answer to the caller says the same, never silently. A switch turned off between the
hub's question and the start starts nothing there: the child made without a card is given no task and goes to that
machine's session archive. The child is never above its caller (#1273 review): the preset is decided from the caller as it is once
the machine has answered, so the card states the preset the child will get; the caller is read again after the card
(a caller lowered while it stood starts nothing) and once the machine has made the child (one made above the caller as
it is then is given no task and goes to that machine's session archive); and more work by `mail` send is refused to a child whose
preset (kept in the hub's record, `RemoteAgent.preset`) is above the caller's, as a local child's send does. The child's session header shows its preset on both machines (`SessionInfo.startedFromHub`).
**Turning the switch on asks nothing** (owner decision 2026-11-05, #1988): neither `prefs.set` here nor
`machines.hubAuto` for a linked machine raises a card, with the limited credential too. So an `auto` agent on the hub
can turn a linked machine's switch on and then start `auto` sessions there through `sessions start` with no card. The
caller's preset still holds: only an `auto` caller's child runs `auto` there, never above the caller, and only in a
project that machine trusts (`presetFromHub`; the hub asks the machine about `auto` only for a project it lists as
trusted, and otherwise starts a `normal` child behind the card).
**Residual:** the hub holds the machine's token, so the switch is the person's say over what Centralu's own
`sessions start` carries, not a wall against a hub that is not Centralu. An `auto` child there runs as `auto` runs on that
computer (Codex's `auto` is `danger-full-access` there), with that computer's logins, and an `auto` caller's starts
there are bounded only as its local ones are (the project's ceiling, unlimited under `auto` unless the person set one,
and the agent depth), not by a card each. A missing switch reads as on (the default); a damaged one as off. The hub's Settings → Machines sets the switch of
each linked machine over the link (`host.setHubAuto`), so a machine with no window of its own (`centralu serve`) can be
set too, and so the hub can also turn back on a switch a person turned off at that machine; the machine still reads it at each start, and setting it from the hub is no boundary against the hub (any
holder of the token could ask for `auto` outright). A start interrupted between the machine making the child and its
task (a hub restart, a link drop) leaves an idle session there under the child's preset, with no task, which nothing
on the hub follows; nothing runs in it until a person types into it.

The machine keeps the child one level below the caller in the agent
depth (`agentDepth`); a machine whose build would drop it (it has no `projects.origin`) is refused, so two machines
linked both ways cannot start each other's sessions past the setting. The checkout is matched by its origin's
repository (`gitRemoteKey`): a local-path remote never matches across machines, and answers show the repository,
never the address as written, which can carry a token. A caller that is the Assistant may answer a question card of the turn it gave it
(its command `answer_question`), never an approval card there, `auto` or not: what that computer runs is allowed there;
any other caller is told of the card only. A
turn is the one it gave only on evidence: the machine's record of this hub's own instruction, taken while no other
turn ran there, with no other message since and not since the hub last lost sight of the child (a link drop, a
restart). One gate (`RemoteAgents.gate`) stands between the child and every path to its caller (status, answer,
send, a card's notice, the linked report's text and preview), so the person's own turn there is never read, answered
or reported as the caller's: the caller gets only the fact and the state word.

**Proposals** (`propose_mcp_server`, `propose_skill`, #838) are approved by name, and approval installs or saves what
is stored when the person presses it. A proposal under the name of one still waiting is refused, never replaced: a
second one would swap the command or text the person was reading for one they never saw. The person dismisses the
first to free the name.

Names reach the model's text on one line (#838): `sessions find` keeps a session's, project's and machine's name to
one line, a session's new name is made one line when it is set, and the top of a builder's `app guide` quotes its
app's manifest name, so a name with a line break cannot add a row or a rule of its own.

**`update_centralu`** is a command of the Assistant's `centralu` tool; no other session has an update tool. It
reaches the host's existing update service: `check` and `install` run at once, and it never changes the person's
automatic-update preference.
Its `apply` action (#665) relaunches the person's window into the installed build, and is decided by the Assistant's own
preset: `auto` applies, `normal` asks on every call until "always" (kept
apart from check and install), `safe` is refused. The window still makes every check its "Apply now"
makes, so an agent can only ask for what the person could click. `normal` asks no card while the person's Automatic updates are
on and nothing but the caller's own turn is running (#1509, `UpdatesAsked.updateAtRest`, main.ts `updateAtRest`): the window's own
auto-apply would relaunch at that moment. It is judged after a window said it is ready and again right before the relaunch (`update_apply_go.unasked`, on which the window also waits
out someone typing, as its own auto-apply does), and remembers nothing, except that a card-free relaunch that failed brings the card back for that installed version, for every session, so an agent cannot retry it in a loop with no one asked.

**The `centralu` tool** (#512, #2633). The Assistant's commands are not tools of their own: they are actions of one
tool, `centralu`, which only the Assistant's role is shown ([tool-matrix.md](tool-matrix.md)), so their definitions do
not ride in every request ([tool-cost.md](../tool-cost.md) §9). Its `help` lists the commands and gives one's arguments;
any other action is a command's name, run with its `args` through the same runner a command has always had, so each
command keeps its gates and its card (`runCommand` in `sessions/centralu-commands.ts`). It is a Centralu tool
(`mcp__centralu__centralu`), allowed under every preset like the rest. An ordinary session that calls it is refused
with the tools it has.

Apps are separate from the role. Decision 4 ([apps/attaching.md](../apps/attaching.md#which-session-gets-which-apps-decision-4)) gives the Assistant the
user-folder apps, a project's sessions that project's apps, and a builder its own app (`givesApp` in
`sessions/session-apps.ts`); a session reaches others it may use by naming them to `app find` or `app call`, with no
attach step ([apps/other-projects-apps.md](../apps/other-projects-apps.md)), and the Assistant reaches the
root apps of trusted projects the same way (#1141: a project whose folder holds the manifest is an app, and
its trust is the project's; #1205: never a project's inner app). An
agent an app started gets none of its own (`appsFor`). **An untrusted project's apps attach nowhere** (owner,
#1141): its root app and the apps inside it, to no session, its own project's included, under every
preset, `auto` too; #603's opening does not apply to apps, and the runtime refuses them for every
caller (`blocker` in `apps/external/runtime.ts`). The project's sessions still run and read its code.
A name a session has seen an app under (`app-<id>`) stays bound to that app for the session's life
(`session_app_names:<session>`), so a later app of the same id, a repository's included, cannot take
calls meant for another (`SessionAppsHub.named`).
