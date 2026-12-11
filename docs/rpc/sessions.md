# Sessions: what its RPC methods do

Declared in `packages/agent-host/src/sessions/rpc.ts`, except `agents.handoff` and `agents.exportHandoffRecord` in `packages/agent-host/src/sessions/handoff/rpc.ts` and `agents.respondApproval` in `packages/agent-host/src/sessions/cards/rpc.ts` ([README.md](README.md): what these files add to the declarations).

## agents

`agents.createSession`, `agents.send`, `agents.respondApproval`, `agents.interrupt`, `agents.resumeSession` and `agents.deleteSession`: product spec §6.2. `agents.handoff { sessionId, tool, deleteOld }` (R4, additive) is the window's handoff in one call: the successor from the record, its name, its grid panel in the stored grid, `session_handed_off`, then with `deleteOld` the original's star off and the original archived; answered `{ heir }`. A session already being handed off, a worktree session or one that is not a project's ordinary session is refused in the words the Assistant's `handoff_session` gets, but for the Assistant itself, whose one before is always archived; `assistant.reset {}` (#2784, additive, the same rights) starts an empty Assistant in its place by the same path and answers it ([agent-host/assistant/handoff-and-reset.md](../agent-host/assistant/handoff-and-reset.md)). An older host, or a linked machine of an older build, answers "Unknown method", and the window takes the steps itself (`exportHandoffRecord`, `createSession`, `rename`, `setStarred`, `deleteSession`) until `MIN_SUPPORTED_VERSION` passes the release that has it. `agents.deleteSession` moves the session to the session archive (FR-22); the person sees "Archive session…"

## background tasks

#290: `agents.stopBackgroundTask` stops one task the adapter marked `stoppable` (its ending arrives as `background_tasks`); `agents.clearBackgroundTasks` takes the ended ones off the list

## idle sessions asleep

#568: `agents.sleepPolicy` reads and `agents.setSleepPolicy` sets "Put idle sessions to sleep after" `{ afterMinutes }`, 15 by default, null never. A session the host puts to sleep sends `session_live` (`live: false, reason: 'asleep'`), and every resume sends `live: true`. Additive: a window on an older host gets no answer and hides the setting ([agent-host/lifecycle/agent-cli-updates.md](../agent-host/lifecycle/agent-cli-updates.md#putting-idle-sessions-to-sleep-568))

## messages

`messages.load` reads a history page; `messages.subagent` one launch card's subagent steps, read when the person opens them (#222); `messages.search` searches over what was said; `messages.image { sessionId, path }` reads a local image a reply names (`![a](/path/shot.png)` or `[a](/path/shot.png)`), which the window cannot load from a file path, with `path` as the reply wrote it, answered `{ ok: true, mime, data, file? }` or `{ ok: false, reason, message, file? }`. `reason` is `not_mentioned` (no reply of this session wrote it; nothing is touched), `not_found`, `not_an_image` (by its bytes: PNG, JPEG, GIF and WebP only), `too_large` (`IMAGE_PREVIEW_MAX_BYTES`, 10 MB) or `unreadable`; `file` is the resolved path on the host's machine, for revealing it. `messages.resolveFile { sessionId, path }` resolves any local file or folder a reply linked (`[zip](/path/out.zip)`, `~/…`, `file://…`) to `{ ok: true, file }` or `{ ok: false, reason: 'not_mentioned' \| 'not_found' \| 'unreadable', message }` using the same reply-mention, on-machine, and Windows link-walk checks without reading file bytes, and refusing filesystem roots (`/` / `C:\`). The window hands `file` only to `reveal_path` (never OS execution). A refusal is an answer, not an error. Additive: an older host answers "Unknown method" ([security-boundaries/desktop.md](../security-boundaries/desktop.md#images-a-reply-names))
