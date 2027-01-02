# Compatibility between builds

Two builds of Centralu meet often: a window attached to a host of another build, a hub and the machines linked to it,
and a person who goes back a release over the same store. Every change keeps working with the other build on either
side, down to `MIN_SUPPORTED_VERSION` (`packages/protocol/src/semver.ts`).

## The wire

- A message is checked by its zod schema once, where it arrives, and never again inside.
- A shape on the wire is declared once, in `@cc/protocol`. The host and the platform `import type` it; a type that only
  looks alike gets a name of its own. Guard: `guard/protocol-type-copies`.
- **Additions only.** A new event type, method or optional field keeps `PROTOCOL_VERSION`. A receiver ignores an event
  type or a field it does not know. Guard: the golden fixtures in `packages/protocol/src/protocol.test.ts` (every event
  type has one, and every past fixture still parses).
- **An enum on an event takes `eventEnum`, with its fallback word, before anyone widens it.** An event is parsed whole,
  so one word this build cannot read drops the whole event. The fallback is the nearest honest word, a word that changes
  nothing, or absent for an optional field. Guard: `event-enums.test.ts`, whose list of enums without one only shrinks.
- **A field added to a host payload is optional or has a default, and the client applies it.** Every reader of an
  optional field handles its absence. The client reads every RPC result through its method's result schema once, where
  it arrives (`parseRpcResult`, tolerant). A required field with no default needs a version increment. Guard:
  `e2e/older-host.spec.ts`, which removes every defaulted field from every result, event and handshake.
- Removing a field or changing its meaning raises `PROTOCOL_VERSION`, and the handshake refuses the other build. Avoid
  it: add a new field and keep the old one for a release.
- A whole method or event type can go without a version increment. First read its callers in every release tag from
  `MIN_SUPPORTED_VERSION` on (`git grep <name> <tag>`), and again when the change merges; each must handle the
  unknown-method error. The pull request says what an older peer sees; a retired event moves from the golden fixtures
  to the retired list beside them (`protocol.test.ts`).
- **`miniappNames: true` in `hello_ok`, and `miniapp_names` in the `shows` of a window's and a hub's hello,** are sent for
  builds up to 0.1.0-beta.136. Without the first, such a window or hub calls `apps.*`, which this host does not have;
  without the second, such a host sends the mini app events under their old names, which this build drops. This build
  reads neither. Both go once `MIN_SUPPORTED_VERSION` is a later build. Guard: `transport/server.test.ts`,
  `rpc-client.test.ts`, `links/remote-client.test.ts`.
