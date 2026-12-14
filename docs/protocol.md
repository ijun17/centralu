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
- **The reverse direction** (#550, [plans/remote-hub.md](plans/remote-hub.md) §12.7). A host may call a hub linked to it over the socket the hub opened: an `rpc` frame sent by the host, answered by the hub with `{ kind: 'res', id, ok, result?, error? }` under the same id. The host sends one only on a socket whose hub said it answers them (`host.hubOffer`), and reads an answer only for a call it sent on that socket; a call is withdrawn with a reverse call of `call.cancel { id }`, and fails when its socket goes. The hub answers only through the handler its link was given (an allowlist), at most 16 at once, and drops the call otherwise, as every build before it does; a host from before it answers a client's `res` with "Unknown frame". A window never receives one.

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
- **The client hands events on once per frame, never after anything the host sent later** (#2792). Received events wait for the next animation frame, or 100 ms where none comes, and go out together, in order. A hidden window hands each on at once, and one turning hidden hands on what waits: it draws no frames to save, and its timers run up to a second late, which an approval's notification would wait for. Each socket message is a task of its own, and the window draws once per task: with 9 sessions streaming at a model's pace, one open, the main thread did 36% less work this way (`e2e/perf-socket.spec.ts`: 1.75 s against 1.13 s over 6 s). Any other frame (an answer, `hello_ok`), a lost socket, a new endpoint and `close()` hand on what waits first, so an answer is never read before events the host sent ahead of it: a history page read first would get those deltas appended again. On a lost socket or a new endpoint they go once the old socket is out of service, so a call made on hearing them waits for the next connection rather than failing as one that may have reached the host. Terminal output has its own readers and passes at once.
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
      mail?: { messageId }[], undelivered?: string[] }  // #304: text the tool wants read, one line; #342: made readable; #2333: a mail line's messages; #2696: a Stop's dropped words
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
  | { type: 'settings_changed'; sessionId, model, effort, verbosity, serviceTier?, permissionPreset?, by?, person?, bySession? }  // #30: a non-human hand changed settings; by 'tool': the agent tool switched by itself (#304); person: a client called agents.updateSettings (#659); bySession: the session above it that changed it (#2749)
  | { type: 'files_touched';    sessionId, paths: string[] }    // FR-2 conflict detection, FR-5 highlighting; once the change went through (#843)
  | { type: 'goal';             sessionId, goal: SessionGoal|null }  // the badge; codex announces it, claude's is read from the CLI's /goal replies and Stop hook feedback
  | { type: 'background_tasks'; sessionId, live: BackgroundTask[], ended?: BackgroundTask[], clearEnded? }  // #290: the live set (REPLACE) and what just ended
  | { type: 'agent_version';    sessionId, version }            // #297: the CLI version this process runs, once per process; kept as SessionInfo.agentVersion
  | { type: 'session_live';     sessionId, live, reason? }      // #568: the process ended because the session went to sleep (reason 'asleep'), or a resume brought it back
  | { type: 'interruption';     sessionId, interruption: Interruption|null }  // #698: why the last turn did not finish (network, limit, quit, shutdown, interrupted, reconnecting); kept as SessionInfo.interruption; `autoContinue` is the wait Centralu continues it after (#1415); `gaveUpAfter` (additive, #2360) the continues it made before leaving the stop to the person, absent from an older host, which writes a conversation line instead
  | { type: 'history_synced';   sessionId, added }              // a conversation continued elsewhere was caught up
  | { type: 'session_deleted';  sessionId }
  | { type: 'session_owner';    sessionId, askedBy|null, parentSessionId|null }  // #693: a handoff moved this child to the session that took over (a settled one too when the original goes, #738); the sidebar hangs it there. #1038: also the hub naming its session that started a linked machine's child (null once that session is gone)
  | { type: 'session_handed_off'; sessionId, to }             // R4: the window's handoff (`agents.handoff`) or the Assistant's reset (`assistant.reset`, #2784) made `to` from this session, said before the original is archived (a window showing the Assistant moves to `to`); the host has moved the session's grid panel to it in the stored grid, and a window moves it on its screen. A hub qualifies both ids and moves the panel in its own grid
  // app-scoped (sessionId optional — not every fact belongs to a conversation)
  | { type: 'update_status';    status: UpdateStatus }          // #43; autoApply (#352) defaults to false
  | { type: 'mail_changed';     toPerson?, arrived? }   // #1347: mail changed; the Inbox reads again (`mail.inbox`, `mail.read`). App-wide, never forwarded from a linked machine. `arrived` (#1630): a new mail the person can read, not their own ({ messageId, from: MailParty, needsReply, preview }); one window of the machine raises one OS notification for it, by `messageId` (#2168)
  | { type: 'update_apply_request'; requestId }                 // #665: an agent's "Apply now"; each window answers with updates.answerApply: its verdict, and (additive) its shell's `relaunch` answer and `windowVersion`, which a host that knows them judges by `applyVerdict`; an older window's verdict is taken as it is
  | { type: 'update_apply_go';  requestId, ticket }             // #665: only the window holding ticket relaunches: updates.reportApply started, then the outcome
  | { type: 'agent_versions';   status: AgentVersions }         // #297: { installed: {tool: version|null}, autoApply (defaults to true), checkedAt }
  | { type: 'tool_setup';       tool, setup: ToolSetup }         // #59: an install's progress and end, a sign-in's start and end, a session or a usage read that found the tool signed out (#2903); never the sign-in address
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
wire the two fields are always absent. They are declared here because the stored payload is this event; the store keeps them and gives no reader
more than the card (`toolCallInput` alone reads a call's input). Why they stay behind:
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
- A mail delivery's line (`from: 'Centralu'`, `label: 'mail'`) names the mail it delivered in `mail`, so the window folds
  the line open to them and reads each with `mail.read` (#2333). Optional, and malformed reads as absent:
  an older host's line, a row stored before it and the mailbox's other lines name none, and the line does not fold.
  A mail a session sends or answers to the person leaves a line in that session's conversation with `audience: 'you'`,
  its first line in `text` and its whole body in `summary` ([plans/mail-kinds.md](plans/mail-kinds.md) §4); a window
  of an earlier build draws it as any notice.
- Mail between linked machines says what an answer ends (#2689, [plans/linked-mail.md](plans/linked-mail.md) §13):
  `ends` on `hub.mail` and `host.mail` (absent reads as an earlier build meant a reply: an answer to the mail it names
  only), `ended` on
  their success results (whether the answer ended its ask on the host holding the reader's row; absent from an older
  host, which ended it), and `mailKinds` on `HubOffer` and on
  `host.hubOffer`'s answer, which says the peer reads both. All are additions; to a peer that did not say
  `mailKinds`, a host sends an answer as the reply that peer knows and an ask or a note as a new mail.
  `mail.answer`'s `choice` 0 still reads as an answer in words, which is what today's window sends.
- A Stop's line saying what it left undelivered carries the person's own words among them in `undelivered`, and the
  window puts them back in that session's composer when the event arrives live (#2696; the rule:
  [input-stop-and-delete.md](agent-host/delegation/input-stop-and-delete.md)). Optional; an older host sends none, and
  an older window ignores it.
- `settings_changed` with `by: 'tool'` is a switch the tool made by itself — Claude Code's refusal fallback, another
  Codex client changing the thread. A notice in the conversation says what and why; the event updates the model shown.
- Every saved `agents.updateSettings` is broadcast as `settings_changed` with the full snapshot, `permissionPreset` included (#659). The
  caller gets the answer too, but every other window, linked machine and the person's own window (when an agent made the call)
  learns the new values only from this event. `person: true` marks a client's call and updates the values shown without the "Assistant changed" toast
  (a flag, not a `by` word: a build without the word would fail to parse the frame and drop it). The Assistant's own call
  sends `by: 'orchestrator'` in the RPC, also to a linked machine, and the change is broadcast as its own, so the toast stays.
  A session's `sessions model` on a session below it (#2749) adds `bySession`, its id, so the toast names that session; a window
  without the field reads the change as the Assistant's. On a linked machine's session the hub calls `agents.updateSettings`
  with `by: 'assistant'` and `bySession`: that machine does not remember a session's change as the project's choice. An
  older machine drops the field and reads the call as the Assistant's: its windows toast "Assistant changed", and it records
  the session's choice as its project's default model and effort for that tool, as it did for every agent's change before.
  `by` and `bySession` are a hub's to send: the limited credential naming either asks the person (`settingsAbove`), and a
  session's credential is refused its own session's model or effort before any card (`ownModel`, method-rights.ts).
- A per-project setting saved through RPC is announced with `projects_changed` (#719): `projects.setTrusted`, `projects.setCommands`,
  `projects.setWorktreeSetup`, `worktrees.setTrunk`, and the default tool and per-tool model and effort a session records. Every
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

The methods are declared by the module that runs each (`declare()` in its `rpc.ts`, [architecture.md](architecture.md) §2), which gives its
rights and its route. What they do beyond their declarations is in [rpc/](rpc/README.md), one file per module.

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
| `mail.list`, `mail.thread`, `mail.reply`, `mail.close`, `mail.held`, `mail.resume`, `mail.wake`; `MailThreadRow`, `MailThreadView`, `MailMessage`, `MailHeldRow`, `MailAsk`; `threadId` on `mail_changed` and on a mail line's `mail` (#2633) | Threads, held mail and the crowd of sleeping sessions went (design §9); the person's mail is `mail.inbox`, `mail.read`, `mail.answer` and `mail.done`. Their shapes were removed, not kept beside the new ones, so `PROTOCOL_VERSION` is 2 (§4): a window or machine of an earlier build is refused at the handshake (`version_mismatch`), and `MIN_SUPPORTED_VERSION` is the release that raised it |
| `mail.tasks`; `MailTaskRow` (#2633) | The Inbox's Tasks (#1577), the host's mail that needs a reply by who acts next, went with mail's tasks (owner 2026-12-06: work given is a message that needs a reply, [plans/mailbox.md](plans/mailbox.md) D2). A window of an earlier build calls it on opening the Inbox and on each `mail_changed` while it is open; only a protocol 1 window does (up to v0.1.0-beta.84), which a host of protocol 2 refuses at the handshake (§4). Were one to call it, it gets the unknown-method error, which such a window already reads as a host with no Tasks: an empty list (`loadTasks`) |
| `watches_changed`; `watches.list`, `watches.cancel` (#2633) | Sessions keep no watches ([agent-host/tool-profiles.md](agent-host/tool-profiles.md) "What was removed"). Protocol 2 dropped the event and both methods with the threads: an older window does not connect to a protocol-2 host (§4). |
| `mail.reassign`, `mail.unblock` (#1914) | Giving a thread's work to another session and a thread's blockers went with threads (the owner's decision on #1914). A window from before #1914 still draws "Give to another session…" and Unblock; pressed, they get the unknown-method error in a toast. `MailThreadView.blockers` and `MailThreadRow.blocked` stay, always empty and 0, since such a window requires them |
| `orchestrator.get`, `.peek`, `.configure`, `.tools`, `.tool`, `agents.orchestratorSkills`, `agents.deleteOrchestratorSkill` (#2532) | The Assistant's methods under its old name ([plans/assistant-rename.md](plans/assistant-rename.md) §3.4). A window called them before beta.81 and the Codex bridge before beta.57. A Codex session started by beta.56 or older keeps its bridge across the swap to this host, so its Centralu tools fail until it restarts. Since #2633 step 9b a call under an old name gets the unknown-method error: every caller of a build before #2532 speaks protocol 1 and is refused at the hello (§4). `settings_changed`'s and `agents.updateSettings`' `by: 'orchestrator'`, the `orchestrator_proposals_changed` event and the `orchestrator_change` card went with them; a session row or message an earlier build stored under the old name (`kind: 'orchestrator'`, `_hub-orchestrator`) is still read as the Assistant's |
| `hub.projects`, `hub.askProject` (#2633) | A machine's calls to its hub for ask_project, which went (design §9: sessions start and mail sessions of any project). A machine of an older build that still has ask_project gets the hub's unknown-method error for either, which it reads as a hub from before ask_project (its words: "runs a Centralu from before this"), so its ask is refused. Their schemas left `HubMethods` with the switch below: no build of #2633 on reads or answers them. `call.hold` (#2271) has no caller left on the hub |
| `machines.setAsks`, `machines.askConsents`, `machines.withdrawAsk` (#2633) | The switch per machine in Settings → Machines that let its sessions ask this computer's projects, and the pairs approved on its card, went with ask_project. A window connects only to a host of its own protocol (§4), so none of an earlier build calls them; `MachineInfo.asks` left the wire with them (#2633 step 10d). The stored `linked_machines.asks` and `machine_ask_consents` go in a later contract step (#2656) |
| `HostMailParams.task` and `.report`, `HubMailParams.report`, `TaskReport`, `HubOffer.open`; `host.hubOffer`'s `tasks` and `lacks` (#2633) | A hub's session gave a linked machine's session work as a task, which the machine reported on at its turn's end, and a hub asked a machine at each connect which of its open tasks never arrived. A remote start's task is now mail that needs the child's reply (design §5), and nothing reports a turn's end. Every peer that links speaks protocol 2 (§4), so none sends or reads them. Task and report rows an earlier build kept in a store stay readable |
| `host.lastAnswer`, `host.send`, `host.cards`, `host.answerCard`, `host.stopTask`, `agents.deleteAgentChild`, `hub.find`; `HostLastAnswerResult`, `HubFindParams`, `HubFindResult` (#2633 step 9b) | Only a hub or machine of an earlier build called them: this build's hub reads a machine's session through `host.readSession`, mails it, stops it with `agents.interrupt` and archives it with `agents.deleteSession`, and its machines find sessions in their own directory. Every peer that links speaks protocol 2 (§4), so none calls them; a caller would get the unknown-method error |
| `HubOffer.on`, `HubMailResult.quiet` (#2633 step 9b) | Every peer that links speaks protocol 2 (§4), so the fallbacks kept for a linked machine or hub of an earlier build went: the offer's always-false `on`, the unread `quiet`, a proof refused by a host from before #838, a host without `host.credentials` or its `usedIds`, a hub without `you`, mail or app calls answered "Unknown method". Made required for the same reason: `HubMailResult.address` and `host.mail`'s `address` (every build of protocol 2 sends it on a message it wrote), `HostReadSessionResult.trusted` |
| `call.hold` (#2271, #2633) | A hub held the limit of a machine's call to it while the card it waited on was out of the person's sight; the only such call, `hub.askProject`, went with ask_project. A hub of an older build sends it only for `hub.askProject`, which a newer machine never calls; were one to arrive, the unknown-method error answers it, which that hub ignores. A machine of an older build is never held by a newer hub, so its ask runs to its own limit, as against a hub before #2271 |
| `TurnWho.by`, `.wrote`, `.since` (#2633 step 10d) | Whose a turn was and where it began, on the event that ends it: only a hub of an earlier build read them (`LinkedReports`, `host.lastAnswer`, both gone). Every peer that links speaks protocol 2 (§4); a turn's end now says only `cut` and `compaction`, which the window reads |
| `MachineInfo.updateWaits`, `ProjectInfo.agentInstructions`, `projects.setAgentInstructions` (#2633 step 10d) | Kept only for a window of an earlier build: `updateWaits` told it the hub waits for turns before an update (every hub of this build does), and the project's instructions for agents went (owner 12-05: a project's AGENTS.md does it). A window connects only to a host of its own protocol (§4), so none reads or calls them |
| `agents.exportHandoffNote` | A handoff's note comes from the record only: the window's "Ask the agent" and `handoff_session`'s mode `agent` went. Of the releases from `MIN_SUPPORTED_VERSION` on, only the window of v0.1.0-beta.85 and v0.1.0-beta.86 (the same code here) calls it, after "Ask the agent": it sends the session the handoff request through `agents.send` (a newer host stores it as the person's message, where it was the person's click), waits for that turn to end, then gets the unknown-method error reading the note and says "Handoff failed: could not save the handoff note: …" in a toast. Nothing is created or archived; "From the record" works as before |
| `trash.restore` | Nothing brings a session back from the session archive (FR-22): Settings → Archive's Restore, the Undo on the "Archived <name>" toast and `restore_archived` for a session went. Of the releases from `MIN_SUPPORTED_VERSION` on, only v0.1.0-beta.85 and v0.1.0-beta.86 (the same code here) call it: the window from that Restore and that Undo, the Assistant's `restore_archived` through the window's own calls, which reach a linked machine's host too. Against a newer host each gets the unknown-method error: the Archive screen shows it under the session's row, the toast says "Could not undo: …", and the tool answers with it. The session stays in the archive, readable and deletable for good; `trash.restoreSubagentSteps` works as before |
| `agents.forkConversation`; `SessionInfo.forkedFrom` unread (owner 12-07) | Sessions are no longer forked: a locked conversation's dormant note says only that it is open elsewhere, and a busy session's fork (#684) had no producer since #2682. Of the releases from `MIN_SUPPORTED_VERSION` on, the windows of v0.1.0-beta.85 and v0.1.0-beta.86 call it from the note's "Continue in a fork", shown when a resume found the conversation locked: they get the unknown-method error and toast "Could not fork: Unknown method: agents.forkConversation. …"; the session stays as it was, and sending still tries to resume. `forkedFrom` stays on the wire and in the store, unread, until a later contract step drops it; an older window still places such a session under its source |
| `apps.create`, `apps.builder`, `apps.createBuilder`, `apps.askBuilder`, `apps.sendError`; `AppErrorBundle.sentAt` | App builders went: the New app dialog, an app's builder session and its pane, "Fix this" below an app and "Send to builder"; the Assistant's `create_app` went with them. Of the releases from `MIN_SUPPORTED_VERSION` on, only the window of v0.1.0-beta.85 and v0.1.0-beta.86 (the same code here) calls them. Against a newer host New app shows the unknown-method error in its dialog and makes nothing; a pinned app's `apps.builder` fails quietly, so it offers to start a builder, and that `apps.createBuilder` shows the error under the field, as "Fix this" and "Send to builder" do. A bundle from `apps.errors` has no `sentAt`, which that window reads as null, its default. A builder session an earlier build made stays an ordinary session: the host still reads `apps.builders` for it, and writes it only when a user-folder app becomes a project in place (#1141) |
| `apps.importPrepare`, `apps.importCommit`, `apps.importCancel` | Apps are no longer imported: the command palette's "Import an app", its dialog and `centralu://app?url=…` links went. Of the releases from `MIN_SUPPORTED_VERSION` on, only the window of v0.1.0-beta.85 and v0.1.0-beta.86 (the same code here) calls them, from that dialog. Against a newer host Review shows the unknown-method error in the dialog and nothing is read or brought in; the cancel it sends on closing swallows the error. Its hub routes them to its own host only |
| `apps.review`, `apps.enable` | The review of an app an earlier build imported went (owner, 12-07): a user-folder app is trusted because the person put it there, and the marks in `app-imports.json` are left unread. A newer host never lists an app as `unconfirmed` nor sends `imported`; both stay in the protocol for an older host's list. Of the releases from `MIN_SUPPORTED_VERSION` on, only the window of v0.1.0-beta.85 and v0.1.0-beta.86 calls them, from the review it shows in an `unconfirmed` app's slot, so against a newer host it never does for that host's apps. For an older linked machine's app that a newer hub lists as `unconfirmed`, the review shows the unknown-method error and Enable stays off, since the newer hub routes neither. A newer window shows such an app's status and the older host's reason, with no review |
| `projectConsents.list`, `projectConsents.revoke`; `project_consents_changed` | A session no longer attaches another project's inner app on its own computer, so no consent between two of its projects is asked or remembered; Settings' "Projects reaching other projects" and the Assistant's `revoke_project_consent` went. A linked machine's root app is attached with no card (the row below). Of the releases from `MIN_SUPPORTED_VERSION` on, only v0.1.0-beta.85 and v0.1.0-beta.86 (the same code here) call them: the window's Settings section, which against a newer host says the list could not be read and offers nothing to revoke; its Assistant's `list_app_grants`, which drops the failure and lists no consent; and the Assistant's `revoke_project_consent`, which answers the unknown-method error. As a hub such a build merges `projectConsents.list` from its machines and leaves out one that fails, so a newer machine adds nothing. A newer host sends no `project_consents_changed`; one a beta.85 or beta.86 machine sends a newer hub is dropped, as an event with no session the hub does not name. A beta.85 or beta.86 host's own card for one of its projects still reaches a newer window, which answers it as before; what it remembers stays on that host |
| `apps.setShared`; `ExternalAppInfo.shared`; the `project_access` card a newer host raised | No app is shared (owner, 2026-12-07): Settings → Apps' "Share with other projects", the Share button in an app's header and the Assistant's `share_app` went, and a linked machine gives a hub its projects' root apps only, with no card. Of the releases from `MIN_SUPPORTED_VERSION` on, only v0.1.0-beta.85 and v0.1.0-beta.86 (the same code here) call `apps.setShared`: the window from that switch and that button, which against a newer host shows the unknown-method error in a toast ("Could not change sharing: …") and changes nothing, and the Assistant's `share_app`, which answers the same error. That window reads `shared` as absent: not shared, the default it already had for an older host. A beta.85 or beta.86 machine still lists the inner apps shared there to a newer hub, which leaves them out of `app find` and refuses them at attach (`apps/linked-apps.ts`); its root apps are reached as before. A newer host raises no `project_access` card. The kind stays in `ApprovalDetail`, with the window's card for it and the hub's qualifying of its project ids, since a beta.85 or beta.86 host still raises one and a newer window answers it; the `app_shared:*` rows stay in `app_settings`, unread, for an earlier build that opens the same store |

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
fallback (§4, `eventEnum`; `event-enums.test.ts` lists those still without one, and `app_view.phase`, dropped on
purpose). Those with one: a notice's `level` and `audience` (#304, #342), an interruption's `reason` (#698), a
background task's `kind` (#290), the update `phase` (#844, read as `updating`, which shows the host's `error` text),
an assistant message's `role` (`assistant`), a `state_change`'s `state` (`unchanged`: the session keeps its state and its open cards), a
`session_live` `reason`, a plan step's `status` (`pending`), a context reading's `exactness` (`estimate`), a
compaction's `trigger`, `settings_changed.by` (`tool`) and a worktree PR's `state` (`open`). A window released before
a field took its fallback still drops an event with a word it does not know there.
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
| `session_handed_off` (R4) | the release after beta.86 | shows the original's grid panel when another window hands it off, until it reads the grid again (the host moved the panel to the successor); the panel goes when the original is archived |

**Fields an older host strips.** A field a newer window sends that an older host does not declare is dropped there
(§4). Where it changes what happens:

- `createSession`'s `handoff.removesOriginal` (#738, beta.25). A host before it moves only the predecessor's live
  children to the successor (#693, beta.24; none before that), and does not move the settled ones when the window
  then removes the predecessor: they stay with it in the session archive, and come back with it if it is restored.
- `HubSettingsStamp.via` on `prefs.set` (#2632): the hosts an offer of a hub's agent settings passed through, which a host
  reads to tell its hub's offer from one that came round a loop of links. A host from before it strips the field and keeps
  its own rule (#2621): it takes only a strictly newer stamp, so a replaced hub's unchanged settings stop there, and what it
  hands on carries no path, which a newer host takes as its hub's. A path of more than `HUB_PATH_MAX` (16) hosts does not parse
  ([start-agent-linked-machine.md](agent-host/delegation/start-agent-linked-machine.md)).

**Fields whose meaning moved.** `SessionInfo.askedBy` named the session of another project that asked for this one
(ask_project, #371); since #561 part 3 and #614 it names only the session that started this one in its own project
(`sessions create_sub` or `create`), and store step v48 copied `parent_session_id` into it for former worktree managers' sessions. A window
of beta.20 or before shows such a child as "asked by" its parent, which is now what it means. A host of beta.20
or before still writes the cross-project meaning; a newer host clears those rows once (store step v55,
[agent-host/store-migrations.md](agent-host/store-migrations.md#migration-steps-expand-then-contract-292)), and a row such a host writes after that keeps its mark, as that host showed it.

## 4. Schema and version rules (the C6 defence)

- Every message is defined by a zod schema and validated **only at the boundary** (once, on receipt. Re-validating internally is forbidden — performance).
- **A shape on the wire is declared once, here.** The host and the platform `import type` it (re-exporting it under an old local name where callers use one) instead of writing it out again: copies drifted (#428), a host `GitCommit` without `sessionName` and an error bundle without `sentAt`. A result shape is named (`FsEntry`, `FsFile`) rather than written inline in its method, so both sides can name it. A host type that only looks alike gets a name of its own (`ConsentRow` beside `ProjectConsent`, `IdleActivity` beside `SessionActivity`, the shell's `ShellHostBuild` beside `HostBuild`).
- `protocolVersion` is a single integer. Compatibility rules:
  - **Additions are free** (a new event type, a new optional field) — the version does not change.
  - The receiver **must ignore event types and fields it does not know** (a plain zod object drops a field it does not declare; an event of an unknown type is dropped whole).
  - **A word or a shape carried on an event has a fallback before anyone widens it** (#844). An event is parsed whole, so a value this build cannot read inside it (an enum's new word, an approval card's new kind) drops the whole event, not just the value. An enum on an event therefore takes `eventEnum` (`events.ts`), whose fallback is the nearest honest word (`level` to `info`), a word that changes nothing (a session's `state` to `unchanged`, which keeps the session and its cards) or absent for an optional field; `event-enums.test.ts` walks every event and holds the few without one in a list that only shrinks, and an approval card this build cannot read becomes an `other` card that says so (§3.3). A window released before a fallback existed still drops the event, so §3.3 lists what each such change costs it.
  - **A field added to a host payload must have a default, and the client applies it** (#280, #337). The two halves are one rule. Under the keeper a window can stay attached to a host of an older build until the person switches, so every field added after the first release may be missing from what the host sends. A `.default()` alone does not help: the window's types are the parser's output, so the code reads the field as always there, and that is true only if the payload went through the schema. Events always did (`parseServerFrame`); RPC results were `unknown` in the envelope and reached the screen as sent, and a beta.9 window on a beta.7 host crashed on a session list without `backgroundTasks` (#305). A new field is therefore either optional (and every reader handles its absence) or carries a default; a required field with no default can only arrive with a version increment.
  - **The client reads every RPC result through its method's result schema, once, where it arrives** (`RpcClient`, `parseRpcResult`), the way the host reads every RPC's params. The read is tolerant (`parseTolerant`): when the whole parse fails, the result is read again field by field and element by element, and a value that still fails on its own is kept as it came — so a word a newer host's enum has and this build's does not costs that one value, not the whole list. Measured on Node: a 200-session list takes 0.33 ms, a 200-row history page 0.03 ms. The test that guards the rule (`e2e/older-host.spec.ts`) runs the real UI against a real host with every defaulted field taken out of every result, event and handshake (`withoutDefaultedFields`).
  - Removing a field or changing its meaning = version increment = rejected at the handshake. **Avoid this wherever possible** — adding a new field and keeping the old one for one milestone is always cheaper.
  - **`PROTOCOL_VERSION` is 2** (`packages/protocol/src/envelope.ts`) since #2633, which removed the mail threads' methods and fields without keeping them beside the per-mail ones (§3.2). The owner chose to drop them with no fallback in the release that made mail per-mail (#2633), rather than run a threaded and a per-mail mailbox side by side for a release.
  - **The oldest peer this build works with is `MIN_SUPPORTED_VERSION`** (`packages/protocol/src/semver.ts`, #1143). Code that only served a window, host, launcher or linked machine older than it is removed, and a change keeps working with that release itself (a swap or a rollback can put it on either side). A linked machine below it does not connect where the hub can name the update: the hub holds the link at `versions_differ` and offers the update there, or makes it by itself over SSH when linked machines follow the hub (`compareVersions`, `LinkedMachine.followHub`). A machine on protocol 1 is held and followed the same way. A dev hub, or a hub on another channel, names none and connects as before. What the update from below the minimum needs is kept (the launcher reading an older `serve.json`, the hub pairing with a launcher without `--pair`). A window and a host of two builds meet the "another build" bar, and the launcher ships with its host. The constant moves up when the compatibility code for a release is removed.
  - **A whole method or event type can be removed without a version increment**, because the rules above already make its absence survivable: a client calling a method the host does not have gets the unknown-method error (`internal`, not retryable), which every caller has to handle anyway for a method added after its host (`agents.versions` on an older host, §3); a receiver drops an event type it does not know. Before removing one, read its callers in every release tag from `MIN_SUPPORTED_VERSION` on (`git grep <name> <tag>`; an older release is not served, as the rule above says) and check that each handles the failure, then list it in §3.2 with what an older peer sees, naming the releases in range. Read the tags again when the change merges: a release cut from main meanwhile is in range too. A removed name is never reused for something else.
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
own. The UI still talks to one host; linking added to the protocol and raised no version.

- **Qualified ids.** An id another machine handed over reads `<machine>.<id>`: sessions, projects,
  terminals (`<machine>.term-3`), command runs, and ids inside results and events
  (`parentSessionId`, `worktreeManager.sessionId`, a message's `from.sessionId`). A machine id is
  lowercase letters, digits and hyphens, starting with a letter (`MachineId`), so the first dot
  ends it, and a qualified id still matches the session and project id pattern. **The UI never
  parses an id**: rows carry an explicit `machine` field (`SessionInfo`, `ProjectInfo`,
  `TrashedSession`, `ExternalAppInfo`, approval rules), absent or null for the
  hub's own.
- **Routing.** The hub sends a call to the machine its `sessionId`, `projectId` or `terminalId`
  names, and answers the rest itself. A per-machine question takes an optional `machine`
  parameter, absent meaning the hub: `agents.detect`, `agents.capabilities`, `agents.models`,
  `agents.usage`, `usage.history`, `agents.versions`, `agents.setAutoApplyVersions`, `agents.applyVersions`,
  `agents.sleepPolicy`, `agents.setSleepPolicy` (#568),
  `projects.add`, `projects.create`, `projects.createPreview` (#515), `projects.inspect` (#1220), `places.make` (#2677: made
  there only for a hub that offered itself on the connection), `processes.strays`, `processes.stop`. Lists the UI rebuilds from
  (`sessions.list`, `projects.list`, `trash.list`, `subagents.usage`, `messages.search`, `apps.list`,
  `approvals.rules`) are merged across machines. A machine that cannot be
  reached is left out of the merge; `trash.list` and `subagents.usage` name those (`unreached`, #841) and `trash.empty`
  lists each as failed, so neither reads as the whole archive. Each method's route is in its
  declaration (`packages/agent-host/src/rpc/`, the kinds in `links/routes.ts`), written out in
  [generated/routes.md](generated/routes.md); a test holds the declarations to the protocol's
  methods, so a method added to the protocol fails it until it is classified.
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
  `apps.restoreVersion`, `apps.errors`, `apps.restart` (additive; [plans/remote-hub.md](plans/remote-hub.md) §11.9), and `apps.remove`,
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
  `app_state_changed`, `agent_versions`,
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
  `machines.reconnect` connects such a machine. `reach` (R5, additive, optional) is whether the machine can be asked now,
  as one fact (`MachineReach`: `{ reachable: true }`, or `{ reachable: false, waitsForPerson?, attempt? }`), filled from
  the getters an agent's answer about the machine reads (`reachOf`, `awayFact`), so the window's dimming, its Connect line
  and its next-attempt time follow what the agents are told; absent from an older hub, and the window reads `status`
  (`machineReach`). `versions` is
  `{ hub, remote, older, compatible, sameChannel, accepted }`, each side
  `{ version, protocolVersion, dev }`: the link does not connect while the two run different
  versions, until they are aligned or the person declines (`machines.acceptVersions`, refused
  when the protocols differ). The prompt names `older`; a dev build has no older and connects on
  one protocol.
- **The reverse direction is off by default, per machine** ([plans/remote-hub.md](plans/remote-hub.md) §3.2, §12.7). The person on the hub
  turns it on for a machine in Settings → Machines; until then the hub refuses a call from that machine's host, and once on it answers only
  what its link's handler allows, as §1 "The reverse direction" says.

