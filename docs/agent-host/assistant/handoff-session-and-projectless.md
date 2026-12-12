# The Assistant hands a session off (`handoff_session`, #694)

Handoff is the session menu's (⋯ → Hand off to a fresh session…) and the Assistant's, as a command of its `centralu` tool,
so it can replace a session that has drifted, or move its work to the other CLI, the way the person does. The note is
**from the record**, in the tool and in the window alike (owner decision on #694; the window archives
the original by default, #1477): the session being
replaced is the one least likely to summarize correctly (repeated compaction, stale state, a summary carrying injected
text), and the record asks it nothing (`exportHandoffRecord`, `tools/handoff-record.ts`; the note opens (#1481) with a contents section built without a model: the
the reply that ended each of its last turns in full, the sessions the predecessor started by state with ids, its running background work and a table of the note's
parts with line numbers; the name of the note the predecessor itself took over from is in the header; and a tool result is cut to
its first 500 characters with a marker, every call keeping its input). The record is the only source: the session is
never asked to write its own note (owner decision, 2026-12).

- **Arguments**: the target session, the receiving tool (the same by default),
  and extra words for the new session, which its opening message gives after the note's opening as the
  Assistant's (`handoffOpening` in `packages/protocol/src/handoff.ts`, the window's own opening, now shared).
- **Who may hand off what** (`HandoffFlow` in `sessions/handoff/handoff-flow.ts`, the Assistant's checks in
  `sessions/assistant/assistant-seat.ts`):
  - Only the Assistant has the `centralu` tool (the role table, [tool-profiles.md](../tool-profiles.md) "Roles"), and
    its operations refuse the command for any view but the central one.
  - The target is a session of this computer the Assistant sees, and of those only a project's ordinary session:
    never the Assistant itself, an Assistant, an app's session (an agent an app started: the
    successor would not carry the tie to the app), a linked machine's session (handed off there), or a
    worktree session (refused with the window's reason).
  - A target mid-turn (working, waiting on an approval or a question) is refused, without a card: a handoff never cuts
    a running turn.
  - The receiving tool is checked first (`toolProblem`: an adapter, installed and signed in): a tool that cannot start
    a session is refused before any card, so a name the model made up never reaches the person's eyes.
  - A handoff that guards nothing asks no one (#1509, owner 2026-10-24): the target is at rest (the check above) and the
    preset the successor takes, which is the original's, is within the Assistant's own (`HandoffFlow.covered`). The original
    stays and the Assistant hands over no power it lacks. It is read again where the successor starts, after the record is built. A target above the
    Assistant's preset takes the card below.
  - Otherwise the person's consent is a card in the Assistant's own session for each handoff (`askHost`, an `other` card with
    `about: "session_handoff"`), naming the target, the receiving tool, that the note comes from the record, the preset the new
    session runs under and the extra words. Every name on it is someone else's text and is JSON-quoted; the extra words
    are cut at 400 characters and the card says so and gives the full length. Under the Assistant's own `auto` the
    boundary is open (#603) and logged as `session_handoff of <target>`. "Always" lasts for that Assistant while this
    host serves it, never for a project (`sessionOnlyAlways`), as an update's does, and is recorded only for a call that
    passed every check after the card. Every check runs again after the card: a turn started while the card stood is
    not cut short. Every refusal is logged with the caller and the target.
- **What it does** is the window's handoff without the deletion: the note is written to the same file
  (`<data>/handoff/<project>/<session>.md`), the successor is created with the original's settings (none of the
  tool-specific ones when the tool changes), the original's preset and name, and the note as its marker. Its opening
  message is stored and shown as the Assistant's (`from`, the internal `initialFrom` of `createSession`), not the
  person's. The record labels every row another session or an app sent with its source and carries its text as one JSON
  string, as `sessions` read does; only the person's rows are `[user]`, so a child's report cannot read as the person's
  instruction in the successor's note. A row starts only at the start of a line and its later lines are indented,
  tool titles and paths stay on one line, and the predecessor's name is JSON-quoted (#797), so no line of the
  session's own text can start a row either. Creating it
  moves the original's children ([handoff.md](handoff.md), scope `kept`): **the original always stays**, and is told in its
  conversation, in one line, who took over and what moved with it (#2360). The person or the Assistant archives it.
- **One handoff per session at a time**: the session is claimed before anything is awaited and freed when the whole
  handoff ends, and a call that finds it claimed is refused, so one session never gets two successors.
- **Not done**: the grid slot is not swapped (the host swaps it in the stored grid only for the window's handoff, `agents.handoff`).
  The card waits like `create_project`'s, so on Codex a card left standing past the bridge's bound ends the call there
  while the card stays.

## The Assistant starts sessions outside any project (#853)

Handing off light work unrelated to any project (a web search, a lookup), the Assistant reached for its CLI's own
subagent, which never appears in Centralu: the person could neither watch it nor step in. A `sessions` create_sub from the
Assistant, which belongs to no project, starts a session outside any project, and the shared system prompt says to use
Centralu's tools before any other way of doing the same ([tool-profiles.md](../tool-profiles.md) "One system prompt");
the Assistant's own lines say to do small things outside any project itself rather than start a session for them. The flow is
[../delegation/start-agent-steps.md](../delegation/start-agent-steps.md)'s (`AgentStartFlow`) with the Assistant as the caller and no project as the place
(`ASSISTANT_PLACE`, an empty id):

- **The child** has no project (`projectId: null`), is marked `askedBy` the Assistant, and works in a folder of its
  own, `<data>/orchestrator-agents/<uuid>` (`newAssistantAgentFolder`), never the Assistant's: a file a child
  left in the Assistant's folder (Codex loads `.agents/skills` from it whatever the trust) would reach the session
  that directs every other one, and children sharing one folder wrote over each other (#994 review). The folder goes
  when the child is deleted for good (`purgeSession`), and with a start that fails. It runs under the Assistant's
  preset and gets no Centralu tools and only the person's own settings (no project to trust). There is no worktree,
  and a busy child is not forked: there is no repository to fork from. In the sidebar it hangs under the
  Assistant's row (`assistantChildren`), folded while elsewhere and open while the Assistant page or one of its children is open, with a ⋯ menu to stop or archive it; a child whose assistant was
  replaced stays there under "Started by an earlier assistant".
- **The consent**: none under either preset (#2633, owner 2026-12-06): the Assistant's start outside any project raises
  no card. Such a child stands at level 2 ([../tool-profiles.md](../tool-profiles.md) "Levels"), so at the
  default of two levels it starts none.
- **The rest is the same**: the task as mail and its reply, a standing card kept in memory only, and `sessions` stop
  and archive.

Not measured live: whether the Assistant reaches for `sessions` create_sub rather than its Agent tool. Not done: a read-only research
preset for such a child (the issue's suggestion); it runs under the Assistant's preset as any child does.