- **`mail_changed` names a `chain` only when no side of the mail is the person of the host that sends it**: then only the mails of that chain
  have changed, and a window that shows none of them reads nothing again, unless a read failed or is under way. Without the name (an older host, the
  person's own mail, also when a handoff gives it to another session, or a clean-up that removed mail) it reads
  everything shown again. Guard:
  `mail/person.test.ts`, `store-mail.test.ts`.
- **`unreached: true` on `messages.search`, `reports.list` and `miniapps.list`** asks for `{ list, unreached }`, which names
  each linked computer whose rows are missing. Without it a host answers with the rows alone, as every window up to
  0.1.0-beta.136 needs; so does an older host asked with it, and its reader then names nobody. Guard:
  `links/router.test.ts`, `CommandPalette-renders.test.tsx`.
- **`open: true` on `miniapps.runs`** asks for the calls that are open now, which the runtime of the mini app knows. An
  older linked computer asked with it answers its stored runs, and the reader keeps the ones that say they are running: a
  screen's own read and a call to a mini app that still starts are not among them. Guard: `app-upkeep-commands.test.ts`.
- **`mailKinds: true` in a hub's offer and in the machine's answer** is sent for builds up to 0.1.0-beta.116, which read
  it and take a side without it for one that cannot tell an answer from an ask or a note. This build does not read it. It
  goes once `MIN_SUPPORTED_VERSION` is a later build. Guard: `links/linked-mail-across.test.ts`.
- **`choice: 0` on an answer** comes from builds up to 0.1.0-beta.116, for an answer in words to an ask with choices. This
  build sends none and must take it as no choice until `MIN_SUPPORTED_VERSION` is a later build. Guard:
  `links/linked-mail-across.test.ts`.
- **`prints: true` in the answer to `reports.frame` with `print`** is sent for windows up to 0.1.0-beta.116, which say
  "Update Centralu to save reports as PDF" without it. This build does not read it. It goes once
  `MIN_SUPPORTED_VERSION` is a later build. Guard: `reports/reports.test.ts`.
- **`storedTextLength` on a piece of a reply** is the length of the reply's stored row once the piece is in it, so a host
  that changes the text on its way to the row counts the row. A window adds from its live text what a page of messages
  lacks. Without the number (an older host, or an older hub, which drops it) the page's text stands, unless the live text
  begins with it. Guard: `sessions/stored-text-length.test.ts`, `streamedText.test.ts`, `heardAside.test.ts`,
  `tooling/open-reply.test.ts`.
- **A message of the person has one id, made by the window** (`newInputId`): the host stores it as `inputId`, hands it to
  the tool, and takes one id once. `agents.sent` says whether the host has it, and the window asks that when a send got no
  answer. Guard: `tooling/message-ids.test.ts`, `unsureSends.test.ts`, `e2e/older-host.spec.ts`.
- **Each side of a link names its own oldest version.** The hub compares both: the computer with its
  `MIN_SUPPORTED_VERSION`, itself with the computer's, which `hello_ok` carries in `build.oldest` (`versionHold`,
  `packages/protocol/src/semver.ts`). Channel does not count; a build that names no release is let in, and a computer
  without `oldest` (up to 0.1.0-beta.131) asks nothing of the hub. Guard: `links/versions.test.ts`,
  `links/links-lifecycle.test.ts`.
- **A hub starts a session on a linked computer with one call, `agents.startForHub`**: it sends the facts of the caller
  and its project, and that computer chooses and checks as for a start of its own. A computer without the method is asked
  nothing else, and the start is refused with the way to update it. `places.make`, and `fromHub` on
  `agents.createSession`, serve hubs from before it and go once `MIN_SUPPORTED_VERSION` is a later build. Guard:
  `links/links-start-agent.test.ts`.
- **`takesSecrets: true` and `takesSignInKey: true` in `hello_ok`** are sent for windows and hubs up to
  0.1.0-beta.136, which send no secret and no API key without them. This build reads neither. Both go once
  `MIN_SUPPORTED_VERSION` is a later build. Guard: `transport/server.test.ts`.
- **`trashesFolders: true` on each linked computer, and `trash: true` in the answer to `host.hubOffer`**, are sent for
  windows and hubs up to 0.1.0-beta.136, which offer to move a project's folder on that computer to its trash only with
  them. This build reads neither. Both go once `MIN_SUPPORTED_VERSION` is a later build. Guard:
  `links/linked-project-trash.test.ts`.
- **`git: false` and `origin: null` in the answer to `projects.inspect` and on a `project_add` card** are sent for windows
  and hubs up to 0.1.0-beta.138, which require both and say on the card whether the folder is a git repository. This
  build reads neither. Both go once `MIN_SUPPORTED_VERSION` is a later build. Guard: `sessions/add-project.test.ts`,
  `links/links-settings.test.ts`.
- **`git` of a project that is not trusted** is null in this build's lists. A linked computer up to 0.1.0-beta.138 still
  sends it, and the hub drops it (`links/qualifier.ts`). Guard: `links/router.test.ts`.
- **What is left of sessions counting their rows as read** (now [seen](domain-model.md)): a computer on a build up to
  0.1.0-beta.116 lists `lastReadSeq`, and the hub drops it from its copy when it hears a stop, or a window or hub of such
  a build would take that stop as seen (`links/session-mirror.ts`). `sessions.markRead` still carries `seq`, which those
  builds require; only `at` marks a stop. Both go once `MIN_SUPPORTED_VERSION` is a later build.
  Guard: `links/linked-mirror-state.test.ts`, `store-step-90.test.ts`; `seq` UNGUARDED.
