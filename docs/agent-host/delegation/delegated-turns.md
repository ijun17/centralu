# Cards in a session another session gave work (#676)

A card a session raises (a question, an approval) is the person's alone (design §6 "부모가 카드에 대신 답하던 기능(#676)은 없앰", §9 "카드를
다른 곳으로 보내는 장치"): no other session is told of it, reads it in `sessions` read or has a wait return on it. A child with a question for its
parent asks it by mail. The earlier design is [plans/mailbox.md](../../plans/mailbox.md) §10.6.4.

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
