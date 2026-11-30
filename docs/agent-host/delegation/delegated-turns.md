# Cards in a session another session gave work (#676)

A card a session raises (a question, an approval) is told to the sessions whose work it has open as well as shown to the person (owner decision
2026-10-14, the child-question rule of #561 option B). A turn belongs to no one (#1948): the rule reads the session's open tasks, not who started
its turn. Only the person answers a card (owner decision, #2633). The design, what a restart and an older build do are
[plans/mailbox.md](../../plans/mailbox.md) §10.6.4.

- **Who is told** (`RoutedCards.routeCard`). Every sender of a task to the session that is delivered, not settled and not released
  (`openTaskParties`): a `sessions` start, here or in another project, a linked machine's ask (`hub.askProject`), and an answer to the
  session's question about its task (plans/mailbox.md §9.7), the person's own work aside. Mail is never a task (#2633), so a `mail` send to a session opens nothing here. Each is told once per card, by a Centralu notice (`facts.card`, `cardNotice`) that is its mail, shown in its conversation as
  from the session: the session waits on the person, `sessions` read shows the card, and only the person answers it (`waitsOnPerson`). Never
  the card's text: the question, its options and an approval's detail are the session's words. A notice not given yet goes when its card does
  (answered, or its turn ended or stopped). A wait on the session (`sessions` wait, `ask_project` with no task) returns `asking`, which says the
  same.
- **Who answers: the person alone** (#2633). No session answers another session's card, whatever its role, preset or the work it gave: no tool
  or command answers one, and a linked hub's `host.answerCard` is refused (the method stays for an older hub, [protocol.md](../../protocol.md)
  §4). A child that needs its parent's decision asks it by mail (`kind: "question"`); the parent answers that mail, or asks the person itself.
  Why: a card is the person's own control, and a giver answering it put a second party in the person's seat with rules of its own (which giver,
  which turn, which preset) that every new kind of delegation had to fit. Mail is the one channel between sessions; a fixed routing frame for
  cards made that design rigid. Irreversible actions stay approval cards for the person, as they were.
- **Which card** (#679 review). A card is named by a handle, `<request id>.<digest>`, the digest over the session's turn (the record row it
  began after) and what the card asks (`cardHandle`). An adapter numbers its requests again in a new process (`req-1`, …), so the notice's
  dedupe key carries the handle: a new card under a reused id is told anew.

## Requests to a busy session (#677)

Work given a session that cannot take it now (a linked machine's ask) is a mail task that reaches the session as a turn of its own once it is
free; the call answers `mailed` with the task's id, and the turn's end is reported to the caller by mail. A `mail` send is plain mail whatever
its receiver, a session the sender started too (#2633): a message, never a task, and no turn's end is reported on it. When it goes, the receiver's conversation shows it as the
sender's message, as a direct send does; the agent reads the mail frame. The rule, what it
replaced (the `note` / `queue` choices and the request queue) and what a restart and an older build do with it are
[plans/mailbox.md](../../plans/mailbox.md) §10.6.2 (#1948 step 2). A fork is the mailbox's other answer to a busy session (`MailTool`, `ifBusy`);
the `mail` tool's send takes no `ifBusy`, so no session asks for one through its tools:

| `ifBusy` | What happens |
|---|---|
| `fork`, `fork_read` | A sub-session from a copy of A's conversation now (`forkFor`): the adapter's `forkConversation` (Claude: the SDK's `forkSession`, which writes the copy beside the original's transcript; Codex: `thread/fork`), resumed with its history on screen (`importHistory`). An adapter without it, a session with no conversation yet, and a session of another project are not offered a fork. A start's gates apply: the agent depth (#867), the project's trust (#382; #673's consent rule as `ensureAgentConsent` has it) and the per-project ceiling; once the card is answered the gates are read again and a place is taken before the copy is made (`reservePlace`), and the project losing trust withdraws a card still standing. Once the fork's session exists the gates and the lower of the two presets as they are now are read again with no wait before its delegation; a fork that fails them gets no task and goes to the session archive. The preset is the lowest of B's and A's. `fork` gets a worktree of its own (`agentWorktreeBranch`, branched from A's branch when A is a worktree session; a project with no git repository is refused and pointed at `fork_read`); `fork_read` is read-only work in A's folder under at most `safe`, so two agents never write one folder. Linked to B: `askedBy` B for a same-project ordinary session (the Assistant through the delegation alone), its turn B's delegation (the report, its cards), and `forkedFrom` A (`sessions.forked_from_session_id`, store v52), which the sidebar uses to hang it under A, ahead of `parentSessionId` and `askedBy` (`orderAsTree`, `foldGroupsHiding`). |
