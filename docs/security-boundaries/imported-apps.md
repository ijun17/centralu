# Apps an earlier build imported

Centralu no longer imports apps, nor reviews the ones an earlier build imported from a folder, a zip or an https link
(owner, 12-07). A user-folder app is trusted because the person put it there, and an app an earlier build brought into
the user folder is one of them: it runs as the person's own, with no confirmation of its own (`imports.test.ts` "a
user-folder app an earlier build marked imported and not enabled now runs unasked (the accepted consequence of the
gate going)"). A project app follows its project's trust, as before.

- **The marks are left unread.** The earlier build kept them in `app-imports.json` (0600) in the data folder. This
  build neither reads, moves aside nor writes that file, so a damaged one holds no app; it waits for a later cleanup
  with the other data no part of this build reads ([stored-shapes.md](../stored-shapes.md#left)).
- **An older host may still hold one.** Its list says `unconfirmed` and carries `imported`; both stay in the protocol
  for it. A newer window shows the status and the older host's reason, with no way to review or enable the app there
  ([protocol.md](../protocol.md) §3.2).
- **What enabling covered is now the person's to judge.** The review showed what an imported app runs and what it may
  ask Centralu for before it first ran, and asked again when either changed. Without it, a user-folder app's `server`
  and `uses` are the person's like the rest of its folder.

An unreadable `app-secrets.json` is moved aside, and its values stay in the moved-aside copy. Only a file that does not
parse, or parses to the wrong shape, is moved aside; one that cannot be read at all (no permission, too many open
files, held by a scan on Windows) is left in place, reads as empty, and writes to it are refused until a read
succeeds, as they are while a damaged file cannot be moved. Temp files a crashed write left (they can hold values) are
removed at start when their writer's pid is gone or they are over a minute old (`private-json-file.ts`;
`private-json-file.test.ts`).
