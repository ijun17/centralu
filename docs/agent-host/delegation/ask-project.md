# Work in another project (`sessions` start with `project`, #371 part B)

The one reach an ordinary session has outside its project, beside mail. `sessions(action="start", args={task, project})`
starts a **new session in another project on this computer** with that task, and answers at once: the session's report
comes to the caller by mail when its first turn ends, as every start's does ([start-agent.md](start-agent.md)). Its
other arguments are `tool` and `name`; `worktree` and `machine` are for a session in the caller's own project and are
refused here. The tool's code is `startSession` in `tools/sessions-tool.ts`; who may start where is the role table's
`startsIn` ([tool-profiles.md](../tool-profiles.md) "Roles").

What one start in another project does:

1. **The project.** A name or id of a project registered on this computer (`projectId` in `sessions/session-tools.ts`,
   `matchProjects`). A name two projects share is refused with each as `name [id]`; an unknown one is refused with the
   call that lists sessions. The caller's own project is an ordinary start ([start-agent-steps.md](start-agent-steps.md)).
2. **Consent** (`ensureProjectAccess`, kind `delegate`). For the session role the first start from one project into
   another raises a card in the caller's session naming `<caller project> asks <project>` and the task: allow once,
   always for this project pair, or deny. Only "always" is stored (`project_consents`) and revoked in
   Settings → Permissions; with it stored, later starts for the same pair go ahead without a card. The card states the
   target's trust, including in conversation and notification text. Under `auto` (#603) the card is skipped and logged
   without saving consent. The caller's project losing trust or being removed, or the target project being removed,
   withdraws a card still standing (`withdrawReaches`). The Assistant belongs to no project and starts anywhere
   without this card.
3. **The gates, before any card.** The target must be trusted (#2654), and the caller under the agent depth (#867); a start out of an untrusted project is the mailbox's to refuse before the session is made
   (`refusesDelegation`, plans/mailbox.md §7.4: `untrusted_project`, recorded for the person), and no session starts
   in an untrusted project (#2654).
4. **The session.** Made in that project's folder with that project's default tool (or the `tool` named), under the
   caller's preset or lower (`createdPreset`, #838), and named from its task unless `name` is given. The task goes in as
   the caller's message (`from` the caller), and the work is recorded as the caller's open task before the words go in
   (`children.delegated`, origin `create_session`), so a card the first turn raises at once finds the caller's work
   open ([delegated-turns.md](delegated-turns.md)). `askedBy` names a starter in the same project only, so the caller is
   recorded as its starter apart (`started_by:<id>`, `starterOf` in sessions/agent-depth.ts): the role's `acts` lets the
   caller stop or archive it, mail to it is more work reported back, as to a child, and it counts one level deeper.
5. **The report.** The open task is answered by the session's reply marked as the answer, or by its last response once
   it is at rest, as a child's is ([start-agent-steps.md](start-agent-steps.md) step 6), including the pause on its own
   background work (step 7). Paths the report names are not granted: the caller reads the other project's session
   with `sessions read`, which the role allows for every session but the Assistant's conversation.

| Choice | Reason |
|---|---|
| A new session, not an existing one picked by name | The caller names what it knows, the task; a new session runs it with the project's folder, rules and default tool and nothing of another conversation. An existing session is reached by mail, with its id (`mail` send) |
| The card per pair of projects, asked at the first start | Trusting the caller's project is not consent to work in another one; once the person said "always" for the pair, asking again for each task only teaches clicking through |
| No `worktree` or `machine` across projects | A worktree of another project, or that project on another computer, is the person's to set up in that project |
| Answering at once, the report by mail | One rule for every start ([start-agent.md](start-agent.md)): no call holds a bridge's bound or the caller's turn |

**Reading a session's words.** `sessions read` shows at most 2,000 characters of a line's text; a longer line says
which characters it shows (`shown`) and the read that goes on (`readOn`: the same call with `around` at the line's
first seq and `offset`), and a read with `offset` shows up to 8,000 characters of that one line
(`sessions/session-lines.ts`). The cut and the line spell out the call. **A read has a total (#1480)**: the lines of
one call come to at most `maxChars` (12,000 by default), and the first line always comes. A plain read fills from the
newest line back; one around a spot, outward from it a side at a time; one `from` a line, forward. When a side is left
out, a note line says how many lines and the call that reads on from where the read stopped: `before=<seq of the
oldest line shown>` back, or `from=<seq of the first line not shown>` forward, so following it shows nothing twice.
For a linked machine, `host.readSession` takes `maxChars`, `toolLines`, `before` and `from` (additive), and the hub
bounds every answer itself (`fitMachineLines`). **A session reads and searches its handoff lineage (#1487)**: its
predecessor by its newest handoff marker, that one's predecessor, and so on (`HandoffMarkers.lineage`, up to 12
generations), in the session archive too; a handoff stays inside a project, so `lineage` ends at a marker naming a
session of another project. `sessions find` keeps a quarter of its conversation hits for these, nearest predecessor
first; the lines are labeled as the predecessor's (`role: predecessor`, "(your predecessor, archived)"). A session
deleted for good takes its own marker with it and ends the chain.

**A linked machine asking a project here** (`hub.askProject`) picks an existing ordinary session of that project
and asks the pair's card on this computer: [ask-project-linked-machine.md](ask-project-linked-machine.md).
