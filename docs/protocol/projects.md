# Projects: what its RPC methods do

The methods' names, params, results, rights and routes are in their declarations (`packages/agent-host/src/projects/rpc.ts`)
and the documents generated from them ([method-rights.md](../generated/method-rights.md), [routes.md](../generated/routes.md)).
This is what those do not say. The rules every method keeps are [protocol.md](../protocol.md) §4.

## project folder on delete

#1301: what deleting a project may do to its folder, `{ folder: 'stays' | 'may_move' | 'around_may_move' | 'unsure' }`, asked when the Delete project dialog opens; routed to the project's machine like `projects.delete`. Exact where `ProjectInfo.fromUserFolder` is not: real paths, as the give-back compares them (a junction, a link or a `subst` re-add counts; a UNC or unresolvable path, or one that does not resolve in 2 s, is `unsure`: the give-back counts it as at the folder, and the dialog says it could not check). Resolved off the host's event loop. A host before it answers "Unknown method", and the dialog goes by the mark
