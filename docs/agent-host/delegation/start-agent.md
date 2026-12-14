# Starting other agents in the same project (`sessions` create_sub, create, stop and archive, #561)

An ordinary session can start another agent, Claude or Codex, in its own project and work with it: a Claude session
hands implementation to Codex and reviews the result, without a shell `codex exec` the app does not show. The task is
the child's first mail and its result is its reply ([tool-profiles.md](../tool-profiles.md) "Mail"); the tool is
`sessions` (`tools/sessions-tool.ts`; its starts in `tools/sessions-start.ts`), shown to both
roles ([tool-profiles.md](../tool-profiles.md) "Roles").

| Action | Arguments → what comes back |
|---|---|
| `create_sub` | `{ task, machine?, worktree?, tool?, difficulty?, model?, effort?, name?, lsp? }`, every session's → at once, the new session as `"name" (short id)`, the caller's child in the caller's own project, the task mail that went to it, and the call that archives it once it has finished (W20); its reply to that mail is its result. With a card standing first (a machine), "No session yet" and a notice when it starts or is refused. `machine`: a new worktree of the caller's project on a linked machine ([start-agent-linked-machine.md](start-agent-linked-machine.md)) |
| `create` | `{ project, task, tool?, model?, effort? }`, every session's (#2829; `tool` #2877) → from the Assistant, the same, but the session is at the top level of the project named, on the machine that holds it (#2677); from any other session, its ask to the Assistant, which starts it ([start-in-another-project.md](start-in-another-project.md)) |
| `model` | `{ sessionId, model?, effort? }` → changed, or changed from when its running turn ends. Only a session the caller started or one that session started (the role's `refusesChange`; the Assistant: any but itself), never the caller; a name the tool does not list is refused with the list, as at a start |
| `stop` | `{ sessionId }` → its turn stopped. Only a session the caller started (the role's `acts`; the Assistant: any) |
| `archive` | `{ sessionId }` → the session moved to the session archive, where it stays readable; a worktree child keeps its worktree and branch (#637). Only a session the caller started (the Assistant: any), with no card; a starred one is refused |

**A start never waits on the child's turn.** The call answers once the session exists (or the person's card stands).
The task is the child's first mail and needs its reply; the reply is the result and wakes the caller like any mail
([tool-profiles.md](../tool-profiles.md) "Mail"). Nothing tracks the work beyond that mail: no report of a turn's end,
no last response sent. A call that waited would hold the caller's turn and a bridge's bound (Codex cuts a call at
280 s) for work that can take an hour; meanwhile the caller does other work or ends its turn. Further mail to the child
is plain mail, as to any session.
The caller sees its children with `sessions find` (each as working, waiting, `paused (background work)` (its turn ended
while its own background commands or the tool's background subagents run, #2146; `pausedOnBackground`, protocol
session-state.ts; the screen shows such a session as waiting with the background dot), finished or stopped) and reads
one with `sessions read`.

"The turn's answer" has one rule, `turnAnswer` in `sessions/turn-answer.ts` (#428): the text after the turn's last tool
call, reasoning skipped, messages joined as paragraphs, and with `afterSeq` only the rows after the previous answer (a
queued turn has no user row of its own). A preview
(`previewOf`) reads `lastResponse`, the same rule at the last text the agent wrote, and
is cut by `clipPreview` (its head and an ellipsis).

**Cleaning up after a child (#690).** A start's result ends "Once you will give it no more work, archive it (it stays readable)" (design W20): a parent that used its
children's answers forgot the last step when nothing it read named it. It said "When it has finished, archive it" before #2749 item 5: parents then archived a child as soon as it answered, so a follow-up mail was refused and they started a new child (8/8 runs; 0/8 with the present words). `agentLook` (protocol `session-state.ts`) is the one label a linked child's row and the mail directory
read too. Whether a session is busy is one rule beside it (`atRest`, #2158): in a turn, a card open (`needsAnswer`), or its
own background work running; handoff and the host's idle rule (`sessionBusy`)
refuse or wait on it. `busyWith` is that rule written out once and names the part that holds (a card, a turn, background
work): `atRest` reads it, and so do the checks that say why (handoff's refusal, the window's handoff note, `sessionIdle`).
Who started a session is `askedBy` alone (store step v48 copied a `parentSessionId`-only link into it).
The line rides in the start's result, not in the tool's description: it costs nothing until the result is read, which
is the moment it applies. Nothing archives a child on its own: archiving can drop a branch, and even with the session archive it
stays the parent's or the person's call. Sleep (#568) already frees a finished child's memory.

The optional `tool` is a registry name, accepted as a string by the schema and checked against the
current registry at call time. An unknown name returns an error listing the installed tools; adding
an adapter does not require changing this schema.

Under `auto` (#603), the host's shared `presetAsks` decision (the table `PRESET_ASKS`) opens what that table names, with
allowances logged; a session still starting counts by the preset it was created with (#2159). Project trust is one
gate, `ProjectRegistry.trustGate`: one refusal (`Project "<name>" is not trusted, so <what> is refused`) and a log line
at each crossing. What only reads trust (whether a card is needed, the preset a created session gets) reads `ProjectRegistry.projectTrusted`, through the module's host. It does not open the
levels ([tool-profiles.md](../tool-profiles.md) "Levels"): `auto` children each starting their own once ran twelve sessions at once (#862), nor what a session
may stop or archive, which is the role's `acts` under every preset. `run_agent` app agents start under `auto`, never above any session with a call open
into the app (owner decision 2026-11-05, `AppCalls.agentCallers`), and no session gets a preset above its caller.

**Size.** The `sessions` tool's definition and every other resident word are measured per role against
`RESIDENT_BUDGET_CHARS` ([tool-cost.md](../../tool-cost.md) "Budgets"). The words on `difficulty` and `worktree` are the
loose guidance #729 asked for ([start-agent-steps.md](start-agent-steps.md) step 3). `name` (#861) is a short name
the caller gives: the child's name in the sidebar, and what its new worktree's branch is made from. Without one, the
child is named from its task (a worktree child by its branch), skipping the leading words the task shares with a
sibling's name (`distinguishingText`, at least two of them), and the person renames it.
