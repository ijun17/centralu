# Linked machines: mail across (#700)

A session here starts work in another project of this computer ([ask-project.md](ask-project.md)), or in its own
project on a linked machine ([start-agent-linked-machine.md](start-agent-linked-machine.md)); it reaches an existing
session on another computer by mail (below). A linked machine may ask this computer for mail only, and for apps where
the hub offers them (`reverseCalls`, links/reverse-calls.ts). Its asks into this computer's projects (`hub.projects`,
`hub.askProject`, the switch per machine and the pairs approved on its card) went with ask_project (#2633,
[protocol.md](../../protocol.md) §3.2).

**Mail across linked machines** (#2067, [plans/linked-mail.md](../../plans/linked-mail.md)). Every session mails every
other, on this computer or on one linked to it, both ways (owner decision 2026-11-09; `mayReachAcross`, mail/across.ts,
allows every pair). The tool (`MailTool.call`) sends a message for another computer's
session by one call to that computer (`MailAcross.send`): a machine calls the hub (`hub.mail`, on the connection the hub
offered on), a hub calls the machine (`host.mail`), and mail between two machines goes through the hub. The recipient's
host writes it with its own send, its checks and guards, and answers with the message id; only then does the sender's
host keep a copy under the same id (`MessageService.sentAcross`), which its delivery never tries. Each change to a row
of such a message is pushed to the other side (`*.mailRows`, merged forward only: the recipient's host decides
delivered, read, answered and released, the sender's host withdrawn), and a Centralu notice to a session on the other
side is passed on as a notice. Addresses on the wire are the hub's
(`session:<hub id>/<machine id>.<id>` for a machine's session); a machine reads its own by the id the hub's offer gives
it (`you`). `parent` of a session a hub started here goes to the hub recorded when the session was created
(`started_from_hub_by:`, from the connection `agents.createSession` came in on, or from that connection's first offer
when the session came before it), which finds the parent in its own record. A link that is down, a computer from before
it (`older`), an untrusted project (`untrusted_project`: nothing waits for the person across a link), `cite`, a body over
the limit or a refusal of the other computer's rules is said at once and written nowhere, so the same text may be sent
again; only a call that gets no answer says it is not known whether the message arrived. A recipient is named by its
id, `<machine>.<short id>` for a session on another computer ([tool-profiles.md](../tool-profiles.md) "Naming a
session"); a name where an id goes is answered with the candidates, across machines too, each with its address.
