# What the RPC methods do, by module

A method's name, params, results, rights and route are in its declaration (`declare()` in the `rpc.ts` of the module that runs it,
[architecture.md](../architecture.md) §2), its params and results also as zod schemas in
`packages/protocol/src/commands/methods/<concept>.params.ts` and `.results.ts`, and the documents generated from the declarations: [method-rights.md](../generated/method-rights.md)
and [routes.md](../generated/routes.md). Each file here holds what those do not say, for one module, so a change to one module's
methods edits its own file. The rules every method keeps are [protocol.md](../protocol.md) §4.

- [Sessions](sessions.md)
- [The session archive](sessions-archive.md)
- [A linked machine's sessions](sessions-remote.md)
- [Mail](mail.md)
- [Machines](machines.md)
- [Apps](apps.md)
- [Projects](projects.md)
- [A project's files and git](projects-workspace.md)
- [Agent CLI versions](updates.md)
- [Usage](usage.md)
- [Reports](reports.md)
- [The host and the window](window.md)
