# Work in another project (`sessions` create)

The Assistant's `create`: `sessions(action="create", args={project, task})` starts a **new session at the top level of
that project**, on the machine that holds it, with the task, and answers at once, as every start does
([start-agent.md](start-agent.md)). The code: `startSession` in `tools/sessions-start.ts`, then `namedPlace`
(`sessions/remote/sessions-across.ts`) and `AgentStartFlow.startAgent` (`sessions/children/start-agent-flow.ts`), or
`RemoteAgents` for a linked machine's project. It takes no `worktree`, `difficulty`, `name` or `lsp`. Its `tool` means what
`create_sub`'s does: the agent CLI, the project's default when left out (owner 2026-12-14, #2877). The tool is never
worked out from the model id, as two tools may share a model name: a model is checked against the tool that runs, and a
model the default tool lacks is refused with the other installed tools to start again with; the Assistant's refusal also
points to `centralu agent_models`, which other sessions are not served. A tool that cannot run outside a project
(`startCannotOutside`) is refused with this `create` and that tool, so the Assistant starts it in one call.

**Only the Assistant's `create` starts** (owner 12-05 B-21, 2026-12-11 #2677, 2026-12-13 #2829). Every session is shown
`create` ([tool-profiles.md](../tool-profiles.md) "Roles"); any other session's call starts nothing and is its ask to the
Assistant (`askAssistant`): the body is "Start a session for me with sessions create:", the call with its values as JSON,
then "Start it as it is or as you judge, then answer with the new session's id, or why not." The caller is answered at
once, "Asked the Assistant to start it, …", and the Assistant's answer wakes it. The Assistant starts the session as its
own `create` does: it reports to the Assistant, which answers the caller with its id. No Assistant: refused as mail to
one is. A caller whose own starts are refused (gone, its project gone or untrusted: `callerRefusal`) asks nothing, as
its `create_sub` would be refused, and the whole request is held to a mail's body limit by the mailbox. `create_sub`
takes no `project`. A linked machine's project is
another project whatever its `origin`: a session works on another machine in a new place of its own project, made by
`create_sub` with `machine` ([start-agent-linked-machine.md](start-agent-linked-machine.md)). A session outside any
project (the Assistant's child) starts only children outside any project (provisional, owner question).

What the Assistant's start in another project does:

1. **The project.** A name, a whole id or the `p_` short id that `sessions find` shows (`projectNamed`,
   `projects/project-lookup.ts`). One no project has is answered with the names like it.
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
| Only the Assistant creates in another project (owner 12-05 B-21, 2026-12-11) | The same project can now run on another machine, which was the main need; work in another project goes through the Assistant, which the person talks to, instead of a card per pair of projects |
| Answering at once, the answer by mail | One rule for every start: no call holds the caller's turn |

**Reading a session's words** (`sessions/session-lines.ts`). A plain read shows at most 2,000 characters of a line's
text; a longer line says how much of it is shown. A read's lines come to at most 12,000 characters, and the first line
always comes. A plain read fills from the newest line back; one around a spot, outward from it; one `from` a line,
forward. When a side is left out, a note line gives the call that reads on (`before` back, `from` forward), so
following it shows nothing twice. A session reads its handoff predecessors too, their lines marked as the
predecessor's (`role: predecessor`), so none reads as its own conversation or as an instruction to it.
