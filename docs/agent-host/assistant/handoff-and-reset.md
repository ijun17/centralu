# The person's handoff and reset of the Assistant (#2783, #2784)

The Assistant's conversation grows for as long as it lives, and until these two the only way to start it afresh was to
archive it, which left its children and open mail with a session nobody works in. The person now does either from the
⋯ menu in the Assistant's header (`SessionHeaderMenu`, `features/assistant/AssistantDialogs.tsx`):

| | Handoff | Reset |
|---|---|---|
| Call | `agents.handoff` with the Assistant's id | `assistant.reset` |
| The new Assistant starts from | A note built from the record, as any handoff's | Nothing: an empty conversation |
| Its settings | The one before's when the tool stays, else none of the tool's own (`heirSettings`); its preset always | The one before's, same tool |
| The one before's children and open mail | Moved, listed in the note (scope `goes`) | Moved (scope `reset`), and the new one is told in one line (`resetTold`); with nothing moved, no line |
| The one before | Archived, always: there is no choice to keep it | Archived |

**One path.** Both are `HandoffFlow.replace` (`sessions/handoff/handoff-flow.ts`), the window's handoff: the successor,
its name, `session_handed_off`, then the one before's star off and its archive, last, so a failure leaves both standing.
For the Assistant the successor stands in its seat (no project, the Assistant's kind, its home folder) and, once the one
before is archived, takes the role: mail sent to `assistant` and not settled goes to it (`AssistantSlot.roleFollows`).
The window follows it on `session_handed_off`, which moves `assistantId` before the archive removes the one before.

**While it runs** (#2786). The host answers after the archive, so from the person's confirm until the call ends the
session's row and header carry a quiet "Handing off…" or "Resetting…" capsule (`ReplacingMark`, the store's `replacing`,
which is also the guard against a second call); a refusal takes it off with the toast. The window's row goes at
`session_deleted`, which the archive says before it drops the session's search index.

**Why the one before always goes.** The host has one Assistant. Two standing would split the role: the mail to
`assistant`, the Assistant's screen and the starter of its children would each name one of them. While the two stand
for a moment (the successor is made before the archive), `assistantId` reads the newest (`Store.sessions.assistantId`,
`SessionTable.assistantId`), so mail sent in that moment already reaches the successor. A host that stops in that
moment leaves both standing; the next host's start ends the replace as a replace ends (`HandoffFlow.finishAssistantReplace`,
#2798): the older ones are archived, what they still had moves to the newest (with the reset's line when anything moved),
and the role follows it. No replace of the last host runs at a start (the instance lock is taken before it, and the
note sweep relies on the same, #106), and while this one runs it holds the newest as every replace holds its original: a
reset or handoff of it meanwhile is refused as one already running, so the role never goes to one just archived.

**Why a reset moves the work.** The children's reports and the open mail are addressed to the Assistant the person keeps
working with; left with an archived one, a report would wait for a reader that never comes. The line the new Assistant
reads is `resetTold` (`tools/handoff-texts.ts`).

**The note's folder.** A handoff note lives in its project's folder (`<data>/handoff/<project id>/`); the Assistant has
no project, so its notes have a folder of their own, `<data>/handoff/assistant/` (`noteSeat`, `sessions/session-facts.ts`).
A session with no project that is not the Assistant has no seat and does not hand off. `createSession` takes a handoff
only within one seat: a project's session from its own project, the Assistant from the Assistant.

**What stays as it was.** The Assistant's own `handoff_session` of itself is still refused ("the person does that"),
and a linked machine never shows the hub's Assistant, so neither call reaches across a link. Who may call: `agents.handoff`'s
rights, `asks`, for both.
