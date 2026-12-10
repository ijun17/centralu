# The session archive: what its RPC methods do

The methods' names, params, results, rights and routes are in their declarations (`packages/agent-host/src/sessions/archive/rpc.ts`)
and the documents generated from them ([method-rights.md](../generated/method-rights.md), [routes.md](../generated/routes.md)).
This is what those do not say. The rules every method keeps are [protocol.md](../protocol.md) §4.

## trash

the session archive's methods, with the way out of it (FR-22): list, read, delete for good, delete all archived sessions. The archive was called the trash until #1404; the method names keep `trash.` because the protocol only grows. The person's alone: no agent tool or app capability reaches it. `trash.list` also carries the records of deleted app-agent sessions (`runs`, #378), read with `trash.readRun` and deleted with `trash.purgeRuns`, on the machine whose app ran (`machine`, as an archived session's); `trash.empty` leaves them to the window

## subagent steps

#418: what each live session's subagent steps take (`{ sessions: SubagentStepsHeld[] }`: runs, steps, bytes, largest first); moving one session's steps to the session archive while the session stays (answers `{ steps, bytes }` moved); putting them back, or deleting them for good. In the archive they are `trash.list`'s `subagentSteps` (`TrashedSubagentSteps[]`), their bytes in its total. `trash.empty` leaves them, as it leaves the run records (#378): the window deletes each entry it listed with `trash.purgeSubagentSteps { sessionId, upTo }`, `upTo` being the `deletedAt` it showed, so steps moved there after it read the archive stay. `messages.subagentTrashed { sessionId, parentCallId }` answers `{ steps }`, how many of one launch card's steps are in the archive, so the card says where they went. The person's alone, like the rest of the archive. Additive: a window on an older host gets no answer and shows none of it
