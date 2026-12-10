# A project's files and git: what its RPC methods do

The methods' names, params, results, rights and routes are in their declarations (`packages/agent-host/src/projects/workspace/rpc.ts`)
and the documents generated from them ([method-rights.md](../generated/method-rights.md), [routes.md](../generated/routes.md)).
This is what those do not say. The rules every method keeps are [protocol.md](../protocol.md) §4.

## git

served by the host's `dev-services` in dev and prod alike: despite the name it is the prod path ([agent-host/store-migrations.md](../agent-host/store-migrations.md))

## fs

〃. `fs.readFile` and `fs.resolve` take an optional `sessionId` (#1209): the path is then that session's, read from its worktree when it has one and refused outside it ([security-boundaries/desktop.md](../security-boundaries/desktop.md#project-files-and-native-handoff)). Additive: an older host drops the field and reads the project's
