# Agent CLI versions: what its RPC methods do

Declared in `packages/agent-host/src/updates/rpc.ts` ([README.md](README.md): what these files add to the declarations).

## agent CLI versions

#297: `agents.versions` answers the installed CLIs (`force: false` answers from a reading under 30 s old — a window gaining focus); `agents.setAutoApplyVersions` sets "move idle sessions to a newly installed agent CLI" (on by default); `agents.applyVersions` restarts every idle session that runs an older CLI, answering `{ restarted, busy }`. A session's running version is `SessionInfo.agentVersion`, null without a process. All additive: a window on an older host gets no answer and shows nothing ([agent-host/lifecycle/agent-cli-updates.md](../agent-host/lifecycle/agent-cli-updates.md))
