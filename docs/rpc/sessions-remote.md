# A linked machine's sessions: what its RPC methods do

Declared in `packages/agent-host/src/sessions/remote/rpc.ts` ([README.md](README.md): what these files add to the declarations).

## host.* (a hub and the machines it links)

`host.sessions`, `host.readSession { sessionId, limit?, around?, tools? }` and `host.recall { query, limit? }` are this host's sessions as a hub's Assistant reads them, made by the Assistant's own code over what a hub shows (no Assistant or coordinator; at most 200 lines, 50 hits), asked of a linked machine by the hub directly ([plans/remote-hub.md](../plans/remote-hub.md) §12).
