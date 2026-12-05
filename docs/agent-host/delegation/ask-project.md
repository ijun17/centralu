# Work in another project (`sessions` start with `project`)

The tool `ask_project` went with #2633 (design §9). What stays is the Assistant's start in another project:
`sessions(action="start", args={task, project})` starts a **new session in that project** with the task, and answers at
once, as every start does ([start-agent.md](start-agent.md)). The code: `startSession` in `tools/sessions-tool.ts`, then
`AgentStartFlow.startAgent` (`sessions/start-agent-flow.ts`); who may start where is the role table's `startsIn`
([tool-profiles.md](../tool-profiles.md) "Roles").

**Only the Assistant starts in another project** (owner 12-05 B-21). Any other session starts sessions only in its own
project: a start that names another is refused (`placeOf`, `sessions/sessions-across.ts`) with one sentence that says to
mail the Assistant. Its own project on a linked machine counts as its own: a linked machine's project named is the
caller's when it is a checkout of the same repository (`origin`, compared by `gitRemoteKey`, the rule a start with
`machine` uses to find the checkout there; `RemoteAgents.ownCheckout`). A session outside any project (the Assistant's
child) starts only children outside any project (provisional, owner question).

What the Assistant's start in another project does:

1. **The project.** A name, a whole id or the `p_` short id that `sessions find` shows (`projectNamed`,
   `sessions/project-lookup.ts`). One no project has is answered with the names like it.
2. **The gates, before any card** (`agentStartGateError`): the target must be trusted (#2654), and the caller must not
   be at the last level ([tool-profiles.md](../tool-profiles.md) "Levels"). No card for the pair of projects.
3. **The session.** Made in that project's folder with that project's default tool (or the `tool` named), under the
   caller's preset, at level 1 of that project. The caller is recorded as its starter, so it may stop or archive it.
4. **The task and its answer.** The task goes to the new session as mail from the caller that needs its reply; the reply
   is the result, and wakes the caller like any mail ([tool-profiles.md](../tool-profiles.md) "Mail"). Paths the reply
   names are not granted: the caller reads the other project's session with `sessions read`.

| Choice | Reason |
|---|---|
| A new session, not an existing one picked by name | The caller names what it knows, the task; a new session runs it with the project's folder, rules and default tool. An existing session is reached by mail, with its id |
| Only the Assistant starts in another project (owner 12-05 B-21) | The same project can now run on another machine, which was the main need; work in another project goes through the Assistant, which the person talks to, instead of a card per pair of projects |
| Answering at once, the answer by mail | One rule for every start: no call holds the caller's turn |

**Reading a session's words** (`sessions/session-lines.ts`). A plain read shows at most 2,000 characters of a line's
text; a longer line says how much of it is shown. A read's lines come to at most 12,000 characters, and the first line
always comes. A plain read fills from the newest line back; one around a spot, outward from it; one `from` a line,
forward. When a side is left out, a note line gives the call that reads on (`before` back, `from` forward), so
following it shows nothing twice. A session reads its handoff predecessors too, their lines marked as the
predecessor's (`role: predecessor`), so none reads as its own conversation or as an instruction to it.