- **What [programs.md](programs.md) names is kept for the person's own programs**, which no release updates: those methods
  and events, the fields its example uses, the `prove` and `hello` frames with `protocolVersion` 2, `port` in `host.lock` and the key's form.
  `MIN_SUPPORTED_VERSION` does not end this. Guard: `assembly.test.ts` runs the example and looks for the names.
- **A hub up to 0.1.0-beta.137 pairs with `--pair` and sends the credential it got.** The launcher and the host take
  that from a hub; this build's hub pairs with `--pair-key` only and never falls back. Taking it from a hub goes once
  `MIN_SUPPORTED_VERSION` is a later build. Guard:
  `tooling/launcher-serve-run.test.ts`, `transport/limited-token.test.ts`, `links/tunnel.test.ts`.
- **`themes.*` and `themes_changed`** went with the theme files of the old format. Every window since
  `MIN_SUPPORTED_VERSION` takes the unknown-method error for an empty list at its start, says once that the theme files
  could not be read and shows the preset; writing or removing a theme file there says the error. Their place is taken by `pages.*`, `pages_changed` and `page_question`.
- **A removed name is never reused** for something else.
- Code that only served a peer older than `MIN_SUPPORTED_VERSION` is removed, except what the update from below it
  needs: the launcher reading an older `serve.json`, the hub reading the version from a launcher that has no
  `--pair-key`, and the hub
  asking how the last switch ended where the launcher does not say it (no `lastSwitch`). Guard: `links/tunnel.test.ts`,
  `tooling/launcher-serve.test.ts`, `links/links-update.test.ts`.

### Approval cards

