# The session archive: what its RPC methods do

Declared in `packages/agent-host/src/sessions/archive/rpc.ts` ([README.md](README.md): what these files add to the declarations).

## trash

The session archive's methods, with the way out of it (FR-22): `trash.list` lists the archived sessions, `trash.read` reads one, `trash.purge` deletes one for good and `trash.empty` deletes them all. The archive was called the trash until #1404; the method names keep `trash.` because the protocol only grows. The person's alone: no agent tool or app capability reaches it. `trash.list` also carries the records of deleted app-agent sessions (`runs`, #378), read with `trash.readRun` and deleted with `trash.purgeRuns`, on the machine whose app ran (`machine`, as an archived session's); `trash.empty` leaves them to the window

## subagent steps

#418: `subagents.usage` answers what each live session's subagent steps take (`{ sessions: SubagentStepsHeld[] }`: runs, steps, bytes, largest first); `subagents.trash` moves one session's steps to the session archive while the session stays (answers `{ steps, bytes }` moved); `trash.restoreSubagentSteps` puts them back and `trash.purgeSubagentSteps` deletes them for good. In the archive they are `trash.list`'s `subagentSteps` (`TrashedSubagentSteps[]`), their bytes in its total. `trash.empty` leaves them, as it leaves the run records (#378): the window deletes each entry it listed with `trash.purgeSubagentSteps { sessionId, upTo }`, `upTo` being the `deletedAt` it showed, so steps moved there after it read the archive stay. `messages.subagentTrashed { sessionId, parentCallId }` answers `{ steps }`, how many of one launch card's steps are in the archive, so the card says where they went. The person's alone, like the rest of the archive. Additive: a window on an older host gets no answer and shows none of it
