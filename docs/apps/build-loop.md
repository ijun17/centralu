# The build loop

The first promise of apps is that the place a tool is built is the place it is used and changed.
The host makes no app and gives none a session of its own: an app is a folder that a person or a
session of its project writes, and the host finds, checks and reloads it.

- **Making an app**: no call creates one. A folder with a manifest under a project's `.centralu/apps/`
  or the user folder is found by discovery ([what-an-app-is.md](what-an-app-is.md)); the usual
  start is a copy of the template below, with `{{APP_ID}}`, `{{APP_NAME}}` and `{{APP_DESCRIPTION}}`
  replaced in its files. The app guide names the template's folder (`app-template.ts`) and the user
  folder, as this host has them.
- **Template** (`packages/agent-host/app-template/`): starts with `node server.mjs` alone, with no
  install and no `package.json`. One runtime file, `runtime/centralu-app-runtime.mjs` (626.5 KiB,
  built reproducibly from pinned MIT packages by `scripts/build-app-runtime.mjs` and marked generated
  in `.gitattributes`), brings the MCP SDK, zod, the view bridge and the `centralu` helpers: `tool`
  (registers a tool and carries the call's run id), `uiResource` (serves a screen and inlines the
  bridge), `readJson`, `writeJson` and `dataDir`, `agent`, `callApp`. The template follows the rules
  from its first line: an annotation on every tool, visibility, state in the server and the data
  folder, `console.log` sent to stderr (stdout is the MCP channel), start-up errors written to
  stderr, source maps.
- **Who works on an app**: any session whose folder holds the app's folder. The app's rules are the
  top of `app guide`; nothing about them is stored with the session
  ([agent-host/tool-profiles.md](../agent-host/tool-profiles.md) "One system prompt"). Such a
  session reaches the app's tools through `app`, and `app check` restarts and checks the app in its
  folder (the one there, or the one it names).
- **`app check`**: reads the manifest again; restarts the app **from the files on disk** (waiting up to
  30 s for calls in progress; past that it inspects the running process and says so); calls
  `tools/list` for real; reads every `ui://` screen the tools point at (MIME type, not empty, bridge
  tag replaced); then judges names, visibility, annotations and `home`. A missing `readOnlyHint` is
  a problem, not a warning: that tool would be asked about on every call, and Codex's `auto` preset
  would refuse it. `app check` also clears a stopped app's failure count, so checking again and again
  never pushes an app into `failed`. It writes no run records.
- **Reload after quiet**: an edit reloads the app once the folder has been quiet for 2 s, so a
  half-edited file is not started. The host fingerprints the app folder: contents for files up to
  1 MiB, size and time above that, dot-files, `__MACOSX` and `node_modules` skipped, at most 2000
  files and 16 levels (the depth an import allows, `APP_FOLDER_DEPTH`; one walk for every reader,
  `walkAppFolder`). If it differs from what the running process started from, the app restarts
  **after its calls in progress finish**; an app no one is using is not woken by an edit. A changed
  manifest makes a new entry at the next scan, and the old process stops once its calls finish.
  Claude sessions see changed tools from their next turn, Codex sessions from their next thread.
  Open views are told the app changed, and reopen on the new code
  ([views.md](views.md#keeping-open-views-current-centralu-extension)).
- **Error bundle**: the host keeps each app's last 10 errors (a failed start, an unexpected exit, a
  tool call that reached the app and failed) with the kind, time, message, tool, redacted argument
  summary, run id, and the app's last 20 stderr lines. `apps.errors` returns them (the Assistant's
  `list_app_errors`). They live in memory; run records are the durable part. **Nothing sends them to
  an agent by itself**: an agent fixing and breaking an app in a loop behind the person's back is
  what this prevents. The app list carries the latest bundle's time (`lastErrorAt`), and recording
  one announces the list; no screen shows the bundles. A tool call that failed because the person
  denied a capability somewhere in its chain (a Deny, or a denial kept from before,
  [broker-and-rpcs.md](broker-and-rpcs.md#the-broker-agents-other-apps-host-data)) is not an app
  bug: its bundle carries that decision (`denied`: which app, what it asked for). A call from another
  app that failed for that reason carries the same decision.
