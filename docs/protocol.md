# Protocol — the shared language of the UI and the Agent Host

`packages/protocol` is the bottom layer package, with 0 dependencies. **Nothing can cross a process boundary in a type that is not here.**

## 1. Transport layer

- WebSocket, 1 text frame = 1 JSON message.
- Handshake immediately after connecting: `{ kind: 'hello', token, protocolVersion, afterSeq?, streamEpoch? }` → on a wrong token, close 4001; on a protocol mismatch, one `res` frame with `id: '0'` and `version_mismatch`, then close 4002. Its message names both numbers and which side is older ("Protocol version mismatch: Centralu 0.2.0 speaks protocol 3, the app speaks protocol 2. The app is older: …"), because with a remote host (`centralu serve`, [agent-host/remote/serve.md](agent-host/remote/serve.md)) the two are updated separately; on success `{ kind: 'hello_ok', protocolVersion, resyncRequired, currentSeq, streamEpoch, build? }`. The token is generated when the host starts; in dev it is passed through an environment variable.
- **The refusal carries the host's numbers as data** (#82): `error.data = { protocolVersion, version? }`, the host's own. A hub linking to this host (§6) shows the version prompt from them instead of parsing the sentence.
- `hello_ok.build` (#280) says which build the host is and where it came from: `{ commit, protocolVersion, version?, bundlePath?, copyDir? }`. Under the keeper a window of one build can be attached to a host of another, and this is how a client tells. The commit is the host's own compiled-in one; the rest is the keeper's record of the bundle it copied the host from ([agent-host/lifecycle/keeper.md](agent-host/lifecycle/keeper.md)). Optional: an older host sends none, and a host run from source sends `commit: 'dev'`.
- `hello_ok.elevated` (#702, additive) says the host runs with administrator rights: an elevated token on Windows (the
  integrity level `whoami /groups` lists is High or System), root elsewhere. A hub shows it on that machine's row
  (`MachineInfo.elevated`). Absent while the host has not found out (it asks once, in the background, at startup) and
  from a host that predates it.
- `hello_ok.logon` (#1224, additive) says which Windows logon the host runs in, from the same `whoami /groups`:
  `interactive` (S-1-5-4: the person's sign-in, or a task that runs in it), `network` (S-1-5-2: what Windows OpenSSH
  gives a key login), `batch` or `service`. A `network` host cannot open the user's Credential Manager vault (no
  password, so DPAPI cannot unlock it), so Git there cannot use a sign-in saved in Windows; a hub shows that on the
  machine's row (`MachineInfo.logon`). Absent off Windows, while the host has not found out, and from a host that
  predates it; a value a build does not know reads as absent.
- `hello_ok.updateContinued` (#1618, additive): `[{ sessionId, at }]`, the turns this host continues because a linked
  hub's update cut them (`host.stop { forUpdate }`), with when its start took each up, on its clock: named from the start
  on, before any hello is answered, whether or not the Continue is in yet, and no longer once one turns out lost. A hub
  tells a caller of such a child that its turn goes on rather than that the link dropped. An empty list says the host
  continues the turns an update cuts; absent, it predates that, and the hub tells the drop as before.
- **The front door** (#280 step 3). Under the keeper a client never connects to a host's own port: it connects to the keeper's front door, `ws://127.0.0.1:<door>`, which relays the bytes to whichever host is current, and the token is the keeper's, handed to every host it starts (on the host's stdin, #538). Nothing in the frames changes: `hello`, the token check and the `Origin` rule are the host's as before. When the host is swapped, the connection through the door closes; reconnecting to the same address with the same token reaches the new host, whose `hello_ok` carries a new `streamEpoch`, so the client resyncs. A connection opened while no host is ready waits at the door (up to 45 s) rather than failing.
- **A Codex bridge's credential** (#382). `hello.token` may instead be one session's bridge credential (`ccb1:<sessionId>:<mac>`, an HMAC of the session id keyed by the token; `transport/bridge-token.ts`), which is what the Codex bridge is started with, since its environment is readable by any process of the same user ([security-boundaries/keeper.md](security-boundaries/keeper.md#the-front-door)). That socket gets `hello_ok` and no replay, no events and no terminal frames after it. An RPC other than `assistant.tools` and `assistant.tool` (the bridge's calls since #2133 step 4; their old names `orchestrator.tools` and `orchestrator.tool` until #2532, and `apps.sessionTools` and `apps.sessionCall` until #2231, §3.2), or one whose `sessionId` is not the credential's session, is answered `ok: false` (`internal`) without running. Under the keeper the key is the front door's token, so the credential works with every host behind the door.
- **A host draining before a stop** (`host.stop {ifIdle}`; a swap's drain until #1895 step 4 PR 5) refuses new RPCs, and answers RPCs still running at its bound (10 s), with `internal` and `retryable: true`: a refused call never ran, and a cut one is stated in the message as possibly done, so the caller checks before it repeats. The code stays `internal` because a client drops a frame whose code it does not know.
- **The limited credential** (#1405). `hello.token` may instead be the limited credential (`ccl1:<mac>`, an HMAC of the label `centralu limited token v1` keyed by the token; `transport/limited-token.ts`), meant for every process of the person's user other than the window: an agent, a script it wrote, a tool. The socket is a client like a window's (replay, events, terminal frames), but each RPC is first judged by `transport/method-rights.ts`: an everyday method runs; anything else (what cannot be undone or widens what runs without asking, the person's own answers, a hub's `host.*` calls, the bridge's channel, an unknown name) is answered `ok: false` with `code: 'internal'` and `data: { refused: 'rights', rights: 'asks' | 'window' | 'link' | 'bridge' | 'unknown' }`, without running and before the router, so a call naming a linked machine's session is never relayed. Its `res` frames answer none of the host's own calls (the reverse direction is a hub's). The handler's `RpcContext.rights` says `full` or `limited`. An `asks` call waits for the person instead, where the host can ask (#1405 slice 3, `host-requests.ts`): the host raises a `host_request` (the card's whole question, the method, and what the program called itself in `hello.client`, quoted and cut to 60 characters), and the call answers with the method's own result once a window holding the token answers `requests.answer { requestId, decision: 'allow' | 'deny' }`. It ends unrun, `ok: false` with `data.refused` of `no_window` (no window that said `hello.shows: ['host_requests']` holds the token: refused at once), `too_many_requests` (8 wait), `denied`, `withdrawn` (the program's socket closed, or the host stopped), `expired` (15 minutes) or `not_done` (the trash changed while the card stood, there was nothing to delete, the parameters do not fit the method's schema, an id names nothing this computer has, what the card named changed before Allow, or the parameters are too long to show whole: over 2,000 characters; a field the schema does not take is dropped before the card, and the call runs with the parameters as parsed). A request also ends `withdrawn` when no window shows requests for 30 seconds. `trash.empty` answers `failed` with each session whose purge failed. `requests.list` gives the requests waiting, for a window that reconnects. The trash's deletes ask with the Assistant's own trash card and read the trash again after Allow; `trash.empty` then deletes only the rows its card listed. Under the keeper the key is the front door's token, so the credential works with every host behind the door; a host from before #1405 refuses it at hello (4001). A session's credential, `ccs1:<sessionId>:<mac>` (an HMAC of `centralu session token v1\0<sessionId>` keyed by the token; `transport/session-token.ts`), has the same rights and names a session: `RpcContext.session`, and `HostRequest.session` (that session's name, quoted, null for the plain credential) on a card its call raises. Every agent the host starts has it in `CC_HOST_CREDENTIAL`, with the host's address in `CC_HOST_URL`. One naming a session this host does not have is refused at hello (4001).
- **A dev browser tab the person trusted** (#2469, additive; [security-boundaries/dev-browser-tabs.md](security-boundaries/dev-browser-tabs.md)). A `pnpm dev:live` page holds the limited credential, so what it sends is a script's. It may ask the person to send as them: `host.devTabCode {}` (everyday) answers `{ code }`, a code the host chose for that socket, which the page shows; `host.trustDevTab { code }` (`asks`) raises the person's card with that code and the page's `Origin` and answers `{ ok: true, key, expiresAt }` once allowed: refused `not_done` for a code the host did not give that socket (one code raises one card), an `Origin` other than `http://127.0.0.1:5173`/`5174` or `http://localhost:5173`/`5174`, a session's credential, or a `centralu serve` host. The page keeps `key` in its sessionStorage and sends it as `hello.devTabKey` at every reconnect; the host answers `hello_ok.trustedDev: true` when it restored the trust on that socket (a key it issued to that origin, unexpired, not taken back), and the latest such hello holds it alone. A trusted socket's calls carry `RpcContext.trustedDev`: its text is stored and relayed as the person's, its rights stay the limited credential's. It ends when the tab closes (the key goes with it), 24 hours after the Allow, at `host.revokeDevTab { id }` from the window's list `host.devTabs` (`DevTab`: `id`, `origin`, `grantedAt`, `expiresAt`; both `window`), and at a restart of the host, which keeps no key. An older host drops `devTabKey`, answers no `key` and has no `host.devTabCode`. A socket holding the limited credential is sent no `host_request` or `host_request_resolved` event, live or replayed: it cannot answer one.
- **A proof before the hello** (#838). A client may first send `{ kind: 'prove', nonce }` (base64url, 22–128 characters); the host answers `{ kind: 'proof', nonce, mac }`, the HMAC-SHA256 of `centralu host proof v1\0<nonce>` keyed by its token, and still expects a hello. Once per socket, before hello: a second one closes the socket (4001), and one after `hello_ok` is ignored, as a second hello is. Since #1405 a `prove` may name `credential` (8 hex characters, the id of the full credential the asker was given by `centralu serve --pair`): a serve host then answers the HMAC-SHA256 of `centralu host proof v2\0<nonce>` keyed by that credential's verifier (its SHA-256, as hex), and otherwise, or for an id it does not hold, the v1 proof under its key. The hub sends it to a linked machine whose connection line says `proof`, and sends the hello only if the mac is right: the forward's local port can be taken by another account on the hub, and the hello carries the token. Since #1711 (additive, [plans/key-pairing.md](plans/key-pairing.md) §4.3): a `prove` may name `key` (8 hex characters, a key entry's id); a `proof` may carry `hostNonce` (32 base64url characters), `hostKey` (43) and `sig` (86); a hello may carry `auth { key, sig }`. Each malformed one reads as absent. A serve host (slice 3) answers a `prove` naming `key` with the v1 `mac` plus `hostNonce`, `hostKey` and `sig`, its Ed25519 signature over the link transcript; a `nonce` that is not exactly 24 bytes, or an id naming no key entry, closes the socket (4001) with no proof. A hello whose `token` is `LINK_AUTH_MARKER` is full only with an `auth` for the entry that socket's `prove` named, signed by that entry's public key over the same transcript; anything less is refused (4001), neither full nor limited. An `auth` beside any other token is ignored: it never makes a limited or a verifier hello full. What the `prove` left is dropped at the socket's first hello, whatever its outcome. A hub sends none of these before slice 4.
- **Nothing but hello goes out before `hello_ok`** (#82). The client reports `connected` and sends its queued calls, in the order they were made, only once `hello_ok` arrives; before that it ignores every other frame. A socket that opens but never answers is dropped after 10 seconds and retried, and the host closes a socket that has not sent a valid hello within 10 seconds (4001), or whose first frame is not a hello of at most 64 KiB (4001; more than that read from the socket before hello cuts it). A frame over 100 MiB closes the socket with 1009. Before #82 the client flushed its queue the moment the socket opened, so a refused handshake turned calls the host never ran into "connection lost, may have reached the host".
- Two kinds, by direction: **RPC** (request/response, UI→host) and the **event stream** (host→UI, one-way push).
- **The reverse direction** (#550, [plans/remote-hub.md](plans/remote-hub.md) §12.7). A host may call a hub linked to it over the socket the hub opened: an `rpc` frame sent by the host, answered by the hub with `{ kind: 'res', id, ok, result?, error? }` under the same id. The host sends one only on a socket whose hub said it answers them (`host.hubOffer`), and reads an answer only for a call it sent on that socket; a call is withdrawn with a reverse call of `call.cancel { id }`, and fails when its socket goes. The hub may hold a call's limit with a call of its own, `call.hold { id, held }` (#2271, `HOLD_CALL_METHOD`): while held, the host's limit for that call stops, and released, it runs on with what it had left. The host reads it only for a call it sent on that socket and answers `{ ok: true }` either way. Held for `CALL_HOLD_MAX_MS` (4 hours) in all, the call ends as one that ran out of time; the socket's end and `call.cancel` end a held call as any other. A host from before it answers "Unknown method", which the hub ignores, and its call runs to its limit as before. The hub answers only through the handler its link was given (an allowlist), at most 16 at once, and drops the call otherwise, as every build before it does; a host from before it answers a client's `res` with "Unknown frame". A window never receives one.

```ts
// envelope
type Rpc     = { kind: 'rpc';   id: string; method: string; params: unknown }
type RpcRes  = { kind: 'res';   id: string; ok: true; result: unknown }
             | { kind: 'res';   id: string; ok: false; error: ProtocolError }
type Push    = { kind: 'event'; seq: number; sessionId?: string; event: NormalizedEvent }
```

- `seq` is a monotonically increasing number assigned by the host. On reconnect, `subscribe({ afterSeq })` replays what was missed — **the key device that stops a reconnect being a loss of state.**
- **A seq means something only in the host lifetime that assigned it** (#82). Every host process has a random `streamEpoch`, sent in `hello_ok`; a reconnect sends `afterSeq` together with that epoch. The host replays only for its own epoch: a cursor with another epoch, or a positive `afterSeq` with no epoch, gets `resyncRequired` and no events. The client also compares the epoch in `hello_ok` with the one its cursor came from and resyncs on a difference. This covers the case #173's `currentSeq` check could not see: a host that restarted at the same address and had already numbered past the old cursor used to hand out the tail of its own lifetime as "what was missed" (measured: a client holding A1..A3 received `A1, A2, A3, B4, B5`).
- The host keeps recent events in a ring buffer (+ the store). If afterSeq is outside the buffer it sends `resync_required` and the UI reloads the snapshot: the session list, and the stored conversation of every session it holds one for (#173).
- **The buffer is bounded by size as well as by count** (#392). It holds the last 2,000 events, and drops the oldest sooner once their serialised size passes the replay budget below: an image event carries its whole base64 image, so 2,000 of them could pin hundreds of MB. Nothing past the budget could be replayed anyway, so a client sees no difference: a cursor pushed out gets a resync either way. The newest event always stays, however large.
- **A replay is priced before it starts** (#82). The host adds up `hello_ok` and every replayed frame as bytes on the wire, WebSocket framing included, and if the total is over the replay budget (16 MiB) it answers `resyncRequired` with its `currentSeq` and sends no replay at all. Starting a replay and cutting it halfway would leave the client's cursor where it was, and every reconnect would ask for the same window again — a reconnect loop that never converges. On any resync the client moves its cursor to `currentSeq`, so the next reconnect starts from there.
- **Each event is handed on once** (#82). The host ignores a second hello on a socket that is already authenticated (it used to replay the window again), and the client drops every event whose seq is not above the last one it handed on.
- A hello without `afterSeq` or `streamEpoch` is a first contact. The host still replays its buffer, but the client does not pass those events on as new — they ended before this page attached, and the session list plus the stored conversation are its starting point (the client takes `hello_ok.currentSeq` as its cursor, and the duplicate filter drops the replay). If the client had been talking to an earlier host (the desktop moved to a new port), it raises `resync_required` so the UI re-reads what it holds. After the first `hello_ok` every reconnect carries a cursor, even `afterSeq: 0`.
- An `afterSeq` above the host's `currentSeq` means the host restarted at the same address and numbers from 1 again (web and dev mode). The host answers `resyncRequired: true`, and the client drops its own `lastSeq` to the host's `currentSeq` so later reconnects ask from the new numbering.
- An RPC rejected with `connection_lost` may still have reached the host. The UI keeps a sent message pending and, once reconnected, checks the stored conversation before it gives the text back as unsent (#173).
- **A call whose outcome is unknown is never sent again** (#82). Only a call that went out over an authenticated socket and lost its answer is rejected with `connection_lost`; its error says the host may or may not have done it and is not `retryable`, because retrying a rename, a send or a commit blindly could do it twice. A call that was still queued when the socket went away was never sent, and goes out after the next `hello_ok`.
- **Pending and outbound work is bounded** (#82); these bound what one connection can make either side hold, not process memory.
  - Client: at most 512 calls waiting at once and 64 MiB of unsent frames. A call over either bound is refused before it is queued, with `overloaded` and `retryable: true` — nothing was sent, so its outcome is certain.
  - Host: a socket whose undrained backlog is already over 64 MiB has stopped reading (a suspended WebView, a hung client) and is cut; it reconnects when it wakes and gets a replay or a resync. The host's agents never wait on a viewer. The rule is "already over", not "this frame would cross it", because single frames in the tens of megabytes are legitimate (a large diff, an image).
- **Shutdown has deadlines** (#82). The host's `close()` sends every socket a close frame, gives it 250 ms to answer, then cuts it, and drops plain HTTP connections outright; a second `close()` returns the same shutdown. Before, a peer that never answered the close frame held shutdown for `ws`'s 30 seconds, past the desktop supervisor's 3-second budget. The client's `close()` leaves no reconnect, handshake or call timer behind, and a call made after it fails at once with `connection_closed`.

## 2. NormalizedEvent (product spec §6.2, made concrete)

The **canonical union lives in `packages/protocol/src/events.ts`** — every field, every
default, and the reasoning comments. This list is the map, grouped by what the event is
for; the golden-fixture test (`protocol.test.ts`) fails the moment a type exists in the
schema without appearing here-adjacent fixtures, so the schema cannot quietly outgrow
its own examples.

```ts
type NormalizedEvent =
  // conversation content (persisted via seq except where noted)
  | { type: 'message_delta';    sessionId, role, text, messageId? }  // streaming body; messageId: which message it belongs to (#212), which keeps it one row across tool rows (#2657)
  | { type: 'reasoning_delta';  sessionId, text?, estTokens?, messageId? }  // #58: codex gives summary text; claude only a token estimate
  | { type: 'user_message';     sessionId, seq, text, from? }   // human input, or another session's instruction (FR-11)
  | { type: 'tool_call';        sessionId, callId, summary: ToolSummary, input? }  // input: the raw tool input (#221)
  | { type: 'tool_result';      sessionId, callId, ok, summary, output? }           // output: the whole result text (#221)
  | { type: 'message_image';    sessionId, mime, data, path?, name?, note? }  // #40; note explains display failures; name is the path of the viewed file (#1464)
  | { type: 'compaction';       sessionId, failed, reason?, before?, after? }  // FR-14 marker: claude compact_boundary, codex a completed contextCompaction item (#303); `after` moves a known context reading there as an estimate (#1282)
  | { type: 'conversation_reset'; sessionId, trigger? }       // #304: the tool started a fresh conversation (Claude's /clear); a marker, and the gauge empties
  | { type: 'notice';           sessionId, level: 'info'|'warning'|'error', text, oncePerSession?,
      from?, label?, audience?: 'you'|'centralu', summary?, items?, hint?,
      mail?: { threadId, messageId }[] }  // #304: text the tool wants read, one line; #342: made readable; #2333: a mail line's messages
  // in-turn progress (display-only, never persisted)
  | { type: 'activity';         sessionId, activity|null }      // compacting / reviewing / retrying (codex reconnecting, claude api_retry)
  | { type: 'plan_update';      sessionId, steps: {text, status}[] }  // #58: codex turn/plan/updated, claude's TodoWrite or task list (#843), a snapshot
  | { type: 'tool_output_delta';sessionId, callId, text }       // #58: live command output tail; #98: a subagent's steps, on the Agent call that spawned it
  // what a native subagent did — kept apart from the conversation (#222)
  | { type: 'subagent_event';   sessionId, parentCallId, step: SubagentStep, stepSeq? }  // step: a message_delta, reasoning_delta, tool_call or tool_result
  // things a person must answer
  | { type: 'approval_request'; sessionId, requestId, detail: ApprovalDetail }
  | { type: 'approval_resolved';sessionId, requestId, decision }
  | { type: 'question_request'; sessionId, requestId, questions: Question[] }  // AskUserQuestion
  | { type: 'question_resolved';sessionId, requestId }
  // session state and gauges
  | { type: 'turn_complete';    sessionId }
  | { type: 'state_change';     sessionId, state: SessionState, reason?, origin?: { seq, from }, continues?: 'compaction' }   // origin: the message the tool ran this turn for, when a sender gave it (into a turn before it, or at rest behind another message) (#1604); continues: the turn is a compaction's next step, going on with the work of the turn that asked (#2164)
  | { type: 'usage_update';     sessionId, tokens: TokenUsage, request?: RequestInput }  // request: one model request's input, for the prompt cache (agent-host/prompt-cache.md)
  | { type: 'context_update';   sessionId, used, window, exactness: 'exact'|'estimate', model?, capped?, compactAt? }  // model: the model the tool resolved the name to (#1376); window: the model's full window as the host says it, capped: only a floor under it is known, compactAt: where the process compacts, in tokens, as the adapter says it (#1553)
  | { type: 'limit_reached';    sessionId, resumeAt?, usedPercent?, windowMins? }
  | { type: 'session_title';    sessionId, title, auto }        // auto=false: human-given, never overwritten
  | { type: 'settings_changed'; sessionId, model, effort, verbosity, serviceTier?, permissionPreset?, by?, person? }  // #30: a non-human hand changed settings; by 'tool': the agent tool switched by itself (#304); person: a client called agents.updateSettings (#659)
  | { type: 'files_touched';    sessionId, paths: string[] }    // FR-2 conflict detection, FR-5 highlighting; once the change went through (#843)
  | { type: 'goal';             sessionId, goal: SessionGoal|null }  // the badge; codex announces it, claude's is read from the CLI's /goal replies and Stop hook feedback
  | { type: 'background_tasks'; sessionId, live: BackgroundTask[], ended?: BackgroundTask[], clearEnded? }  // #290: the live set (REPLACE) and what just ended
  | { type: 'agent_version';    sessionId, version }            // #297: the CLI version this process runs, once per process; kept as SessionInfo.agentVersion
  | { type: 'session_live';     sessionId, live, reason? }      // #568: the process ended because the session went to sleep (reason 'asleep'), or a resume brought it back
  | { type: 'interruption';     sessionId, interruption: Interruption|null }  // #698: why the last turn did not finish (network, limit, quit, shutdown, interrupted, reconnecting); kept as SessionInfo.interruption; `autoContinue` is the wait Centralu continues it after (#1415); `gaveUpAfter` (additive, #2360) the continues it made before leaving the stop to the person, absent from an older host, which writes a conversation line instead
  | { type: 'history_synced';   sessionId, added }              // a conversation continued elsewhere was caught up
  | { type: 'session_deleted';  sessionId }
  | { type: 'session_owner';    sessionId, askedBy|null, parentSessionId|null }  // #693: a handoff moved this child to the session that took over (a settled one too when the original goes, #738); the sidebar hangs it there. #1038: also the hub naming its session that started a linked machine's child (null once that session is gone)
  // app-scoped (sessionId optional — not every fact belongs to a conversation)
  | { type: 'update_status';    status: UpdateStatus }          // #43; autoApply (#352) defaults to false
  | { type: 'mail_changed';     threadId, toPerson?, arrived? } // #1347: a mailbox thread changed; the Inbox reads again. App-wide, never forwarded from a linked machine. `arrived` (#1630): a new message the person can read, not their own ({ messageId, from: MailParty, kind, preview }); one window of the machine raises one OS notification for it, by `messageId` (#2168)
  | { type: 'update_apply_request'; requestId }                 // #665: an agent's "Apply now"; each window answers with updates.answerApply
  | { type: 'update_apply_go';  requestId, ticket }             // #665: only the window holding ticket relaunches: updates.reportApply started, then the outcome
  | { type: 'agent_versions';   status: AgentVersions }         // #297: { installed: {tool: version|null}, autoApply (defaults to true), checkedAt }
  | { type: 'tool_setup';       tool, setup: ToolSetup }         // #59: an install's progress and end, a sign-in's start and end, a session that found the tool signed out; never the sign-in address
  | { type: 'fs_changed';       projectId, dirs: string[] }     // #34
  | { type: 'themes_changed' }                                // #312: a file in <data>/themes changed — re-read themes.list
  | { type: 'prefs_changed' }                                 // #1306: the screen preferences changed (a window, or the Assistant) — re-read prefs.get
  | { type: 'host_request'; request: HostRequest }            // #1405: a limited caller's call waits for the person; answer with requests.answer
  | { type: 'host_request_resolved'; requestId, outcome }     // #1405: allowed, denied, withdrawn (its program left) or expired (15 minutes)
  | { type: 'assistant_proposals_changed' }                   // #703: an MCP-server or skill proposal was saved, approved or dismissed — re-read agents.mcpProposals and agents.skillProposals; `orchestrator_proposals_changed` from a host of beta.57 to beta.84 (#2532)
  | { type: 'machine_status';   machine: MachineInfo }          // #82: a linked machine's link changed state; the whole record (§6)
  | { type: 'machine_resync';   machineId }                     // #82: re-read that machine's sessions and projects (§6)
  | { type: 'error';            sessionId?, error: ProtocolError }
```

**A tool call's `summary` is its card; `input` and `output` are its record, and they never leave the host**
([#221](https://github.com/ijun17/centralu/issues/221)). The adapter sends both: `summary` is what the card shows (a
command, a path, the first 2,000 characters of a result, the same for both tools), `input` is what the tool received
(a Write's content, an Edit's both sides, Codex's file changes with their diffs) and `output` is the whole text it
answered, images excluded (they are attachments, #40). The host stores the event as it came and strips `input` and
`output` from everything it sends — the event stream and the history pages (`messages.load`, `trash.read`) — so on this
wire the two fields are always absent. They are declared here because the stored payload is this event, and a reader of
the store that asks for them by name (`Store.loadMessages(…, { full: true })`) gets this shape. Why they stay behind:
[security-boundaries/untrusted-text.md](security-boundaries/untrusted-text.md#tool-output-in-the-store).

`ToolSummary.readOnly` is no longer set or read ([#428](https://github.com/ijun17/centralu/issues/428)). It was a
hint to collapse a read-only tool's card, but every card folds now, nothing on the screen read it, and the two adapters'
guesses had drifted apart (Codex called every `git` command read-only, `git push` included). The field stays in the
schema, optional, so events and stored records from older builds still parse; a reader must not rely on it.

`ToolSummary.centralu` marks a call to one of Centralu's own servers ([#730](https://github.com/ijun17/centralu/issues/730)):
`centralu` or an app (`app`: an `app call`, or a recorded call to an app's `app-<id>` server), with the bare tool name, what the call did in words (`label`, "Started a
session", from the call's action) and the session it names (`sessionId`). The adapter sets it because only it knows the server: Claude names the
server inside the tool name, but Codex names it apart, so the screen could not tell Codex's `sessions` from
another server's tool of that name. For these calls the adapter titles the card by the argument a person follows the
call by (the job, the text sent, the words looked for; else the words). `app-<x>` is only a name's shape (a repository's
`.mcp.json` may hold such a server), so an adapter marks a live call as an app's only for an `app call` naming
an app the session has (`keepAttachedAppMarks`, #2231), and never a call to an `app-<x>` server. A record an older host wrote has no mark; the screen then reads Claude's `mcp__centralu__…`
names, and `mcp__app-<id>__…` only for an app it knows (`centraluCallOf`); Codex's stay ordinary cards. The card links
the session the call's arguments name, whole or by its short id, or, for a start only, the `(short id)` its answer
names first (a list's first id is no one's). The card draws a marked call with Centralu's mark (an app's window icon and name for an app's tool),
the words, the title and a link to the session it names, on a stronger left edge; a session's preview reads
"<words>: <title>" (`toolCallLine`).

**A native subagent's steps are one wrapper kind, not the parent's events with a flag**
([#222](https://github.com/ijun17/centralu/issues/222)). Claude Code's `Agent` tool and Codex's `spawn_agent` run a
subagent whose text, reasoning, tool calls and results reach the host on the parent's stream. Each becomes a
`subagent_event` whose `step` is one of the parent's own shapes and whose `parentCallId` is the launching call: Claude's
`Agent` tool_use id (the subagent's `parent_tool_use_id`), Codex's `spawnAgent` collab item (whose `receiverThreadIds`
names the child thread) or, under its multi-agent v2, a `subAgentActivity` item that started (whose `agentThreadId` does). A subagent that launches its own tags that one's steps with its own launch call.

| Decision | Why |
|---|---|
| A wrapper kind, not a `parentCallId` on `tool_call` and the rest | A receiver that does not know a type ignores it (§4). With a field, every reader of `tool_call` would have to check it, and the first one that forgot would put a subagent's call back in the parent's conversation — the bug #98 removed. With a wrapper, the conversation, the state machine, unread and the turn logic skip it without a line each |
| `step` reuses the parent's shapes | The store keeps a step as it keeps the parent's rows, and the screen draws it with the same code (`messagesToChat`) |
| Each step is whole | Claude forwards a subagent's text a block at a time; Codex's child items are read when they complete. Nothing to stream, nothing to join |
| `stepSeq`, not `seq` | Its number among that launch's steps, set by the host when it stores the step. A `seq` would move the session's unread marker for something that is not the conversation |

On the wire a step's tool `input` and `output` are stripped like the parent's (`withoutToolRecord` looks inside the
wrapper). The steps are read back only by `messages.subagent`, which names one launch card; they are never in
`messages.load`. A running Claude agent's card still gets one line per step through `tool_output_delta`.

**What the agent tool tells its own user reaches the conversation as one line** ([#304](https://github.com/ijun17/centralu/issues/304)).
The #58 survey found the tools saying things Centralu dropped: Claude's `/clear` started a new conversation while the
screen carried on, a hook's block reason left a prompt unanswered with no word why, a Codex configuration warning
reached nobody. Three shapes carry them:

- `conversation_reset` is a marker, stored like `compaction`: the record keeps everything above it, the model knows none
  of it. The host and the UI empty the context gauge; the tool reports the new reading when the command's turn ends.
- `notice` is a marker too, in the tool's own words (`text`), with the tool's urgency folded into `level` (an unknown
  word from a newer host reads as `info`). `oncePerSession` marks text the tool repeats on every start: the host stores
  and sends it only if the session has no stored notice with the same text. Codex sends its configuration warning on
  every app-server start and every thread start or resume, twice each time (`configWarning`, then `warning`).
- A notice also says **who is speaking and what kind it is** (`from`, `label`: "Codex · config warning"), **who has to
  act** (`audience`: `you` for the person's own setup, `centralu` for how Centralu uses the tool; absent when the host
  cannot tell), and for a notice the host recognizes, a plain explanation (`summary`, with `items` one per line and a
  `hint`) that the screen shows first, with `text` one click away (#342). All six are optional: a notice stored before
  #342, or one the host cannot place, is drawn from `text` alone. An unknown `audience` word reads as absent.
- A mail delivery's line (`from: 'Centralu'`, `label: 'mail'`) names the messages it delivered in `mail`, each with its
  chain (the `threadId` `mail.thread` takes, the chain's root), so the window folds the line open to them and reads them
  with `mail.thread` and `lookIn: true`, which reads nothing for anyone (#2333). Optional, and malformed reads as absent:
  an older host's line, a row stored before it and the mailbox's other lines name none, and the line does not fold.
- `settings_changed` with `by: 'tool'` is a switch the tool made by itself — Claude Code's refusal fallback, another
  Codex client changing the thread. A notice in the conversation says what and why; the event updates the model shown.
- Every saved `agents.updateSettings` is broadcast as `settings_changed` with the full snapshot, `permissionPreset` included (#659). The
  caller gets the answer too, but every other window, linked machine and the person's own window (when an agent made the call)
  learns the new values only from this event. `person: true` marks a client's call and updates the values shown without the "Assistant changed" toast
  (a flag, not a `by` word: a build without the word would fail to parse the frame and drop it). The Assistant's own call
  sends `by: 'orchestrator'` in the RPC, also to a linked machine, and the change is broadcast as its own, so the toast stays.
- A per-project setting saved through RPC is announced with `projects_changed` (#719): `projects.setTrusted`, `projects.setCommands`,
  `projects.setWorktreeSetup`, `projects.setAgentInstructions` (#1161), `worktrees.setTrunk`, and the default tool and per-tool model and effort a session records. Every
  window re-reads the project list and takes the host's value of those fields (a listed row keeps its place and its `git`), so the
  ⋯ menu, the trust mark and the project's apps agree with the host. The hub forwards the event of a linked machine. It is sent when the saved value changed, not on every write; a window leaves a project alone while its own write to it is in flight and reads it again afterwards, and reads the list one at a time.

| Decision | Why |
|---|---|
| A notice is a stored marker, not a live toast | The person may not be looking when it arrives, and the reason a turn went unanswered must still be there when they come back. A toast would also interrupt for something that needs nothing from them |
| The tool's sentence as is | The same rule as an error marker: rewording it loses the cause |
| …with a plain explanation first, for the notices the host knows (#342) | The owner saw a `config.toml` warning and a deprecation addressed to Centralu one under the other, and they read as the same kind of problem. The explanation says whose it is; the tool's words stay on demand, so nothing is lost |
| The host writes the explanation, the screen only draws it | Recognizing a notice means knowing the tool's wording, which is adapter knowledge (`adapters/codex/notices.ts`). The UI stays tool-agnostic, and a stored notice reads the same in any later window |
| A notice addressed to Centralu stays in the conversation, marked `for Centralu` | The owner's decision (#342, 2026-10-05) over sending it to host.log: the person sees what the tool said, and the marker keeps it from looking like something they must fix |
| `oncePerSession` is decided by the host, against the store | The repetition crosses process lifetimes (every wake of a Codex session repeats it); only the store remembers across them |
| A `by: 'tool'` switch is recorded, not applied | The process already runs with the new value. The host takes only the fields that differ from what it launched, moves its launch record along (so it is not read as a change still to make), keeps a choice the person saved mid-turn, and leaves the project's remembered default alone. Without `by`, the event means the Assistant, as before |
| Events a starting session sends are held until it is registered | A new session is registered only once its adapter answers, and Codex's `configWarning` arrives while `thread/start` is answered (measured). It used to go out unnumbered and unstored |

**An agent's background work is one level, not a pair of edges** ([#290](https://github.com/ijun17/centralu/issues/290)).
`background_tasks.live` is every task running behind the session after a change, and replaces the last one; `ended`
carries the tasks that just left, each with how it ended. A task is `BackgroundTask`:

```ts
type BackgroundTask = {
  id: string
  kind: 'agent' | 'shell' | 'mcp' | 'other'  // an unknown word reads as 'other'
  description: string
  parentCallId?: string    // the call that started it; for an agent, the key of its steps (#222)
  ambient?: boolean        // housekeeping the tool says is not activity — listed, never counted
  stopsWithTurn?: boolean  // what interrupting the turn does to it, as measured per tool; absent = not measured
  stoppable?: boolean      // agents.stopBackgroundTask can stop it alone
  timer?: boolean          // a timer the tool holds (Claude's /loop, scheduled prompts), not work: no report is held for it (#721)
  status: 'running' | 'completed' | 'failed' | 'stopped'
  summary?: string         // how it ended, in the tool's words
}
```

`SessionInfo.backgroundTasks` holds the running tasks and then the ended ones still listed (at most 10, until
`agents.clearBackgroundTasks`). It is live-only, like `goal`: the tool process holds these tasks. Host, UI reducer and
mock all move the list with one function, `applyBackgroundTasks`.

| Decision | Why |
|---|---|
| A level with REPLACE semantics, not started/ended pairs | Claude's own `background_tasks_changed` is a level for this reason (sdk.d.ts): a missed bookend cannot leave a task "running" forever. The endings ride along, because a level alone cannot say a task was stopped |
| `stopsWithTurn` per task, not per tool | The tools differ within themselves: Claude stops a subagent with the turn and leaves a shell running; Codex leaves a child agent running (measured, [agent-host/adapters/contract.md](agent-host/adapters/contract.md)). Stop has to say which |
| Absent means not measured | A task the adapter has not measured gets "may keep running" on screen, not a promise either way |
| Ended tasks stay until cleared | The 2026-10-04 incident: two subagents stopped with an interrupt and nothing on screen said so for four hours |
| `capabilities.backgroundTasks` beside the event | Silence from an adapter that cannot see background work is not "none running"; the idle check (#297) must tell the two apart |

`ApprovalDetail` is **structured in advance by the adapter** so it carries what is needed to judge in-place banner approval (FR-3):

```ts
type ApprovalDetail =
  | { kind: 'command';   command: string; cwd: string;
      reason?: string; network?: { host: string; protocol: string };  // #683: kept from the request,
      stdin?: boolean; unsandboxed?: boolean }                         // said on the card
  | { kind: 'file_edit'; path: string; diffPreview: string; multi: boolean;
      change?: 'add' | 'update' | 'delete' | 'move'; movePath?: string }
  | { kind: 'other';     raw: string }                                 // always "needs review"
```

The judgement logic (core/approval) decides from `kind` alone — a worked example of anti-corruption keeping the UI from needing to know per-tool raw formats.

## 3. RPC methods (summary)

A method's params and results are zod schemas in `commands/methods/<concept>.params.ts` and `.results.ts`, joined by `methodsOf` in `<concept>.ts`. The host parses the params; a window reads results through `parseRpcResult`. The window's bundle takes the protocol through `@cc/protocol/client`, which leaves the params and the other schemas only the host parses out (#1648); the wire shapes are unchanged.

| Group | Methods | Notes |
|---|---|---|
| agents | `createSession, send, respondApproval, interrupt, resumeSession, deleteSession` | product spec §6.2. `deleteSession` moves the session to the session archive (FR-22); the person sees "Archive session…" |
| background tasks | `agents.stopBackgroundTask, agents.clearBackgroundTasks` | #290: stop one task the adapter marked `stoppable` (its ending arrives as `background_tasks`); take the ended ones off the list |
| agent CLI versions | `agents.versions, agents.setAutoApplyVersions, agents.applyVersions` | #297: the installed CLIs (`force: false` answers from a reading under 30 s old — a window gaining focus); "move idle sessions to a newly installed agent CLI" (on by default); restart every idle session that runs an older CLI, answering `{ restarted, busy }`. A session's running version is `SessionInfo.agentVersion`, null without a process. All additive: a window on an older host gets no answer and shows nothing ([agent-host/lifecycle/agent-cli-updates.md](agent-host/lifecycle/agent-cli-updates.md)) |
| tool setup | `agents.installTool, agents.cancelInstallTool, agents.signIn, agents.cancelSignIn` | #59 ([plans/antigravity-acp.md](plans/antigravity-acp.md) §3, §4, §8): Centralu's own install and sign-in of a tool that has them (Antigravity), each answering the `ToolSetup` as it stands, the rest coming as `tool_setup` events. `installTool { tool, machine? }` downloads the version the build pins, checks its sha256, and puts it in place whole; `signIn { tool }` has no `machine`: it signs in on the host's own machine, whose loopback the tool's redirect reaches. A tool installed and signed in from a terminal is refused. `agents.detect` carries `setup` for every tool (`state`: `not_installed`, `installing`, `signed_out`, `signing_in`, `ready`, `unknown`; `install`; `signIn`: `centralu`, `terminal` or `none`), so the header can mark each tool installed but signed out. `appFound: true` (optional, with `not_installed`): the tool's own app is on that machine though Centralu's connection to it is not. Additive: an older host answers "Unknown method" and sends no `setup` |
| idle sessions asleep | `agents.sleepPolicy, agents.setSleepPolicy` | #568: "Put idle sessions to sleep after" `{ afterMinutes }`, 15 by default, null never. A session the host puts to sleep sends `session_live` (`live: false, reason: 'asleep'`), and every resume sends `live: true`. Additive: a window on an older host gets no answer and hides the setting ([agent-host/lifecycle/agent-cli-updates.md](agent-host/lifecycle/agent-cli-updates.md#putting-idle-sessions-to-sleep-568)) |
| project folder on delete | `projects.deleteOutlook` | #1301: what deleting a project may do to its folder, `{ folder: 'stays' | 'may_move' | 'around_may_move' | 'unsure' }`, asked when the Delete project dialog opens; routed to the project's machine like `projects.delete`. Exact where `ProjectInfo.fromUserFolder` is not: real paths, as the give-back compares them (a junction, a link or a `subst` re-add counts; a UNC or unresolvable path, or one that does not resolve in 2 s, is `unsure`: the give-back counts it as at the folder, and the dialog says it could not check). Resolved off the host's event loop. A host before it answers "Unknown method", and the dialog goes by the mark |
| new project preview's refusal | `projects.createPreview` | #2633: beside `error` (the dialog's sentence), `refusal` is why `projects.create` would refuse as a fact, `{ reason, ...data }` (`reason` a short word: `bad_name`, `not_full_path`, `no_default_location`, `no_folder`, `parent_is_file`, `name_taken`, `bad_source`, `bad_branch`, `no_folder_name`, ...), or null, so a hub's agent is told the fact in its own words and never the machine's sentence. Additive: an older host sends none, read as null, and its `error` reaches the hub's agent as the cause |
| mailbox | `mail.list, mail.tasks, mail.thread, mail.reply, mail.close, mail.held, mail.resume, mail.wake` | #1347 ([plans/mailbox.md](plans/mailbox.md) §12.2): the person's side of the mailbox. `mail.list` answers `{ threads, held, waiting }` (the threads the person is in, unread first; mail held for them to act on, with why; sleeping sessions waiting for "Wake them / Leave them"), `mail.thread { threadId, after?, all? }` one thread with up to 100 messages from where the person last read, marked read for them (`more` says there are further ones; `canReply` says whether the person has anything in it to answer, which the window reads before it offers a reply box, absent from an older host). `mail.tasks` (#1577) answers `{ tasks }`: the messages on this host that wait for a reply (tasks, and messages that need one), every one still open and the newest 200 of the rest, whoever sent them, one `MailTaskRow` per recipient with the host's state word (`open`, `running`, `held`, `review`, `released`, or `done` with its `outcome`); a row the person dismissed is not listed; `capped` is how many open rows are listed when more are open than the host lists (2,000 rows at most, a message's rows all or none, so the unit is the list's own row), else null (absent from an older host: null). A hub lists its linked machines' work too (#2268, [plans/linked-mail.md](plans/linked-mail.md) §11): a machine's rows in the hub's terms, one row per message and recipient, a machine's `root` as `<machine>.<root>`; `unreached` (additive, default none) names each machine whose rows could not be read, a machine that answers "Unknown method" left out unnamed, and so are a machine's rows of its own Inbox (its own person's, and those held there for them); `capped`, when a host capped, is how many open rows the merged list shows. `mail.thread` with such a `<machine>.<root>` (what follows the prefix being a mail id) is asked of that machine with `lookIn: true` (additive, default false: read it for nobody; a host from before it drops it and reads for its person as before) and answered in the hub's terms, with `lookIn: true` and `canReply: false`. `mail.thread` on a chain the person is not in, or where nothing of theirs is left to read (#1577, the person looks in), answers every message of it with `lookIn: true`, and reads, settles and marks nothing for anyone (in a chain they are in, the sessions' messages to each other come too, read for nobody); a reply there is refused `unknown_message` and `mail.close` `not_yours`. Additive: an older host answers "Unknown method" to `mail.tasks`, and Tasks lists nothing; its `mail.thread` has no `lookIn`, read as false. `mail.reply` and `mail.close` are the person's acts (`mail.reply { threadId, text, kind?, answers? }`: `answers` names the question in the thread that `text` answers, #1630: one of its choices (recorded as picked) or, since #2191, the person's own words; the answer goes to that question and not to the newest open one, and a question already answered refuses it with the reason `answered`; a host from before #2191 takes only a choice and refuses other words, and one from before #1630 ignores the field and answers the newest open question. A message in `mail.thread` carries `choices` (a session's question to the person: the answers it offers, 2 to 6, the sender's words, not in `facts`) and `replyTo` (the message it answers), both absent from an older host) (a close withdraws what the person asked in the chain and tells each session that had it once, in a notice that wakes no one; it stops no turn, plan C12; `mail.reassign` and `mail.unblock` were retired, §3.2), and their words are theirs by the host's account of who asks, never by a field of the call. `mail.held { action: 'release' \| 'dismiss', recipient, messageIds }` sends held mail now or lets it go; `mail.resume { threadId }` lifts a pause an earlier build put on a thread's turns (nothing pauses mail now, #2014); `{ sessionId }`, the Resume of a session's budget, is still accepted and resumes nothing (#2247); `mail.wake { wake }` answers the crowd of sleeping sessions. A rule that says no is the error `refused` with `data.reason` (§5). The hub's own mailbox: never forwarded, but for `mail.tasks` and a machine's `mail.thread` (above). Additive: an older host answers "Unknown method" and the window shows no mail |
| trash | `trash.list, trash.read, trash.restore, trash.purge, trash.empty, trash.readRun, trash.purgeRuns` | the session archive's methods, with the way out of it (FR-22): list, read, restore, delete for good, delete all archived sessions. The archive was called the trash until #1404; the method names keep `trash.` because the protocol only grows. The person's alone: no agent tool or app capability reaches it. `trash.list` also carries the records of deleted app-agent sessions (`runs`, #378), read with `trash.readRun` and deleted with `trash.purgeRuns`, on the machine whose app ran (`machine`, as an archived session's); `trash.empty` leaves them to the window |
| subagent steps | `subagents.usage, subagents.trash, trash.restoreSubagentSteps, trash.purgeSubagentSteps, messages.subagentTrashed` | #418: what each live session's subagent steps take (`{ sessions: SubagentStepsHeld[] }`: runs, steps, bytes, largest first); moving one session's steps to the session archive while the session stays (answers `{ steps, bytes }` moved); putting them back, or deleting them for good. In the archive they are `trash.list`'s `subagentSteps` (`TrashedSubagentSteps[]`), their bytes in its total. `trash.empty` leaves them, as it leaves the run records (#378): the window deletes each entry it listed with `trash.purgeSubagentSteps { sessionId, upTo }`, `upTo` being the `deletedAt` it showed, so steps moved there after it read the archive stay. `messages.subagentTrashed { sessionId, parentCallId }` answers `{ steps }`, how many of one launch card's steps are in the archive, so the card says where they went. The person's alone, like the rest of the archive. Additive: a window on an older host gets no answer and shows none of it |
| messages | `messages.load, messages.subagent, messages.search, messages.image, messages.resolveFile` | a history page; one launch card's subagent steps, read when the person opens them (#222); search over what was said; a local image a reply names (`![a](/path/shot.png)` or `[a](/path/shot.png)`), read by the session's host because the window cannot load a file path: `{ sessionId, path }` with `path` as the reply wrote it, answered `{ ok: true, mime, data, file? }` or `{ ok: false, reason, message, file? }`. `reason` is `not_mentioned` (no reply of this session wrote it; nothing is touched), `not_found`, `not_an_image` (by its bytes: PNG, JPEG, GIF and WebP only), `too_large` (`IMAGE_PREVIEW_MAX_BYTES`, 10 MB) or `unreadable`; `file` is the resolved path on the host's machine, for revealing it. `messages.resolveFile { sessionId, path }` resolves any local file or folder a reply linked (`[zip](/path/out.zip)`, `~/…`, `file://…`) to `{ ok: true, file }` or `{ ok: false, reason: 'not_mentioned' \| 'not_found' \| 'unreadable', message }` using the same reply-mention, on-machine, and Windows link-walk checks without reading file bytes, refusing filesystem roots (`/` / `C:\`), and short-circuiting linked-machine sessions locally on the hub (`noRemote`). The window hands `file` only to `reveal_path` (never OS execution). A refusal is an answer, not an error. Additive: an older host answers "Unknown method" ([security-boundaries/desktop.md](security-boundaries/desktop.md#images-a-reply-names)) |
| grid | `grid.get, grid.set` | the grid's panels in order, written whole (product spec §5.4). Each is a `GridPanel`: `{ kind: 'session', sessionId }` or `{ kind: 'app', projectId: string \| null, appId, span? }` (`null` is a user-folder app) — #288. `span` (#306) is the `{ cols, rows }` the person chose for that app panel from its top bar, each 1 to 4, absent when none was chosen; a host from before it strips it and the panel falls back to its defaults. `machine` (#82, additive) names a linked machine for its user-folder app, whose null project cannot; the hub keeps another machine's app panel while it knows that machine and project ([plans/remote-hub.md](plans/remote-hub.md) §11.8). Both speak panels: `grid.get` answers them, and `grid.set { panels }` takes them (the pre-#288 bare session ids left with #1143). The UI still sends `grid.get { tagged: true }`, which a host up to 0.1.0-beta.45 needs to answer panels. `grid.set` takes at most 256 and answers what it stored: duplicates, unknown sessions and an app of an unregistered project left out. Whether an app exists is not checked — the app list can lag behind its folder, and the screen leaves out an app it cannot find. The shape is the panel's identity alone, so it can move to the client unchanged (#82) |
| machines | `machines.list, machines.add, machines.sshHosts, machines.probe, machines.remove, machines.reconnect, machines.disconnect, machines.revokeCredential, machines.setAutoReconnect, machines.acceptVersions, machines.install, machines.update, machines.cancelUpdate, machines.rollback, machines.uninstall, machines.autostart, machines.activity, machines.hubAuto, machines.setAsks, machines.askConsents, machines.withdrawAsk` | #82: the hub's links to other machines (§6), and the Centralu it installs there (docs/agent-host/remote/hub-links.md). `machines.sshHosts` and `machines.probe` (#514, additive): the hosts of the hub computer's ssh config, and what runs at one before it is linked. `machines.update { machineId, when? }` (#1399, additive `when`): `idle` (the default, and what an older window means) installs beside and waits until no session there is in a turn before it stops the host, the machine's `operation.step` being `wait_idle` meanwhile; `now` stops it at once and the answer's `note` says how many sessions' turns that ended. `machines.cancelUpdate { machineId }` (#1399, additive) ends the wait. `MachineInfo.operation.count` (#1579, additive, optional) says how many the wait is for: with `wait_idle` the sessions in a turn, with the new step `wait_open` (only terminals and project commands left, in the hub's own catch-up) the open terminals and commands; an older window shows `wait_open` as a bare step and has no Cancel for it. `MachineInfo.followHub` (#1508, additive, optional): the hub's own update of the machine to its version, started while its automatic updates are on, that did not go through (`version`, `failed`, `retryAt`, null when it does not try again). The wait goes on through failed readings once one has succeeded (`operation.step` `wait_unread`), and `MachineInfo.updateWaits` (#1399, additive, optional) tells a window that this hub waits: an older hub sends nothing and stops at once. `machines.disconnect` (#1134, additive): closes a link without unlinking. `machines.setAutoReconnect { machineId, autoReconnect }` (#1341, additive): the machine's Auto reconnect switch. `machines.setAsks { machineId, on }`, `machines.askConsents` and `machines.withdrawAsk { machineId, sessionId, projectId }` (#550, additive): the switch that lets a machine's sessions ask this computer's projects, and the pairs approved on its card ([plans/remote-hub.md](plans/remote-hub.md) §12.7); `MachineInfo.asks` says the switch and why it cannot work. Always the hub's own, never forwarded. `machines.hubAuto { machineId, allowed? }` (#1273 review, additive) reads or sets that machine's own "Allow auto from a linked computer" over the link (`host.hubAuto` / `host.setHubAuto` there), answering `on`, `off`, `older` (its Centralu predates it) or `unreachable` (the link is not up), for Settings → Machines. `machines.revokeCredential { machineId, credentialId }` (#1405) withdraws one of the machine's other full credentials there (`centralu serve --revoke`), never the hub's own; `MachineInfo.otherCredentials` (additive) lists them as `{ id, label, created, replaced, hubsName, gone? }`, as the machine named them when the link opened and then as `host.credentials` says every 30 seconds (labels cleaned to one line), null while not connected or not known: `replaced` when its pairing took the place of an earlier one of its label asked for another way (a routine re-pairing of the window or a hub is not marked), `hubsName` when it carries this hub's own label and this hub did not make it, `gone` (additive) when it is no longer held but something said hello with it there. The first 32; `otherCredentialsMore` counts the rest, and `ownCredentialGone` says this hub's own is no longer there, or was withdrawn while its link held it (kept while the hub runs). `credentialFileUnreadable` (#1405 review, additive) says the machine's `serve.json` cannot be read there, from `host.credentials` or from the link closed as "credential file unreadable". |
| host | `host.stop`, `host.activity`, `host.sessions`, `host.readSession`, `host.recall`, `host.lastAnswer`, `host.send`, `host.hubAuto`, `host.setHubAuto`, `host.handover`, `host.systemEnding`, `host.devTabCode`, `host.trustDevTab`, `host.devTabs`, `host.revokeDevTab`, `host.credentials`, `host.hubOffer`, `host.mail`, `host.mailRows`, `host.mailMove`, `host.cards`, `host.answerCard`, `host.stopTask`, `host.apps`, `host.appCall`, `host.appCancel`, `host.appNotice` | #82: ends this host the way a signal would, answering first. For `centralu serve --stop` ([agent-host/remote/serve.md](agent-host/remote/serve.md)); a host the app runs refuses it (the window that started it stops it, for an update, by a line on its stdin, #1895: [agent-host/lifecycle/updates.md](agent-host/lifecycle/updates.md)). Never forwarded. `host.stop { ifIdle: true }` (#1224, additive) stops only when nothing a person would lose runs (the `hostBusy` rule) and no other call is in flight, decided and acted on in one step: from its `{ ok: true }` on the host takes no new call (the drain), so a turn cannot start between the check and the stop; otherwise `{ ok: false, busy, calls }` and nothing changes. A host older than `ifIdle` ignores it and stops, so the hand-over sends it only to a host that says its logon. `host.stop { forUpdate: true }` (#1618, additive): a linked hub's update, rollback or put-back stops the host and starts one again in that folder; as it lets its sessions go the host writes those in a turn, each with the last row of its conversation, to a list of its own, `<data>/update-resume.<uuid>.json`, which the next host continues once each while that conversation still ends there ([agent-host/remote/hub-links.md](agent-host/remote/hub-links.md)). `centralu serve --stop` sends it under `CENTRALU_STOP_FOR=update`; a host older than it ignores it and stops. `host.handover { handover }` (#1224, additive; everyday rights since #1711, so the launcher says it with the limited credential): a sign-in's `serve` says it waits to take over from this host, or gave up (`HostHandover`, `null` clears it); the host says it in `hello_ok.handover` and in a `host_handover` event, which a hub keeps on the machine's row (`MachineInfo.handover`) and passes on to no one. `host.activity` counts what stopping this host would end (the `hostBusy` rule), for a hub's `machines.activity`. `host.sessions`, `host.readSession { sessionId, limit?, around?, tools?, offset? }` and `host.recall { query, limit? }` are this host's sessions as a hub's Assistant reads them, made by the Assistant's own code over what a hub shows (no Assistant or coordinator; at most 200 lines, 50 hits), asked of a linked machine by the hub directly ([plans/remote-hub.md](plans/remote-hub.md) §12); `offset` (#1186) reads the one line at `around` from that character on. `host.lastAnswer { sessionId, maxChars?, turn? }` (#1186) is one of them's last response whole, up to 100,000 characters: `{ text, length, seq }`; `turn: true` (#1604, additive; an older machine ignores it) is the answer of the last turn that ended, read from where the host saw that turn begin (a turn that ended with nothing to say answers empty); `since` (#1812, additive) with it is the answer of the turn that began after that row (the `since` a turn's end says in `turn`), up to where the next began (a start the machine no longer keeps reads as without it), and an older machine ignores it and answers for the last turn that ended. `host.send { sessionId, text, from: { name }, ask? }` delivers a hub's Assistant's instruction to one of them (§12.4); `ask: { depth }` (#838) says the text is a task a hub's session gave this machine's project (`sessions start`), worked on at that agent depth until the turn that consumes it is recorded. `host.hubAuto` (#1273) answers `{ allowed }`: whether this host's "Allow auto from a linked computer" switch (`UiPreferences.hubAuto`, on by default) lets an `auto` session of a hub start a session here under `auto` (`agents.createSession`'s `fromHub: { callerPreset }`, which reads the switch again and marks the session `startedFromHub`); a hub reads it before deciding on its `sessions start` card, and a host without it answers "Unknown method", so the hub keeps `normal`. A record that cannot be read, or a value that is not true or false, reads as off. `host.setHubAuto { allowed }` (#1273 review) sets the switch from the hub's Settings → Machines, for a machine with no window of its own, and answers it as it now reads. `host.credentials` (#1405) answers `{ credentials }`: the full credentials of this host's `centralu serve` folder as `serve --connection` lists them (`{ id, label, created, replaced, gone? }`, never a value; a hub's key entry, #1711, additive, also carries its `publicKey`, which is public), and, as `gone`, those a socket said hello with on this host (since it started, and, since #1712, in the file its predecessors kept) that are no longer listed and were not followed by a same-way pairing of their label, used there or named by the file now; null on a host serve did not start, or while the file cannot be read, when `unreadable` (#1405 review, additive) is the error's code; and `usedUnderHubLabels` (additive): every credential used on this host under a `hub:` label, `{ id, label, created }` by first use (`publicKey` too for a key entry, #1711), which the hub of that label compares with the ids it paired itself; a hub reads it at each connect and every 30 seconds for the machine row, and an older host answers "Unknown method". A `centralu serve` host also tells the hubs linked to it (the sockets in with a `hub:`-labelled credential, and no other) of each first full hello as it lets it in, with a `host_credential_used { credential: { id, label, created, replaced, nonce, check } }` event (#1712, additive; `check` is `credentialCheck(verifier, nonce)` for the hub to know its own, never the verifier. A hub's key entry, #1711, has no secret to check: its event carries `publicKey` instead of `nonce` and `check`, which a hub compares with its own key (slice 4); a hub from before key pairing finds no `check`, drops the event and lists the use at its next `host.credentials` read, and a record of a key entry in `serve-used.jsonl` has `publicKey` where a verifier's has `verifier`, a line an older host skips): it first appends the record to `serve-used.jsonl` beside `serve.json`, which a restarted host reads back, and does not wait for the hub; a hub keeps it on the machine's row, as held until a `host.credentials` read has answered and does not list it and then as used and gone, until a read answers for it with the host's own record, passes it on to no one, and a hub from before it drops it. A host drops its record of a credential `serve.json` no longer names 7 days after it found it withdrawn. `host.credentials` also answers `usedIds` (additive): the id of every credential in the host's record, listed or not, so a hub clears what it was told only once the host it reads has it in its record. `host.credentials { nonce? }` (#1405 review, additive): with a nonce the hub chose for that read, each entry also carries `check`, an HMAC of it under the entry's verifier (`credentialCheck`, never the verifier), so the hub tells the credential it paired from one that only reuses its id with another secret (an entry written into `serve.json` by hand); without one, no `check`. `host.hubOffer { hub: { id, name }, on }` (#550): a hub says who it is and whether this host's sessions may ask its projects; this host calls it back on that connection only (`hub.projects`, `hub.askProject`, the reverse direction of §1), which are not RPC methods. Additive. `mail: true` (#2067, additive): the hub takes mail from this host's sessions, whatever `on` says (`hub.mail { sessionId, text, needsReply?, urgent?, to?, replyTo?, name?, notice?, subject?, choices? }`, answered `{ ok: true, messageId, to, address? }` or `{ ok: false, why, text }`; without `to` it is for the session there that started `sessionId`, and `why: 'not_yours'` comes from a hub that did not start it); a host from before it drops the field, and a hub from before it answers `hub.mail` "Unknown method". `you` (#2067 item 2, additive): this host's machine id at that hub, so it reads `session:<hub id>/<you>.<id>` as its own session; a hub that sends it routes mail to any session it reaches, answers `hub.mailRows { rows }` (the state of rows of mail that crossed) and `hub.find { query, limit, exact? }` (its directory of sessions, the asking machine's own left out), and its offer is answered `{ ok: true, mail: true }` by a host that takes mail back, with `host` (#2268, additive): its own id in mail addresses, by which the hub reads its Tasks in the hub's terms. `host.mail { from, name?, to, text, needsReply?, urgent?, replyTo?, notice? }` and `host.mailRows { rows }` (#2067 item 2, additive): mail from the hub's side to a session here, answered as `hub.mail` is, and the state of rows of mail that crossed; either answer says `quiet: true` (#2520, additive) when the receiver took the message in as a quiet answer, which wakes no one there, and the sender's tool says so; taken only on a connection a hub offered on, from that hub's addresses, and never forwarded ([plans/linked-mail.md](plans/linked-mail.md) §6). Tasks across (#1948 step 6, additive; [plans/linked-mail.md](plans/linked-mail.md) §10): a machine that takes them answers the offer `tasks: true`, and a hub refuses work for one that does not ("update Centralu"). `host.mail { task: { origin, note?, forPerson?, depth? } }` is work a hub's session gives a session here, held by this host's delivery while it is busy; `forPerson` is the hub's word that its own Assistant's `mail send` gave it, and `depth` the agent depth the session works at on it. Centralu's report on such a task goes back as `hub.mail { sessionId: 'centralu', replyTo, report }` (`TaskReport`; `covers` (#2348, additive): the same giver's other tasks to that session the report answers too, which the receiver settles with it, and which a receiver from before it drops, leaving its copies of them open), and a task a machine's session gave a hub's project (`sessions start`, through `hub.askProject`) comes back as `host.mail { from: 'centralu', replyTo, report }`; each side takes a report only from the side its task went to. `hub.askProject` answers `taskId` (additive) with `working`, which the machine keeps a copy under. `host.mailMove { from, to, ids }`: a hub's handoff moved the tasks its session `from` gave here to its session `to`; only that hub's own sessions, and only tasks they sent: the open ones, and the start task of a child that moved, settled or not, which names that child's parent here (#2520, additive: a host from before it leaves a settled one). `ids` also names the messages this machine's sessions sent `from` that the hub moved to `to` (#2530): their rows here become `to`'s, so the heir's reply answers one it may read. No new field: `ids` takes at least one id, and a handoff may move only such messages. A machine from before it skips them, as any id that is not a task `from` sent, and refuses that reply `unknown_message` as before. `host.hubOffer { open }` (#2289, additive): the hub's open tasks given here, by id, oldest first, at most 500; this host answers `lacks`, those of that hub's own ids it never received, which the hub deletes as tasks that never arrived (telling each sender once), and this host refuses one of them that comes later from that hub. A host from before it drops `open` and answers no `lacks`, and the hub keeps every copy. `host.cards { sessionId, caller }` answers `{ cards: [{ card, requestId, kind, answerable }] }`, the cards a session here shows the hub's session `caller` as a giver of work it gave here, and `host.answerCard { sessionId, caller, card, text }` answers one by its handle: this host alone judges, by its own rule for its own givers ([plans/mailbox.md](plans/mailbox.md) §10.6.4), the giver read as that hub's session; a refusal is an error in its words. The hub reads what each card asks off the session's row, and a machine from before them answers "Unknown method", which the hub says as an update. `host.stopTask { sessionId, caller, task }` (#2485, additive) answers `{ stopped }`: the call of the hub's session `caller` that gave task `task` was cancelled, and this host withdraws that task, so the stop tells the giver nothing more, and stops the session's turn only while it runs or waits to be continued and only when that task alone started it (`StopNotices.alone`), never a turn of the person's or one the task joined; the hub withdraws its own row once answered. Taken only on a connection a hub offered on, and never forwarded; a machine from before it answers "Unknown method", which the hub says as an update, the turn left running. The person (#1987, additive): `hub.mail { to: "person", subject?, choices? }` is a machine's session writing to the hub's person, and `host.mail { from: "person" }` the person's answer from the hub's Inbox; a hub from before it answers `bad_address` and a machine from before it `not_allowed`, which the other side reads as an older release ([plans/linked-mail.md](plans/linked-mail.md) §7a). `apps: true` on `host.hubOffer` (#1938, additive): the hub calls this host's apps for its sessions and answers `hub.apps`, `hub.appCall`, `hub.appCancel` and `hub.appNotice` for the sessions it started here; a host that answers them back says `apps: true` in its answer, and a hub from before it drops the field, so neither side calls the other's apps. `host.apps { session, start? }` answers `{ apps }` (`LinkedApp`: the project's id and name here, the app's id, name, description, `root?`, and its model tools with their annotations, or null when it never listed them; `start` starts that app first to list them), the apps this host lets that hub session reach: a shared app or a trusted project's root app. `host.appCall { call, session, projectId, appId, tool, args, waitMs, notListed? }` runs it through `ExternalApps.call` as the session `<hub>.<session>` and answers `LinkedAppCallResult` (`status`, `runId`, `result`, `error`, `durationMs`) by `waitMs`, or `running` with the run id; the same `call` asked again joins the same run, and `tool: 'run_status'` reads a run of that session. `host.appCancel { call }` withdraws it; a dropped link never does. `host.appNotice { session, projectId, appId, name, text }` is that hub's app's notice to a session here that has the app. All four are taken only on a connection whose hub offered apps, and never forwarded ([plans/remote-hub.md](plans/remote-hub.md) §13) `host.devTabCode`, `host.trustDevTab`, `host.devTabs` and `host.revokeDevTab`: §1 "A dev browser tab the person trusted"; never forwarded. |
| requests | `requests.list`, `requests.answer` | #1405: the limited credential's calls waiting for the person (`HostRequest`, events `host_request` and `host_request_resolved`). `answer { requestId, decision: 'allow' | 'deny' }` only from a window holding the token; `{ ok: false }` when the request no longer waits. This host's own, never forwarded: a linked machine's limited callers are refused there, since no window there shows its cards. Additive |
| git | `git.status, git.diff, git.log, git.commitDetail, git.branches, git.ignoredEntries, git.checkout, git.stage, git.commit, git.push` | served by the host's `dev-services` in dev and prod alike: despite the name it is the prod path ([agent-host/store-migrations.md](agent-host/store-migrations.md)) |
| fs | `fs.listDir, fs.watch, fs.readFile, fs.move, fs.importFile, fs.resolve`, `files.search` | 〃. `fs.readFile` and `fs.resolve` take an optional `sessionId` (#1209): the path is then that session's, read from its worktree when it has one and refused outside it ([security-boundaries/desktop.md](security-boundaries/desktop.md#project-files-and-native-handoff)). Additive: an older host drops the field and reads the project's |
| workspace | `workspace.load, workspace.save` | the window's snapshot of where things are. Conversations are read through `messages.*` above; the host writes them itself |
| usage | `agents.usage`, `agents.account`, `usage.history` | the account's limit windows, asked of the tool itself, and the prompt cache over the last hours as the host counted it (`cache`, [agent-host/usage.md](agent-host/usage.md) and [agent-host/prompt-cache.md](agent-host/prompt-cache.md)). `agents.usage { limits: false }` answers the cache alone; a hub's answer for a linked machine carries `sameAccountAsHub: true` when the limits are its own. `agents.account { tool }` is an opaque fingerprint of the login (`{ loggedIn, fingerprint }`) the hub compares with a machine's, never the email (#726). `usage.history { from, to, groupBy, by, tool?, machine? }` answers what the host stored over time: the limit windows' readings and the tokens per hour summed by day or hour and by session, project, model or tool ([agent-host/usage.md](agent-host/usage.md#usage-over-time-1452)); read-only, local to the host that answers. `RequestInput.outputTokens` is new. `agents.usage` also carries `notReported` (#1616): with `supported: false` it says the tool has no way to report limits, so the window draws the dimmed donut; a read that failed is `supported: false` without it and stays unknown for now. A host that predates the field sends none (its answer is read as unknown), and one hop through an older hub drops it, so a new remote behind an old hub shows the dashed ring. `UsageSnapshot` also carries the optional `totals { scope, asOf?, rows }` (`asOf` is when the host read them, ms; absent from a host that predates it, which the screen then shows without the time; a row's `value` is null when the tool printed it in a form the host could not read), `agents.usage` the optional `provisional` on an answer that stands in for a command still being read and the param `settle` (wait for it), all of #1623. `UsageSnapshot.providers?` (#2462) lists the providers a tool reaches with a sign-in of its own (`UsageProvider { id, label, plan, windows, reason? }`; `plan` and `windows` default to none), each with its limited windows (a bucket with no limit is left out) or why they could not be read. It rides on the answer of a tool with no limits of its own (`supported: false, notReported: true`, its plan and totals), so the meaning of that answer is unchanged: an older window or hub drops the field and shows the tool with no limits, and an older host sends none. Additive |

The request and response types of the git, fs and workspace RPCs are **1:1 with the port interfaces**. Deliberate duplication — the port is the original contract, and the RPC carries it (a Tauri invoke would be a second carrier, if git or fs ever moved to Rust).

## 3.1 How a path is spelled ([#47](https://github.com/ijun17/centralu/issues/47))

Two kinds of path cross this boundary, and they are not the same kind of thing.

| Kind | Examples | Encoding |
|---|---|---|
| **Project-relative** | the `rel` of every `fs` RPC, `FsEntry.path`, git's file paths, the path a message links to | **POSIX (`/`), always**, on every host and every platform |
| **Native** | `ProjectInfo.path` — a project's directory | the OS's own spelling, **never taken apart, never normalised** |

**Why relative paths are normalised.** `packages/ui` is not allowed to know which OS it is on
(see [platform-abstraction.md](platform-abstraction.md); it is enforced by the lint rule `guard/ui-no-os`, `tooling/eslint-guards.js`).
A relative path carrying a native separator would have to be read one way on Windows and another
way everywhere else — in the UI — which is exactly the branch that rule forbids. Git settles it
from the other side too: its own path format is POSIX on every platform and its output reaches the
screen unchanged, so any other choice would mean converting git's answers for nothing.

**Why absolute paths are not.** A project's directory is chosen by the OS folder picker and handed
straight back to the OS — a terminal's cwd, a process's cwd, the file manager. Nothing manipulates
it. Normalising it would be lossy for no gain: `C:\Users\me` has no POSIX spelling that Windows
will accept back.

**Where the conversion happens.** At the host's edge, where a relative path meets a real
filesystem, and nowhere else. `@cc/protocol`'s `wireSegments` · `wireBaseName` · `wireJoin` are the
only place the separator is written down; `osPathBaseName` is for the other kind. On macOS and
Linux the conversion is the identity, which is why getting it wrong cost nothing until it was
written down.

This does **not** make the app run on Windows ([#14](https://github.com/ijun17/centralu/issues/14)).
It is the prerequisite: one named assumption instead of twenty-one anonymous ones, so a Windows
build fails for reasons that are about Windows. the lint rule `guard/no-hand-split` (`tooling/eslint-guards.js`) fails the build on a
twenty-second.

## 3.2 Retired methods and events ([#97](https://github.com/ijun17/centralu/issues/97), [#372](https://github.com/ijun17/centralu/pull/372))

Apps compiled into Centralu kept one JSON document and an on/off flag each, carried as `unknown` by `apps.state`,
`apps.setState`, `apps.setEnabled` and the `app_state_changed` event. The only such app, the control rail, was removed
in #372 (decided in #97). Those four left the protocol after it, together with `agents.createCoordinator`, which only
the control app's tasks called, from inside the host. Removing them changes no version (§4): each side already
survives the other not knowing a name.

| Retired | What an older peer sees |
|---|---|
| `apps.state`, `apps.setState`, `apps.setEnabled` | A window of v0.1.0-beta.10 or before attached to a newer host gets the host's unknown-method error (`internal`, not retryable: "Unknown method: apps.state. This Centralu host does not have it; the window may be from another build."). Its rail catches a failed read without a word and stands empty, turned on even where it had been turned off (it can no longer read that); its Settings toggle for the rail shows the message. Its rail tools already failed against a host of #372 (`apps.invoke` lost the control app there). Nothing else in that window calls them |
| `agents.createCoordinator` | No released window ever called it. A caller would get the same error |
| `app_state_changed` | A host of v0.1.0-beta.10 or before still sends it when its control app changes its document. A newer window drops it as an event type it does not know (§4) |
| `machines.setConnect`, `machines.need` (#1143) | Only a window from before #1341 called them, which is older than `MIN_SUPPORTED_VERSION` (§4). Such a window gets the unknown-method error; `MachineInfo.connect` went with them, and a window up to 0.1.0-beta.45 reads it as its default |
| `worktrees.createManager` (#1143) | Only a window from before #561 called it. It was already refused with a reason; such a window now gets the unknown-method error |
| `agents.reportOwed`, with `agents.send`'s `intent`, `user_message`'s `intent` and `TurnWho.added` (#1948) | The composer's "Working for <caller>" choice (Just asking / Add to the task / Take it over, #1377) went: a turn belongs to no one (the owner's decision on #1948), and the person's message behaves as "Just asking" did. A window from #1377 to the last release before #1948 asks `agents.reportOwed` once the person types; it gets the unknown-method error, which every such release (checked with `git grep reportOwed` at v0.1.0-beta.45, `MIN_SUPPORTED_VERSION`, through beta.57) catches in `useReportOwed` as "owed nothing", so it draws no choice and sends no `intent`. An `intent` an older peer still sends on `agents.send` or relays on `user_message`, and an `added` on a turn's end, is dropped as an unknown key (§4): a "Take it over" or "Add to the task" from an older machine's own window is a plain message to a newer hub. An older hub reading a newer machine sees no `intent` and no `added`, which it already read as "Just asking" |
| `apps.sessionTools`, `apps.sessionCall` (#2231) | Only a Codex thread's app bridge called them (one stdio bridge per app, `CC_APP_SERVER`); a session reaches its apps through Centralu's `app` tool now, over `assistant.tool`. A bridge an older host started, still running against a newer host (a Codex process kept across a host refresh), gets the unknown-method error, which it hands the model as a failed tool call; the thread's next start has the `app` tool. No window called them. `assistant.tool`'s result gained optional `content` and `structuredContent` (the app's own result, passed through) in the same change: an older bridge reads `text` and `isError` only |
| `watches_changed`; `watches.list`, `watches.cancel` (#2633) | Sessions keep no watches ([agent-host/tool-profiles.md](agent-host/tool-profiles.md) "What was removed"), so no host sends `watches_changed`, and a window that still asks is answered as for a session with none: `watches.list` with no watches, `watches.cancel` with `cancelled: false`. Both methods stay answered, and `WatchView` stays in their result, for windows of older builds. The `mail_watches` table stays in the store until a later contract step (#2656, [agent-host/store-migrations.md](agent-host/store-migrations.md#migration-steps-expand-then-contract-292)) |
| `mail.reassign`, `mail.unblock` (#1914) | Giving a thread's work to another session and a thread's blockers went with threads (the owner's decision on #1914). A window from before #1914 still draws "Give to another session…" and Unblock; pressed, they get the unknown-method error in a toast. `MailThreadView.blockers` and `MailThreadRow.blocked` stay, always empty and 0, since such a window requires them |
| `orchestrator.get`, `.peek`, `.configure`, `.tools`, `.tool`, `agents.orchestratorSkills`, `agents.deleteOrchestratorSkill` (#2532) | The Assistant's methods under its old name ([plans/assistant-rename.md](plans/assistant-rename.md) §3.4). A window called them before beta.81 and the Codex bridge before beta.57. A Codex session started by beta.56 or older keeps its bridge across the swap to this host, so its Centralu tools fail until it restarts. Every caller, whatever its credential, gets "`<old>` is now `<new>`: update Centralu on the computer that sent this" instead of the unknown-method error or "cannot call". A Codex bridge gets "restart the session" instead, since its computer is already updated. Both come from `transport/retired-methods.ts`, checked before the credential's own refusals. A linked machine below beta.57, `MIN_SUPPORTED_VERSION`, is held before it connects (§4). The window on Windows uses no `centralu serve` below it (`minPeerVersion` in `bundle-info.json`). It tells its own host that serve's version (`CC_REFUSED_SERVE`), so if that serve holds the data folder, the host's lock refusal says to update it or stop it |

The stored rows (`app:control:*` in `app_settings`) are left where they are: a release that still has the rail may
open the same store. Coordinator sessions already in a store keep working (listed, read, woken, archived), so
`coordinator` stays a session kind ([domain-model.md](domain-model.md) §1.1); only the way to create one is gone.
`control` stays a reserved app id (`RESERVED_APP_IDS` in `app-id.ts`) so no external app inherits those rows or the
coordinator sessions stamped with it.

External apps keep their state in their own process ([apps/](apps/README.md)).

## 3.3 What a peer of another build loses ([#844](https://github.com/ijun17/centralu/issues/844))

A window and a host one or more builds apart meet often: a window stays attached to an older host until the person
switches (#280), a host swap keeps the previous build serving for a moment, and a hub links machines that run other
releases (#692). The rules in §4 make most additions free. These are the ones that still cost an older peer something,
with the build where each arrived, so a report from a mixed setup can be read against them.

**Approval cards.** An `approval_request` is an event, and an event that does not parse is dropped whole. From #844 on,
a card a window cannot read, of a kind it does not know or a known kind with a word it does not have, reads as an
`other` card instead (`ApprovalDetail`'s fallback, `about: 'unknown_card'`). It says first that it is a fallback and of
which kind (for a known kind, the values that did not read), then the projects, app or machine it names, then its own
text quoted and marked as not checked (often the asking agent's words), and last a line on why. It offers allow and
deny only, since "always" would remember a question the person never read in full; the host that raised it applies the
answer the way its own kind says. A hub refuses "always" for a linked machine's card it read this way (`unreadCard`),
since a window from before #844 on that hub would still offer it. A window from before #844 still drops such a card, and its session waits with no card on screen until a
window of the host's build answers it:

| Card | First build | A window before it |
|---|---|---|
| `project_create` (#515) | beta.16 | drops the card |
| `agent_start` (#561) | beta.17 | drops the card |
| `centralu_update` (#581) | beta.18 | drops the card |
| `project_add` (#1220) | the release after beta.29 | drops the card from before #844; from #844 on, shows the fallback with the question whole (`text`), the path and the machine |
| a remembered `agents` consent (#561), in Settings' list of consents | beta.17 | lists it without saying what it allows |
| the apply card (#665) and the handoff card (#694) | beta.23, beta.25 | reads them, since they ride on `other` |
| the Assistant's machine card (#1219, `about: "machine_change"`) | the release after beta.29 | reads it, since it rides on `other`; offers "always", which the host reads as allow, once |
| the Assistant's settings and archive card (#1219, `about: "orchestrator_change"`) | the release after beta.29 | reads it, since it rides on `other`; offers "always", which the host reads as allow, once |
| the app call card (#2231, `about: "app_call"`) | the release after beta.62 | reads it, since it rides on `other`; offers "always", which the host reads as allow, once. The reverse: a new window on an older host's unmarked card offers "Always", and that host reads it as allow once |

So a new card kind that has to reach released windows rides on `other` with an `about`, the question whole in `raw`,
as the apply and handoff cards do; a kind of its own is for a card a generic one can stand in for.

**Words on events.** An enum carried on an event drops the event when a newer host widens it, unless it has a
fallback. Those with one: a notice's `level` and `audience` (#304, #342), an interruption's `reason` (#698), a
background task's `kind` (#290), the update `phase` (#844, read as `updating`, which shows the host's `error` text).
A window from before beta.18 drops every `update_status` while the host waits for npm (`waiting_for_npm`), and its
update line stays where it was.

**Event types an older window drops** (§4). Nothing breaks; the window misses what the event says until it reads the
same thing another way:

| Event | First build | A window before it |
|---|---|---|
| `projects_changed` | beta.16 | sees a project another window or an agent added or removed after its next reload |
| `session_live` | beta.18 | does not see a session go to sleep or wake (#568); the list says so on its next read |
| `update_apply_request`, `update_apply_go` | beta.23 | never answers an agent's apply card's request (#665): after 5 seconds the agent's call ends with "No Centralu window answered", which tells it to ask the person to click Apply now |
| `host_request`, `host_request_resolved` (#1405) | the release after beta.30 | shows no card; it also says nothing about them in its hello, so a host with only such windows refuses a limited caller's irreversible call at once instead of raising a card nobody sees |
| `prefs_changed` (#1306) | the release after beta.30 | keeps the preferences it loaded until it reloads: a switch or a theme the Assistant changes shows in a window of this build at once, in an older one after a reload |
| `interruption`, `session_owner`, `orchestrator_proposals_changed` | beta.24 | shows no interruption line (#698); until it reads the list again, it keeps a moved child under its old owner and does not refresh the Assistant's proposals |

**A hold an older machine does not take.** `call.hold` (#2271, §1): a linked machine from before it answers the hub
"Unknown method", and its ask of the hub's project runs to its own limit (30 minutes) while the person's turn hides the
card, as before. A hub from before it never holds, with the same result.

**Fields an older host strips.** A field a newer window sends that an older host does not declare is dropped there
(§4). Where it changes what happens:

- `createSession`'s `handoff.removesOriginal` (#738, beta.25). A host before it moves only the predecessor's live
  children to the successor (#693, beta.24; none before that), and does not move the settled ones when the window
  then removes the predecessor: they stay with it in the session archive, and come back with it if it is restored.
- `TaskReport.covers` (#2348). A linked machine reports once per giver at a turn's end, on the newest task, naming that giver's other open
  tasks to the session in `covers`. A hub (or, for a task given to a hub's project, a machine) from before it drops the field, so its copies of the covered
  tasks stay open: a crossed row never settles a copy `reported`. Its session reads them as work still owed, until it withdraws them or the
  child is archived, which tells it the child went before it answered.
- `HubSettingsStamp.via` on `prefs.set` (#2632): the hosts an offer of a hub's agent settings passed through, which a host
  reads to tell its hub's offer from one that came round a loop of links. A host from before it strips the field and keeps
  its own rule (#2621): it takes only a strictly newer stamp, so a replaced hub's unchanged settings stop there, and what it
  hands on carries no path, which a newer host takes as its hub's. A path of more than `HUB_PATH_MAX` (16) hosts does not parse
  ([start-agent-linked-machine.md](agent-host/delegation/start-agent-linked-machine.md)).

**Fields whose meaning moved.** `SessionInfo.askedBy` named the session of another project that asked for this one
(ask_project, #371); since #561 part 3 and #614 it names only the session that started this one in its own project
(`sessions start`), and store step v48 copied `parent_session_id` into it for former worktree managers' sessions. A window
of beta.20 or before shows such a child as "asked by" its parent, which is now what it means. A host of beta.20
or before still writes the cross-project meaning; a newer host clears those rows once (store step v55,
[agent-host/store-migrations.md](agent-host/store-migrations.md#migration-steps-expand-then-contract-292)), and a row such a host writes after that keeps its mark, as that host showed it.

## 4. Schema and version rules (the C6 defence)

- Every message is defined by a zod schema and validated **only at the boundary** (once, on receipt. Re-validating internally is forbidden — performance).
- **A shape on the wire is declared once, here.** The host and the platform `import type` it (re-exporting it under an old local name where callers use one) instead of writing it out again: copies drifted (#428), a host `GitCommit` without `sessionName` and an error bundle without `sentAt`. A result shape is named (`FsEntry`, `FsFile`) rather than written inline in its method, so both sides can name it. A host type that only looks alike gets a name of its own (`ConsentRow` beside `ProjectConsent`, `IdleActivity` beside `SessionActivity`, the shell's `ShellHostBuild` beside `HostBuild`).
- `protocolVersion` is a single integer. Compatibility rules:
  - **Additions are free** (a new event type, a new optional field) — the version does not change.
  - The receiver **must ignore event types and fields it does not know** (a plain zod object drops a field it does not declare; an event of an unknown type is dropped whole).
  - **A word or a shape carried on an event has a fallback before anyone widens it** (#844). An event is parsed whole, so a value this build cannot read inside it (an enum's new word, an approval card's new kind) drops the whole event, not just the value. An enum on an event therefore carries a `.catch()` to the nearest honest word (`level` to `info`, an update `phase` to `updating`), and an approval card this build cannot read becomes an `other` card that says so (§3.3). A window released before a fallback existed still drops the event, so §3.3 lists what each such change costs it.
  - **A field added to a host payload must have a default, and the client applies it** (#280, #337). The two halves are one rule. Under the keeper a window can stay attached to a host of an older build until the person switches, so every field added after the first release may be missing from what the host sends. A `.default()` alone does not help: the window's types are the parser's output, so the code reads the field as always there, and that is true only if the payload went through the schema. Events always did (`parseServerFrame`); RPC results were `unknown` in the envelope and reached the screen as sent, and a beta.9 window on a beta.7 host crashed on a session list without `backgroundTasks` (#305). A new field is therefore either optional (and every reader handles its absence) or carries a default; a required field with no default can only arrive with a version increment.
  - **The client reads every RPC result through its method's result schema, once, where it arrives** (`RpcClient`, `parseRpcResult`), the way the host reads every RPC's params. The read is tolerant (`parseTolerant`): when the whole parse fails, the result is read again field by field and element by element, and a value that still fails on its own is kept as it came — so a word a newer host's enum has and this build's does not costs that one value, not the whole list. Measured on Node: a 200-session list takes 0.33 ms, a 200-row history page 0.03 ms. The test that guards the rule (`e2e/older-host.spec.ts`) runs the real UI against a real host with every defaulted field taken out of every result, event and handshake (`withoutDefaultedFields`).
  - Removing a field or changing its meaning = version increment = rejected at the handshake. **Avoid this wherever possible** — adding a new field and keeping the old one for one milestone is always cheaper.
  - **The oldest peer this build works with is `MIN_SUPPORTED_VERSION`** (`packages/protocol/src/semver.ts`, #1143). Code that only served a window, host, launcher or linked machine older than it is removed, and a change keeps working with that release itself (a swap or a rollback can put it on either side). A linked machine below it does not connect where the hub can name the update: the hub holds the link at `versions_differ` and offers the update there, or makes it by itself when linked machines follow the hub (`compareVersions`, `heldOnMinimum`). A dev hub, or a hub on another channel, names none and connects as before. What the update from below the minimum needs is kept (the launcher reading an older `serve.json`, the hub pairing with a launcher without `--pair`). A window and a host of two builds meet the "another build" bar, and the launcher ships with its host. The constant moves up when the compatibility code for a release is removed.
  - **A whole method or event type can be removed without a version increment**, because the rules above already make its absence survivable: a client calling a method the host does not have gets the unknown-method error (`internal`, not retryable), which every caller has to handle anyway for a method added after its host (`agents.versions` on an older host, §3); a receiver drops an event type it does not know. Before removing one, read its callers in every release tag (`git grep <name> <tag>`) and check that each handles the failure, then list it in §3.2 with what an older peer sees. A removed name is never reused for something else.
- Golden tests: freeze sample message JSON per version as fixtures, and when the schema changes, CI verifies that the past fixtures still parse. A retired event type moves from the fixtures to the retired list next to them, which checks that it is dropped (§3.2).

## 5. Error model

```ts
type ProtocolError = {
  code: 'adapter_crashed' | 'conversation_locked' | 'tool_not_installed' | 'not_logged_in'
      | 'session_not_found' | 'rate_limited' | 'version_mismatch' | 'refused' | 'internal'
  message: string          // a human-readable explanation (must be displayable in the UI as is)
  retryable: boolean
  data?: unknown           // extra information per code (rate_limited → resumeAt, refused → reason etc.). The mailbox's own limits (30 posts a minute) are `refused` with reason `rate_limited`
}
```

- code is a closed set. The UI branches on code and only displays message. Branching on string matching is forbidden.
- A call the hub could not pass to a linked machine because its link is down (§6) is `internal`, `retryable: true`, with `data: { machine, reason: 'unreachable' }`. A failure the remote host answered keeps its own code, `retryable` and `data`.
- **`refused`** (#1347): the host understood a call and said no for a reason it can name, as the mailbox does when a thread is done, a sender is not in it, or the policy does not let it write. Never `retryable`; `data.reason` is a short word (`thread_done`, `not_participant`, `not_allowed`, `field_not_allowed`, `policy`, ...) and `message` is the sentence. It is not a fault, so a screen shows it as a refusal and not as an error to report. An older window, which does not have the word in its closed set, cannot validate the frame and ends the call as `internal` with the same message (the net in `rpc-client.ts`), so the sentence still reaches the person; it loses `data`.
- An adapter's raw errors (SDK exceptions, process exit codes) are converted into this shape inside the host.

## 6. Linked machines ([#82](https://github.com/ijun17/centralu/issues/82), [plans/remote-hub.md](plans/remote-hub.md))

Every machine runs one host. The host a UI is attached to is that UI's **hub**: it links to the
hosts of other machines the person added (`machines.add`), each over the person's own `ssh`
([agent-host/remote/hub-links.md](agent-host/remote/hub-links.md)), and shows their sessions and projects as if they were its
own. The UI still talks to one host; everything here is additive, and `PROTOCOL_VERSION` stays 1.

- **Qualified ids.** An id another machine handed over reads `<machine>.<id>`: sessions, projects,
  terminals (`<machine>.term-3`), command runs, and ids inside results and events
  (`parentSessionId`, `worktreeManager.sessionId`, a message's `from.sessionId`). A machine id is
  lowercase letters, digits and hyphens, starting with a letter (`MachineId`), so the first dot
  ends it, and a qualified id still matches the session and project id pattern. **The UI never
  parses an id**: rows carry an explicit `machine` field (`SessionInfo`, `ProjectInfo`,
  `TrashedSession`, `ExternalAppInfo`, `ProjectConsent`, approval rules), absent or null for the
  hub's own.
- **Routing.** The hub sends a call to the machine its `sessionId`, `projectId` or `terminalId`
  names, and answers the rest itself. A per-machine question takes an optional `machine`
  parameter, absent meaning the hub: `agents.detect`, `agents.capabilities`, `agents.models`,
  `agents.usage`, `usage.history`, `agents.versions`, `agents.setAutoApplyVersions`, `agents.applyVersions`,
  `agents.sleepPolicy`, `agents.setSleepPolicy` (#568),
  `projects.add`, `projects.create`, `projects.createPreview` (#515), `projects.inspect` (#1220), `processes.strays`, `processes.stop`. Lists the UI rebuilds from
  (`sessions.list`, `projects.list`, `trash.list`, `subagents.usage`, `messages.search`, `apps.list`,
  `approvals.rules`, `projectConsents.list`) are merged across machines. A machine that cannot be
  reached is left out of the merge; `trash.list` and `subagents.usage` name those (`unreached`, #841) and `trash.empty`
  lists each as failed, so neither reads as the whole archive. The table, one entry per
  method, is `packages/agent-host/src/links/routes.ts`; a method added to the protocol does not
  compile until it is classified there.
- **Numbers.** An approval rule id from another machine is folded into a negative number (one
  range per machine), and `approvals.deleteRule` with it reaches that machine; no local rule id is
  negative, so a UI that does not know about machines can never delete a local rule with it.
  Process ids do not travel: `processes.strays` and `processes.stop` take the same `machine`.
- **What stays on the hub in phase 1.** The Assistant and its tools, the coordinators
  already in its store, layout, grid, preferences, themes, updates, app imports and screen
  questions. A remote machine's own assistant and coordinators are not
  listed, and their events are not passed on. `fs.resolve` (a path for this computer's OS) is
  refused for another machine's project.
- **App views of another machine** ([plans/remote-hub.md](plans/remote-hub.md) §11). The instance
  is opened on the machine and reaches the UI qualified (`<machine>.<id>`: the `apps.openView` and
  `apps.inlineReopen` answers, `apps.inlineViews` rows, `app_view` events, an
  `external_app_state_changed` cause). `apps.viewFrame` stays on the hub, which serves every view
  from its own door, asking the machine `apps.viewDocument { instanceId }` (additive; answers
  `{ appId, projectId, uri, origin, resource }`, the app's `resources/read` answer as is).
  `apps.invoke`, `apps.readResource`, `apps.viewMessage` and `apps.closeView` go to the machine
  their instance, project or conversation names; one naming two machines, or a machine and the
  hub, is refused. A user-folder app has no project to name its machine, so `apps.openView` takes
  the optional `machine` (additive), and so do the calls of its panels and Restart: `apps.runs`,
  `apps.permissions`, `apps.forgetPermission`, `apps.usage`, `apps.setSecret`, `apps.versions`,
  `apps.restoreVersion`, `apps.builder`, `apps.createBuilder`, `apps.askBuilder`, `apps.errors`,
  `apps.sendError`, `apps.restart` (additive; [plans/remote-hub.md](plans/remote-hub.md) §11.9), and `apps.remove`,
  which then removes that machine's app and never this host's of the same id (§11.10).
  `apps.runs` rows come back with their session ids qualified.
  `messages.image` is read on the session's own machine, and the hub drops `file` from its answer: that path is on the
  other machine, so the window offers no reveal for it.
- **When a machine is away.** `sessions.list` and `projects.list` answer for it from the hub's
  headers mirror, each row marked `unreachable: true`, with `live` as last heard. The UI keeps
  those rows and does not wake them. Calls to it fail at once (§5). The same answer is given when the link is up but the
  hub's call for that list failed. The mark describes that answer only, not the machine: whether a row is away is the
  machine's `MachineInfo.status` alone (`machine_status`), and a window never dims a row of a `connected` machine
  for the mark (#1611). The next read without the failure carries no mark (`unreachable` is absent, not `false`).
- **Events.** A linked machine's session events reach the UI under the hub's own `seq`, with ids
  qualified; one about the remote host itself (`update_status`, `themes_changed`, `prefs_changed`,
  `app_state_changed`, `agent_versions`, `external_app_questions_changed`,
  `orchestrator_proposals_changed`, an `error` with no
  session) is dropped. Terminal frames arrive with the qualified terminal id. `machine_status`
  carries a link's whole `MachineInfo` whenever its state changes. `machine_resync` says that what
  the UI holds about one machine has to be read again: it comes on every (re)connect of that link
  and when the machine is removed. The UI re-reads `sessions.list` and `projects.list` and runs its
  reconnect recovery for that machine's sessions alone: one it held as live that the fresh list
  says is not (the remote host restarted without a keeper) is woken.
- **`MachineInfo`.** `{ id, name, sshTarget, shell, wslDistro, command, status, error, versions,
  lastConnectedAt, localPort, sameLocalPort, hostStarted }`. `shell` is `posix`, `powershell` or
  `wsl`. `status` is `connecting`, `connected`, `unreachable`, `away` (#1398, additive; an older window reads it as
  `unreachable`: the machine does not answer at all, asleep, off or off the network; `error` keeps ssh's line, `lastConnectedAt` is when it was
  up, `nextAttemptAt` (additive, null otherwise) when the hub tries again), `not_running` (Centralu answers
  there, no `centralu serve` runs, and the hub could not start one: `error` says why), `starting`
  (the hub is starting one, [plans/remote-hub.md](plans/remote-hub.md) §10.9 decision 7; additive,
  an older window reads it as `unreachable`), `versions_differ`, `refused`, `disconnected` or `stopped` (#1143:
  Centralu was stopped there by the person, or the hosts the hub started kept stopping, and the hub starts none until
  `machines.reconnect`; additive, an older window reads it as `unreachable`). `hostStarted` is
  null, or `{ how, at, note }` when the hub started that host: `detached` outlives the link,
  `link_bound` runs in the link's own ssh session because the machine blocks starting a process
  through WMI, and `note` says so. Additive. `elevated` (#702, additive) is what the machine's host said in its last
  hello (`hello_ok.elevated`): true when its agents run with administrator rights, null when it has not said.
  `logon` (#1224, additive) is the same hello's `logon`, null when it has not said.
  `install` is `{ managed, current, previous }`, each version `{ version, node, source? }`; `source` (#1036, additive)
  is `{ kind: 'dev', commit, dirty }` for a dev build made there from a commit (`pnpm remote-dev`), absent for a release.
  `autoReconnect` (#1341, additive; absent from an older hub, which reads as true) is the person's switch for the machine, on by
  default. On, the hub connects when it starts and again after every drop, on the backoff. Off, it tries once when it
  starts, and after a drop or a failed attempt tries no more until the person's `machines.reconnect`; an agent's call that
  needs the machine is answered at once as not connected. `connect` (#1134) is the same switch in the older words, kept for one
  release: `at_start` when `autoReconnect` is true, `when_needed` when it is false. `status` `disconnected` (#1134, additive;
  an older window reads it as `unreachable`) is a link closed on purpose and not tried: by `machines.disconnect`.
  `machines.reconnect` connects such a machine. `versions` is
  `{ hub, remote, older, compatible, sameChannel, accepted }`, each side
  `{ version, protocolVersion, dev }`: the link does not connect while the two run different
  versions, until they are aligned or the person declines (`machines.acceptVersions`, refused
  when the protocols differ). The prompt names `older`; a dev build has no older and connects on
  one protocol.
- **The reverse direction is off by default, per machine** ([plans/remote-hub.md](plans/remote-hub.md) §3.2, §12.7). The person on the hub
  turns it on for a machine in Settings → Machines; until then the hub refuses a call from that machine's host, and once on it answers only
  what its link's handler allows, as §1 "The reverse direction" says.

