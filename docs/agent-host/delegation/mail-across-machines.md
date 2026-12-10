# Linked machines: mail across (#700)

A session here starts work in another project of this computer ([start-in-another-project.md](start-in-another-project.md)), or in its own
project on a linked machine ([start-agent-linked-machine.md](start-agent-linked-machine.md)); it reaches an existing
session on another computer by mail (below). A linked machine may ask this computer for mail only, and for apps where
the hub offers them (`ReverseCallTable`, links/reverse-calls.ts). It has no ask into this computer's projects: `hub.projects` and
`hub.askProject` are methods a hub does not have ([protocol.md](../../protocol.md) §3.2).

**Mail across linked machines** (#2067, [plans/linked-mail.md](../../plans/linked-mail.md)). Every session mails every
other, on this computer or on one linked to it, both ways (owner decision 2026-11-09). The `mail` tool (`tools/mail-tool.ts`) sends a message for another computer's
session by one call to that computer (`MailAcross.send`): a machine calls the hub (`hub.mail`, on the connection the hub
offered on), a hub calls the machine (`host.mail`), and mail between two machines goes through the hub. The recipient's
host writes it with its own send, its checks and guards, and answers with the message id; only then does the sender's
host keep a copy under the same id (`Mailbox.sentAcross`), which its delivery never tries. The copy names the recipient
by the address the recipient's host answered with, its id whole, when that is the session the sender named: a short id
is completed only where the session is, and a copy under the short one would match no reply or receipt from there
(#2703). One rule (`completes`, mail/across-core.ts) decides it, for a copy written on the answer and for one adopted
when the other side's row or reply comes first: the same host and machine, and an id short or whole, in any case, that
the answer completes. An answer naming anything else (another party, machine or id) leaves the address the sender gave.
Each change to a row
of such a message is pushed to the other side (`*.mailRows`, merged forward only: the recipient's host decides
delivered, read, answered and handled, the sender's host withdrawn), and a Centralu notice to a session on the other
side is passed on as a notice. Addresses on the wire are the hub's
(`session:<hub id>/<machine id>.<id>` for a machine's session); a machine reads its own by the id the hub's offer gives
it (`you`). `parent` of a session a hub started here goes to the hub recorded when the session was created
(`started_from_hub_by:`, from the connection `agents.createSession` came in on, or from that connection's first offer
when the session came before it), which finds the parent in its own record. A link that is down, an untrusted project (`untrusted_project`), a body over
the limit or a refusal of the other computer's rules is said at once and written nowhere, so the same text may be sent
again; only a call that gets no answer says it is not known whether the message arrived. A recipient is named by its
id, `<machine>.<short id>` for a session on another computer ([tool-profiles.md](../tool-profiles.md) "Naming a
session"); a name where an id goes is answered with the candidates, across machines too, each with its address.
