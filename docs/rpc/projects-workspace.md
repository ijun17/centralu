# A project's files and git: what its RPC methods do

Declared in `packages/agent-host/src/projects/workspace/rpc.ts` ([README.md](README.md): what these files add to the declarations).

## git

`git.*` are served by the host's `dev-services` in dev and prod alike: despite the name it is the prod path ([agent-host/store-migrations.md](../agent-host/store-migrations.md))

## fs

`fs.*` and `files.search` are served by the host's `dev-services` too, as `git.*` is. `fs.readFile` and `fs.resolve` take an optional `sessionId` (#1209): the path is then that session's, read from its worktree when it has one and refused outside it ([security-boundaries/desktop.md](../security-boundaries/desktop.md#project-files-and-native-handoff)). Additive: an older host drops the field and reads the project's own folder

`fs.exists` answers which of the paths a reply names are files of the project, in the session's folder with a `sessionId`, as `fs.readFile` would open them or as the tail of a file the viewer would find (#39); one call carries at most `FS_EXISTS_MAX_PATHS`, and a refused or missing path is `false`, never an error. The tail is looked for in the folder's `@` search index, so in a repository past its 20,000 files a name whose only match lies beyond them is not found. The conversation draws a backticked path or a Markdown link to a project file as a link only once this says it is there (`features/session/knownFiles.ts`), and keeps a "there" for a minute; a "not there" is asked again by the next reply that names the path, as an agent names a file before it writes it. An older host answers "Unknown method", and the window links every path as it did before the check; so does any other failed call.
