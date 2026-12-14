# Reports: what their RPC methods do

Declared in `packages/agent-host/src/apps/rpc.ts`, beside the app views it is shown like ([README.md](README.md): what these files add to the declarations).
What a report is: [domain-model.md](../domain-model.md) §1 "Report"; how it is shown isolated:
[security-boundaries/reports.md](../security-boundaries/reports.md) (#2919).

## reports

- `reports.list {}` answers every report in this computer's `~/Centralu/reports` (`%USERPROFILE%\Centralu\reports` on Windows),
  newest first: each direct folder named `<YYYY-MM-DD>-<short-name>` (`isReportName`) holding a regular `index.html`, neither a
  link. `ReportEntry { id, title, modifiedAt, path, sessionId, projectId }`: `id` is the folder's name, `title` the file's
  `<title>` (else its first `<h1>`, else the short name in words, at most 200 characters), `modifiedAt` the file's time,
  `path` the folder. `sessionId` and `projectId` come from the session whose reply first linked the report
  (`report_links`, written when a reply's text is stored, `Reports.noteReply`, for a report that exists then; dropped once the
  report is gone); `sessionId` is null once that session is
  archived or deleted, `projectId` stays. A report the Assistant linked first has its session and no project, so its card shows only its age; once the
  linking session is archived, its card keeps the project and loses "Go to the session". Both default to null for a host that
  sends neither. The host watches the folder,
  and the nearest folder above it that exists for that folder's own name only, so it notices the folder made, deleted and
  made again, and lets go of a watcher whose folder went at once (a deleted folder's watcher fires without end on Windows) (armed by the first
  list) and sends `reports_changed` once a burst of changes
  settles (300 ms); the window lists again.
- `reports.resolve { sessionId, path }` answers the report a reply's link names, or null. Only a path the session's own replies
  wrote (`repliesName`, as `messages.resolveFile`) and that resolves, against the session's folder, `~` or as a `file:` URL, to
  `<reports folder>/<id>/index.html` of this computer. Answering it links the report to that session when nothing linked it
  yet (a reply stored before this build). A linked machine's session answers null on the hub (`noRemote`) until linked machines'
  reports are listed (#2919 PR 7).
- `reports.frame { id, hostOrigin }` answers the address of the report's isolated page,
  `http://127.0.0.1:<port>/<secret>/reports/<id>/?host=<origin>`, only for a window origin on the allowlist; `url` null with
  `refused: 'gone'` when the report is not there, `'too_large'` when it is over 20 MiB. The page is the app views' proxy page in opaque mode, built from the file
  when it is fetched (at most 20 MiB; over that, or gone by then, the same 404 as a wrong address), with a link relay
  added: an `http(s)` or `mailto` link the person clicks is posted to the window, and the frame follows no link itself.
- `reports.frame { capture: true }` serves the page with only the capture script, under a policy no script of the report
  passes (a preview runs no script of the report); it posts a 640×400 PNG of the report to the window, which keeps it with `reports.savePreview { id, modifiedAt, png }` (base64; `saved: false` for
  anything but a PNG of that size up to 1 MiB, or a report whose time has moved on). `reports.preview { id }` answers it
  while the report is unchanged, else `png: null`; a report that goes takes its preview with it at the next list.
- `reports.folder { id }` answers the report's folder for the window to move to the Trash with the shell's `trash_path`, or
  "This report is gone". The host never deletes a report itself.

An older host answers each method "Unknown method", which the window handles as no reports; an older window never calls
them and drops `reports_changed`.
