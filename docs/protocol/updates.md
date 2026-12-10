# Agent CLI versions: what its RPC methods do

The methods' names, params, results, rights and routes are in their declarations (`packages/agent-host/src/updates/rpc.ts`)
and the documents generated from them ([method-rights.md](../generated/method-rights.md), [routes.md](../generated/routes.md)).
This is what those do not say. The rules every method keeps are [protocol.md](../protocol.md) §4.

## agent CLI versions

#297: the installed CLIs (`force: false` answers from a reading under 30 s old — a window gaining focus); "move idle sessions to a newly installed agent CLI" (on by default); restart every idle session that runs an older CLI, answering `{ restarted, busy }`. A session's running version is `SessionInfo.agentVersion`, null without a process. All additive: a window on an older host gets no answer and shows nothing ([agent-host/lifecycle/agent-cli-updates.md](../agent-host/lifecycle/agent-cli-updates.md))