- A card this build cannot read (a kind it does not know, or a known kind with a word it does not have) reads as an
  `other` card with `about: 'unknown_card'`, which offers allow and deny only. Guard: `protocol.test.ts` ("a newer
  host's approval card", "golden: every approval card kind").
- A new card kind or event detail that released windows must show rides on `other` with an `about`, and the whole
  question in `raw`: a released window parses events strictly and drops what it cannot read. A kind of its own is only
  for a card the fallback can stand in for in an older window. Guard: partly, the golden fixtures and
  `e2e/older-host.spec.ts`; choosing `other` is UNGUARDED.

### Errors

- `ProtocolError.code` is a closed set (`ProtocolErrorCode`, `packages/protocol/src/entities/errors.ts`). The screen
  branches on the code and only shows `message`, which is a sentence a person can read as it is. Never branch on the
  text. UNGUARDED.
- A coded error is built with `rpcError` (host) or `mockError` (mock). Guard: `guard/no-hand-coded-error`.
- `refused` is never retryable; `data.reason` is a short word and `message` the sentence. An older window reads a code
  it does not have as `internal` with the same message.
- An adapter's raw errors (SDK exceptions, exit codes) become this shape inside the host.

### Paths

- A project-relative path is POSIX (`/`) on the wire, on every host and OS. A native path (a project's folder) is the
  OS's own spelling, never taken apart and never normalized.
- The conversion happens at the host's edge only. `wireSegments`, `wireBaseName` and `wireJoin` (`@cc/protocol`) are
  the only place the separator is written; `osPathBaseName` is for native paths. Guard: `guard/no-hand-split`,
  `guard/ui-no-os`, `paths.test.ts`.

## The store

The schema's DDL is in one place, `packages/protocol/src/schema/schema.sql`; the steps are in
`packages/agent-host/src/dev-services/store/migrations/`.

1. **Expand.** A step may add tables, nullable or defaulted columns and indexes, or rewrite data into a form the
   previous build still reads. It declares `breaksOlderReaders: false`. Guard: `store-min-reader.test.ts` pins the
   list of breaking steps, so a new one is added there on purpose.
2. **Contract, one release later.** A step that drops or renames a table, column or index, or leaves data an older
   build cannot read or would lose, lands one release after the code stopped reading and writing it, and declares
   `breaksOlderReaders: true`. Dropping something an older `schema.sql` creates counts. Its issue is filed when the
   expand step merges, and that pull request names it under **Planned, not built**. Guard: the same pinned list.
   Between the last use and the drop lies a step, if only an empty one: its number is the `minReader` of the drop, and
   tells the builds that still use the thing from those that do not. UNGUARDED.
3. **A rename is both.** The expand build writes both forms and reads the old one. Only a build whose floor keeps out
   every build that writes the old form alone may read the new form first. UNGUARDED.
   The mini app names of step 86 are the exception: the triggers of step 87 copy a write under either name to the other,
   whichever build made it, so the code reads and writes the mini app names only. Guard: `store-step-86.test.ts`,
   `store-step-87.test.ts`. Step 94 ended that for the tables of runs and emptied the old ones, which no build that may
   open the store reads. Guard: `store-step-94.test.ts`. The key of a user-folder mini app's panel keeps `app:`, because a
   build at step 86 looks it up by that key when it makes the folder a project. Guard: `store-step-87.test.ts`.
   To a build at step 86 off is an empty "Used in" list: turning a mini app on there makes its own project the whole
   list. UNGUARDED.
   The folders `app-data`, `app-logs` and `app-versions` keep their old names until the contract step renames them.
   UNGUARDED.
4. **`minReader`.** A breaking step raises `min_reader_version` to its own version, or to the lower version it names
   when the builds from that version on already write everything it relies on. A host whose newest step is below the
   record refuses to start and changes nothing. Guard: `store-min-reader.test.ts`, `store-older-builds.test.ts`.
5. **A step that deletes a person's data is breaking**, even when every older build would still read what is left:
   `breaksOlderReaders: true` is what makes the copy before it ("Getting the copy back"). A step that must delete
   without breaking adds its own trigger to `MigrationStep` in the pull request that adds it. Guard: only the pinned
   list.
6. **One unit.** A step's statements, its `min_reader_version` raise and its `user_version` bump commit in one
   transaction; a new store's schema and all its steps commit in one. A `VACUUM` is queued for after the commit
   (`vacuumAfterStep`). A new step that reads, rewrites or re-indexes every message, or vacuums, is marked
   `heavy: true`. Guard: `store-migrations.test.ts`.
7. **A step a host swap once left for later runs after the newer steps.** An open that finds it in
   `app_settings.deferred_migrations` runs it then, so a new step must leave every older heavy or breaking step correct
   when it runs afterwards. Nothing adds to that list now. Guard: `store-migrations.test.ts`.
8. **The step number comes from your brief**, or ask the Assistant, which assigns them: the next integer after the
   last. Guard: pre-pr `store-step`; `store-min-reader.test.ts` checks the steps run from the oldest store with no gap.
9. **The oldest store is version 27** (`OLDEST_STORE`): a new store starts from it, and a store below it, or one with
   tables and no version, is refused before anything writes, with the build that still updates it named. Guard:
   `store-min-reader.test.ts`, `store-migrations.test.ts`.
10. A step that changes the schema regenerates [generated/schema.md](generated/schema.md) (`pnpm docs:schema`) in the
    same pull request. Guard: `schema-doc.test.ts`.

## Stored shapes

For every shape stored or exchanged between builds (JSON rows and columns, files in the data folder, lines between
processes):

1. **A field added:** an older reader ignores it and, where it writes the record back, keeps it.
2. **A field removed or not yet written:** a newer reader uses the default.
3. **A value this build cannot read** takes its default alone; the rest of the record still reads. A permission that
   cannot be read is a refusal, never a grant.
4. **A broken file or row** gets a clear message that names it: never a crash, never a setting reset without a word.

- Read stored JSON with the helpers in `packages/agent-host/src/kernel/json.ts`, and write a list back with
  `SettingsRecords.list`, which keeps the elements this build cannot read. Guard: `json.test.ts`,
  `store-unreadable-rows.test.ts`.
- **A new settings field goes at the top level of its record**, never inside a nested object: an older build writes a
  nested object back with only the fields it knows. Guard: `ui-preferences.test.ts`.
- **A theme or page file is read by every later build.** A name, an attribute or a variable the guide gives is not taken
  back or given another meaning without a way for the files that hold it, except while the guide says that this is new and
  may change. Settings name the file and nothing of what is in it. `themeDark`, `themeLight`, `textSize`, `bodyFont`,
  `codeFont`, `lineHeight` and the files in `<data>/themes/` stay as the last build before the files left them, so that
  build still shows them; this build writes none of the last five. Guard: `carried-looks.test.ts`.
- **A stored sidebar layout is read again by the window that draws it** (`readSidebarLayout`). One it cannot read gives the
  built-in sidebar and a line in Settings, Appearance, and stays stored, so a file with a word of a newer build works
  again there. A word of the format is never taken back or given another meaning: files hold it. Guard:
  `sidebar-layout.test.ts` for the words; their meaning UNGUARDED.
- A per-session `app_settings` key is `<name>:<sessionId>`, so the session's purge deletes it. Guard:
  `store-purge-settings.test.ts`.
- **A linked machine's install lives in `<data>/remote/`**, one folder per version, beside the store it serves. The
  launcher (`<data>/remote/bin/`, never `<data>/bin/`, which an npm install rewrites) never changes: it runs the version
  `current` names. `current` is replaced only by a rename, after `previous` was written; one installer runs at a time
  (`install.lock`). An update leaves the last release before it in `previous`, the rollback target, never a dev build,
  and leaves none when there was none. Guard: `machines/install.test.ts`, `machines/update-switch.test.ts`,
  `links/tunnel.test.ts`.

## Mini app manifests

- **The older names are still read**: `centralu.app.json`, the folder `.centralu/apps/`, `uses.apps`, and the
  `CENTRALU_APP_*` variables a mini app's server starts with. Where a mini app has both, the mini app name wins:
  `centralu.miniapp.json`, `.centralu/miniapps/`, `uses.miniapps`. A mini app that has to run on an older Centralu too keeps
  the older names. Guard: `manifest.test.ts`, `discovery.test.ts`, `miniapps/runtime/lifecycle.test.ts`.
- `manifestVersion` must be `1`; any other value is refused with "update Centralu". An unknown manifest field is a
  warning, so an older Centralu reads what it knows. A change of meaning goes through `manifestVersion`, never through
  a new field. Guard: `manifest.test.ts` checks the behavior; the policy is UNGUARDED.
- An unknown value of a closed word (`view.origin`, `_meta.ui.visibility`) is refused or fails closed, never read as
  the default. Guard: `manifest.test.ts` for `view.origin`; the rest UNGUARDED.

## Getting the copy back

Before the first breaking step of an open, the host copies the store beside it as `store.before-<step>.db` and keeps
it 14 days. It is the only copy a person has. Putting it back throws away everything done since the update, so only
the person does it, by hand. Guard: `store-copy.test.ts`, `store-copy-notice.test.ts`.

Take the copy with the lowest number above the store version of the build you go back to (that build says it when it
refuses a store: "this Centralu knows store versions up to …"). A wrong pick loses nothing: the other copies stay. Never
use a `store.before-<step>.db.partial` file: it is not whole.

1. Turn off Settings, Updates, "Automatic updates" on this computer, and on the computer it is linked from if it is
   a linked machine. Otherwise the older build updates itself and runs the step again.
2. Quit Centralu with "Quit completely", and run `centralu serve --stop` if `centralu serve` runs on this computer.
3. Install the Centralu you had before the update.
4. In the data folder (`~/.centralu`, or the folder `CC_DATA_DIR` names), move `store.db`, `store.db-wal` and
   `store.db-shm` somewhere else, and keep them until the old build has started. All three must go: SQLite applies a
   WAL it finds beside `store.db`.
5. Rename the copy you chose to `store.db`. Leave any other copy where it is.
6. Start Centralu. Turn "Automatic updates" back on only when you want the newer version again.

The copy holds nothing from after the update. Files outside the store (attachments, mini apps' data, worktrees) are not
copied and stay as they are.
