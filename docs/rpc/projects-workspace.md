# A project's files and git: what its RPC methods do

Declared in `packages/agent-host/src/projects/workspace/rpc.ts` ([README.md](README.md): what these files add to the declarations).

## git

`git.*` are served by the host's `dev-services` in dev and prod alike: despite the name it is the prod path ([agent-host/store-migrations.md](../agent-host/store-migrations.md))

## fs

`fs.*` and `files.search` are served by the host's `dev-services` too, as `git.*` is. `fs.readFile` and `fs.resolve` take an optional `sessionId` (#1209): the path is then that session's, read from its worktree when it has one and refused outside it ([security-boundaries/desktop.md](../security-boundaries/desktop.md#project-files-and-native-handoff)). Additive: an older host drops the field and reads the project's own folder
