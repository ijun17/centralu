# What one `sessions` start does

What one start in the caller's own project does (`AgentStartFlow.startAgent` in `sessions/start-agent-flow.ts`), with the
refusal/card rules below for `safe` and `normal`:

1. **Who may.** A session of the session role in a trusted project (#382's rule), not at the last level of its project
   (`sessions/levels.ts`, [tool-profiles.md](../tool-profiles.md) "Levels"). The person's setting is how many levels a
   project may have (Settings → Agents, `prefs.agentDepth`, read by `agentDepthOf`: 2 by default). A caller at the last
   level is refused under every preset, `auto` included (W4's refusal); the setting is read at each call and again after
   the card, so lowering it applies to the next start.
2. **How many.** No limit counts the children running at once (design §6, a warning only: the hourly count of turns
   mail started). Settings has no control for it, and the host reads no `prefs.agentCeiling` (a protocol field kept unused
   until a contract step). Once the child's session exists, the caller's gates (`agentStartGateError`) and the preset rule
   are read again with no wait before its task is sent; a session that fails them gets no task and goes to the session archive.
   A task mail that cannot be written answers its error as it is (owner 2026-12-05).
3. **Choice.** `tool` defaults to the project's tool; the model and effort to that tool's remembered choice for the
   project (#107), or the person's choice for the `difficulty` (below). A model or effort the tool's list does not have is refused with the list (`agentChoiceError`;
   an alias the ids or labels contain passes, and a tool that cannot list passes all). The check never holds the call
   (#660): it uses the cached list (one read at a time, kept whenever it arrives, a failed read not retried for a
   minute) and waits at most `START_AGENT_MODEL_CHECK_MS` (3 s) for a missing one; without a list in time the child
   starts on the name as given and the answer says it was not checked (an empty list is said to be empty). A name the
   cached list lacks is refused only after a fresh read (the CLI may have been updated).

   **By difficulty** (#729). A `difficulty` takes the person's model and effort for that tool and
   difficulty instead, from Settings → Agents → Models for the agents a session starts (`prefs.agentModels`, the
   whole map in one patch; nothing chosen for it falls back to the remembered choice; `agentChoice` in `sessions/start-agent.ts`). The card names a model the setting chose, "(gpt-6, your choice for
   heavy work)". The setting's model and effort are checked: a retired one is refused with the list, and the refusal says it is
   the person's choice for that difficulty, to tell them; one that could not be checked says so, not to start again
   without it, since the caller never named it.

   The words on `difficulty` and `worktree` are the loose guidance #729 asked for (an agent may ignore them, and a
   project's AGENTS.md wins): light for lookups, small fixes and reviews, heavy for design, security and data loss; a
   worktree for edits that end in a pull request, none for research or edits the person watches live. They are in the
   schema, not in an answer, because a caller needs them before its first call.
4. **Consent** (`ensureAgentConsent`). **The project's trust is the consent for a `normal` caller** (#673, owner
   decision 2026-10-14): trusting the project (#655) was already the person's decision about it, and a card in a
   session they were not looking at only made the session work alone. Read at each call, nothing remembered; no
   setting. A `safe` caller gets a card in its
   approval slot, detail `agent_start` (the tool, model, preset and task): allow once, always for this session
   (`always`, kept in memory while this host serves the session), always for this project (`always` with scope
   `project`, the card's ⌥; stored as the project's `project_consents` row of kind `agents`, from and to the same
   project, listed and revoked in Settings → Permissions), deny. `auto` opens it, as before.
   Everything before the child exists (check, card, start) has one bound, `START_AGENT_SETUP_MS` (200 s, under the Codex
   bridge's 280 s): past it the answer says whether a session was created. Refusals and this answer tell the calling
   model to ask the person rather than do the work with its own CLI's subagents (#660).
   **A card does not hold the call** (#673). Once one stands the call answers "No session yet: it waits for the person's
   answer on a card" (`WAITING_TEXT`), and the caller is told by a notice when the child starts (W20) or is refused
   (`AgentStartRequests.endAgentStart`). The card lives in the caller's single approval slot, which the caller's own next
   events clear while its turn goes on; it is raised again (`raiseHostAsks` in `sessions/host-cards.ts`) when that turn
   ends, unless it ended in an error. Every way such a card closes goes through `HostCards.closeAsk`, which returns a
   session to the rest the card was raised from (#428). While it stands the request is kept in memory only: a host swap
   or restart ends it, raises no card again and tells the caller nothing (design §5.7, owner 12-05 Q4); the v50 table
   `agent_start_requests` stays, unread. An approval first reads again what the start rests on: the caller is still
   here, its project still trusted, it is not at the last level, and its preset is no higher than the one on the card;
   otherwise no child starts and the caller is told why. Turning trust off, or deleting the caller, withdraws its
   standing cards and tells the caller. A request that ends without a child leaves a notice in the caller's session for
   the person (`agentStartPersonText`).
   In the window, a card raised in a session off screen leaves a card in the top right (`Notices`, kind
   `agent_start`) even while the app is in front, and clicking it opens that session.
5. **The child.** A visible session in the caller's own folder (a worktree session's worktree), named from the task,
   marked `askedBy` the caller (drawn indented under it in the sidebar, owner decision 2026-10-12; its header links
   back: "Started by …"), one level below it, under **the caller's permission preset**: never more, and no argument or
   tool of the caller changes it. Standing instructions for a project's sessions are its AGENTS.md, which travels with
   the repository to every computer: Centralu keeps none of its own (the "Instructions for agents" setting went, owner
   2026-12-05; `ProjectInfo.agentInstructions` stays on the wire as '' for an older window until a later contract step).
6. **The task and its reply.** The task goes to the child as its first mail, from the caller, needing its reply, through
   the same delivery as any mail; there is no frame or preamble. The child's reply to it is the result and wakes the
   caller; nothing else is reported (no turn end, no last response). If the child rests without replying it is
   reminded, and after two reminders the mail is marked handled and the caller told (W17, W18); if it stops or is
   archived owing the reply, the caller is told why (W19) ([tool-profiles.md](../tool-profiles.md) "Mail").
7. **Work that waits on its own background tasks** (#721, #2146). A session whose turn ended while background work its
   tool lists as running still goes (timers left out) is shown as `paused (background work)` (`pausedOnBackground`,
   protocol `session-state.ts`), not at rest. `sessions` stop on such a child stops the tasks that still run where the
   tool can stop one on its own (`stopBackgroundTask`). Codex lists child threads as background work, so a Codex parent
   that ends with a child thread running is paused the same way.

   A start on a linked machine: [start-agent-linked-machine.md](start-agent-linked-machine.md). The hub keeps each linked
   session's background task list for `sessions find` (`LinkedReports`, #723), read whole from the machine's
   `sessions.list` each time its link comes up and then changed by the relayed `background_tasks`.
