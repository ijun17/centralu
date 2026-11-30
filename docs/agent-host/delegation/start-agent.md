# Starting other agents in the same project (`sessions` start, stop and archive, #561)

An ordinary session can start another agent, Claude or Codex, in its own project and work with it: a Claude session
hands implementation to Codex and reviews the result, without a shell `codex exec` the app does not show. Built on
the delegation machinery (`Delegation`, `turnAnswer`); the tool is `sessions` (`tools/sessions-tool.ts`), shown to both
roles ([tool-profiles.md](../tool-profiles.md) "Roles").

| Action | Arguments → what comes back |
|---|---|
| `start` | `{ task, project?, worktree?, tool?, difficulty?: light\|standard\|heavy, machine?, name? }` → at once, the new session as `"name" (short id)` and the call that stops it; its report comes by mail when its turn ends. Or, with no session yet, the request's handle (`ag-…`) while the person's card stands (#673), or, with `lowMemory`, while an allowed start waits for memory ([child-workspace.md](child-workspace.md#what-a-child-costs-the-machine-code-intelligence-and-the-memory-gate-686), #686); the caller is told when it starts or is refused. `project` is another project ([ask-project.md](ask-project.md)); `machine` a linked machine ([start-agent-linked-machine.md](start-agent-linked-machine.md)) |
| `stop` | `{ id }` → its turn stopped; a request handle withdraws the request. Only a session the caller started (the role's `acts`; the Assistant: any) |
| `archive` | `{ id }` → the session moved to the session archive, where it stays readable; a worktree child's cleanup keeps its local work there (#608/#637). Only a session the caller started (the Assistant: any, behind delete_session's card when something would be lost) |

**A start never waits on the child's turn.** The call answers once the session exists (or the request stands), and the
report comes by mail ([start-agent-steps.md](start-agent-steps.md) step 6). A call that waited would hold the caller's
turn and a bridge's bound (Codex cuts a call at 280 s) for work that can take an hour; mail wakes the caller when the
report comes, and meanwhile it does other work or ends its turn. Only the start's task reports back: `mail(action="send",
args={to: <its id>, text})` to the child is plain mail, as to any session (owner decision, #2633). Mail that needs a reply wakes a child at
rest to reply, and the reply wakes the caller ([plans/mailbox.md](../../plans/mailbox.md) §10.6.6, superseded).
The caller sees its children with `sessions find` (each as working, waiting, `paused (background work)` (its turn ended
while its own background commands or the tool's background subagents run, #2146; `pausedOnBackground`, protocol
session-state.ts; the screen shows such a session as waiting with the background dot), finished or stopped) and reads
one with `sessions read`.

"The turn's answer" has one rule, `turnAnswer` in `sessions/turn-answer.ts` (#428): the text after the turn's last tool
call, reasoning skipped, messages joined as paragraphs, and with `afterSeq` only the rows after the previous answer (a
queued turn has no user row of its own). A delegation's, a child's and an app's agent's answer read it; a preview
(`previewOf`, the report's "Last response") reads `lastResponse`, the same rule at the last text the agent wrote, and
is cut by `clipPreview` (its head and an ellipsis), on this host and for a linked machine's session (`lastWords`) alike.

**Cleaning up after a child (#690).** On 2026-10-14 a parent integrated fourteen children's answers and deleted none of
them until the person said it could; asked why, it said it had forgotten the last step, and nothing it read named it.
The report of a child's finished turn ends with one line naming the archive (`cleanUpLine`, `sessions/tool-answers.ts`;
`ChildReports.cleanUpWords`), and says how many of the caller's other children have ended their turns and remain, and
that `sessions find` shows them.
The line says to archive the child once its answer is used and to keep it only if more work on the same thing is coming soon (#1482).
The line is said only of the caller's own child (`askedBy`) whose work is over: not a turn cut short (`interruption`), failed or limited, nor one owing a report over
its own background work (`cleanUpDue`, `sessions/own-agents.ts`). The report counts with one rule
(`ownAgents`, `agentState` on `agentLook`: a delegation still running is working, a cut-short turn is stopped, one being
archived is gone). `agentLook` (protocol `session-state.ts`) is the one label a linked child's row and the mail directory
read too. Whether a session is busy is one rule beside it (`atRest`, #2158): in a turn, a card open (`needsAnswer`), or its
own background work running; archive, delete_session, handoff, worktree cleanup and the host's idle rule (`sessionBusy`)
refuse or wait on it. `busyWith` is that rule written out once and names the part that holds (a card, a turn, background
work): `atRest` reads it, and so do the checks that say why (handoff's refusal, the window's handoff note, `sessionIdle`).
Who started a session is `askedBy` alone (store step v48 copied a `parentSessionId`-only link into it).
The line rides in the report, not in the tool's description: it costs nothing until the result is read, which
is the moment it applies. Nothing archives a child on its own: archiving can drop a branch, and even with the session archive it
stays the parent's or the person's call. Sleep (#568) already frees a finished child's memory.

The optional `tool` is a registry name, accepted as a string by the schema and checked against the
current registry at call time. An unknown name returns an error listing the installed tools; adding
an adapter does not require changing this schema.

Under `auto` (#603), the host's shared `autoBoundaryOpen` decision opens consent and project trust gates, with
allowances logged; a session still starting counts by the preset it was created with (#2159). Project trust is one
gate, `ProjectRegistry.trustGate`: one refusal (`Project "<name>" is not trusted, so <what> is refused`) and a log line
at each crossing. What only reads trust (whether a card is needed, the preset a created session gets, the mail hold,
which stays held under `auto`) reads `ProjectRegistry.projectTrusted`, through the module's host. It does not open the
agent depth (#867): `auto` children each starting their own once ran twelve sessions at once (#862), nor what a session
may stop or archive, which is the role's `acts` under every preset. Worktree cleanup keeps local work in the session
archive under every preset (#608). `run_agent` app agents start under `auto`, never above any session with a call open
into the app (owner decision 2026-11-05, `AppCalls.agentCallers`), and no session gets a preset above its caller.

**Size.** The `sessions` tool's definition and every other resident word are measured per role against
`RESIDENT_BUDGET_CHARS` ([tool-cost.md](../../tool-cost.md) "Budgets"). The words on `difficulty` and `worktree` are the
loose guidance #729 asked for ([start-agent-steps.md](start-agent-steps.md) step 3). `name` (#861) is a short name
the caller gives: the child's name in the sidebar, and what its new worktree's branch is made from. Without one, the
child is named from its task (a worktree child by its branch), skipping the leading words the task shares with a
sibling's name (`distinguishingText`, at least two of them), and the person renames it.
