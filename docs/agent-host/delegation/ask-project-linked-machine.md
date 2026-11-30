# Linked machines: asks into this computer, and mail across (#700)

A session here starts work in another project of this computer ([ask-project.md](ask-project.md)), or in its own
project on a linked machine ([start-agent-linked-machine.md](start-agent-linked-machine.md)); it reaches an existing
session on another computer by mail (below). What a linked machine may ask of this computer is narrower still:
`hub.projects` and `hub.askProject`, and mail (`reverseCalls`, links/reverse-calls.ts; owner decision 2026-10-18).

**A linked machine asking a project here** (#550, [plans/remote-hub.md](../../plans/remote-hub.md) §12.7). A session
on a linked machine asks a project of a hub that turned the machine's switch on (Settings → Machines there, off by
default) with `hub.projects` (4 s each) and `hub.askProject`, which the hub runs in `MachineAsks`
(sessions/machine-asks.ts): this computer's card for the pair in the session that would get the task, remembered once
approved (`machine_ask_consents`), an existing ordinary session of the project (named, or the only one; otherwise the
candidates are listed), and the task as mail (#1948 step 6): a task from that session's address on the hub
(`<machine>.<id>`) at the depth it sent, held while the session asked is busy. The hub waits for its report up to the
bound and answers with the session's words, cut to size, or `working` with the task's id (`taskId`): the machine then
keeps a copy of the task, which the hub's report answers when it comes (`host.mail` with `report`, taken from that hub
only), and a call there with no task reads that report rather than asking again. A machine that keeps no copy asks
again, and the hub answers with the report it kept for it. The machine's switch going off withdraws its tasks not given
yet, and a cancelled call there withdraws a card still standing here.

The machine's call waits on the person's card, and its limit is the machine's (`REVERSE_CALL_TIMEOUT_MS`, 30 minutes). The
card can be out of the person's sight while it waits: the person's own turn in that session clears the slot until the
turn ends, which raises it again (#673), and another card can stand in its place. The hub then holds the call's limit
on the machine (`call.hold`, #2271; `HostCards.noteStanding` tells `MachineAsks`), so the ask is not refused while nobody
could answer it. The limit runs on with what it had left once the card stands again. Holding changes nothing else: the
link's end and the machine withdrawing the call still end it, and the machine ends a call held for 4 hours in all
(`CALL_HOLD_MAX_MS`). A turn of the person's that ends in an error does not raise the card again: the error is left
showing and the card comes back at the session's next turn end (#673, `session-events.ts`). The ask stays held until
then, or until the 4-hour bound. That rule is kept as it is: the error is what the person has to see first, and
holding costs the machine nothing but the open call. Option (a) of #2271, the card shown beside the person's turn, would change the layout and was not
taken. A tool's own ceiling on the asking call (Codex's `tool_timeout_sec`, 300 s) is the machine's tool's, and no hold
reaches it.

**Mail across linked machines** (#2067, [plans/linked-mail.md](../../plans/linked-mail.md)). Every session mails every
other, on this computer or on one linked to it, both ways (owner decision 2026-11-09; `mayReachAcross`, mail/across.ts,
allows every pair, and the asks switch is not read). The tool (`MailTool.call`) sends a message for another computer's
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
