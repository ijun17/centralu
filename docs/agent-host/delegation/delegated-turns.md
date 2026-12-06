# Cards in a session another session gave work (#676)

A card a session raises (a question, an approval) is the person's alone (design §6 "부모가 카드에 대신 답하던 기능(#676)은 없앰", §9 "카드를
다른 곳으로 보내는 장치"): no other session is told of it, reads it in `sessions` read or has a wait return on it. A child with a question for its
parent asks it by mail. The earlier design is [plans/mailbox.md](../../plans/mailbox.md) §10.6.4.

- **Who answers: the person alone** (#2633). No session answers another session's card, whatever its role, preset or the work it gave: no tool
  or command answers one, and a linked hub's `host.answerCard` is refused (the method stays for an older hub, [protocol.md](../../protocol.md)
  §4). A child that needs its parent's decision asks it by mail (`needsReply: true`); the parent answers that mail, or asks the person itself.
  Why: a card is the person's own control, and a giver answering it put a second party in the person's seat with rules of its own (which giver,
  which turn, which preset) that every new kind of delegation had to fit. Mail is the one channel between sessions; a fixed routing frame for
  cards made that design rigid. Irreversible actions stay approval cards for the person, as they were.
- **Which card** (#679 review). A card is named by a handle, `<request id>.<digest>`, the digest over the session's turn (the record row it
  began after) and what the card asks (`cardHandle`). An adapter numbers its requests again in a new process (`req-1`, …), so the notice's
  dedupe key carries the handle: a new card under a reused id is told anew.

## Requests to a busy session

Mail to a session that is working goes into its running turn when its tool takes input mid-turn, else waits for the
turn's end, as the person's typing does ([tool-profiles.md](../tool-profiles.md) "Mail"). The queue (#677), mail
tasks for a busy session and the fork for a busy session (`ifBusy`) went with #2633 (design §9).
