# Reports

A report is HTML an agent wrote, `~/Centralu/reports/<YYYY-MM-DD>-<short-name>/index.html` (#2919). The person opens it in
the window; agent-written HTML is untrusted content, so it runs isolated: no access to the app, its ports, its credentials
or the host, and no network. The owner left the safety to us (2026-12-15); this file says how it holds.

**Served like an app's view in opaque mode, nothing new in the model.** The window asks `reports.frame` for an address and
gets one only for a parent on the WebSocket origin allowlist, as `apps.viewFrame` does ([app-views.md](app-views.md)). The
address is the host's loopback port behind the per-launch HTTP secret (under the keeper, the front door's port and the
keeper-derived secret), `/reports/<id>/?host=<origin>`. The route serves the app views' proxy page (`apps/proxy-page.ts`)
in opaque mode: the inner frame gets `sandbox="allow-scripts"` (no `allow-same-origin`, `allow-forms`, `allow-popups`,
`allow-modals` or `allow-top-navigation`) before it gets the file's text through `srcdoc`, so the report's origin is
`"null"`. Its policy is `buildViewCsp` with nothing declared: `default-src 'none'`, inline script and style, `data:` and
`blob:` for images, media, fonts and workers, `connect-src`, `frame-src`, `form-action` and `object-src` all `'none'`
(`reports.test.ts` "gives a frame address only to an allowed window origin, behind the secret, and serves the report
isolated"). What follows, as for an app view in opaque mode, measured there (`e2e/app-frame.spec.ts`): no fetch, XHR,
WebSocket or EventSource anywhere, the host's port and the internet included; no script, image or font from outside; no
storage or cookies; no parent or top window; no popups; no navigation of its own frame (the proxy page's `frame-src`). A
frame on a remote origin is refused every Tauri command ([desktop.md](desktop.md)); the desktop CSP is unchanged.

**The window never names a file to read.** It sends a report's id, the folder's name, checked against the name rule
(`isReportName`: a date, a dash and a short name of one folder; no separator, control character, device spelling, trailing
dot or space). The host joins it to its own folder, refuses a folder or an `index.html` that is a link (`lstat`), opens the
file with `O_NOFOLLOW` and reads it through that one descriptor, a regular file of at most 20 MiB, on every request, with no
cache (`report-files.ts`). A refused id gets the same 404 as a wrong address.

**A reply's link is checked as any file link.** `reports.resolve` reads nothing before `repliesName` finds the path in that
session's own replies, as `messages.resolveFile` does ([desktop.md](desktop.md) "Images a reply names"), and it answers only for
a path that resolves to this computer's reports folder; what it then shows is the host's own record of that folder, never the
path the reply wrote. Linking a report to a session is attribution, not a grant: a session that links another's report only
becomes its session if nothing linked it before, and only once the report exists; a link to a report that went away is
dropped the next time reports are listed, so a name reused later starts unlinked.

**What the host adds to a report's page.** The full view gets one script, appended before `</body>` and running with the
report's own privileges, so it posts nothing the report could not post itself (`report-scripts.ts`): the link relay posts an
`http(s)` or `mailto` link the person clicks to the window, as `{ centraluReport: { kind: 'link', href } }`, and keeps the
frame from following any link; the window asks before it opens one outside Centralu, as for an app view's link.

**A preview runs no script of the report** (owner, #2919: card previews run no script). A page asked for with `capture` gets a
policy of its own in front of the report, `script-src 'nonce-<fresh per request>'`, which every script of the report fails, its
`<script>` elements, `on…` attributes and `javascript:` links included; only the capture script carries the nonce. It draws
the page as laid out without script into a canvas (an SVG `foreignObject`) and posts a PNG, so a chart drawn by script shows
blank there until the person opens the report. The window hands the PNG to `reports.savePreview`, and the host keeps it only
when its header says PNG, 640×400, at most 1 MiB, for the report's current time, in `<data>/report-previews/`
(`isPreviewPng`; the bytes after the header are not checked, and the window shows it only as an image). A report can still
shape its own preview with what it lays out: it is only its own picture. The window shows previews as `data:` or `blob:`
images, which the desktop CSP already allows (`reports.test.ts` "adds the link relay to a report page, and for a preview runs
only the capture, under a policy no script of the report passes").

**Deleting.** The host names the folder (`reports.folder`, the same checks) and the window moves it with the shell's
`trash_path`, the door "Delete and trash folder" uses. No agent tool deletes a report: the person does it on screen, and the
Assistant with its own commands when the person asks (owner, 2026-12-15).

**A linked machine's report** (owner, #2919: the hub lists every connected machine's reports). The hub asks that machine for
the file over the link (`reports.document`, the same name rule, `O_NOFOLLOW` read and 20 MiB cap, on that machine) and serves
it from its own address in the same opaque page, so the frame runs with no more than one of the hub's own reports: no
access to the window, the host, either machine's ports or credentials, or the network. The machine is named by the
address's `machine` query, behind the same secret, and must be a linked machine of this hub. A linked machine's report is
never deleted or opened in a browser from the hub; its previews are kept on that machine. The hub checks the name before
it asks. The hub keeps a fetched file for 15 s without asking the machine again, so a machine unlinked in that time can
still have that one page served once more.

**Who may read a linked machine's report.** `reports.document` is an everyday method, so the limited credential (each
agent's process) can read any report on any linked machine through the hub, as it can read a linked session's messages
(`messages.load`). Listing every connected machine's reports (owner) brings this reach; it is written here so it is
known, and it is no wider than what the credential already reads of a linked machine.

Limits:

- **A report's script can stall the window.** Its frame is a cross-origin frame in the window's own engine. Measured with a
  frame busy for 4 s (the #2919 preview spike, run under the e2e lock): the parent page's longest gap between frames was
  4,009 ms in Playwright's WebKit 26.5 on macOS and 3,983 to 3,992 ms in Playwright's Chromium (which runs without site
  isolation). Not measured in the app's WKWebView or in WebView2, which isolates a cross-site frame in its own process by
  default. So a report that loops forever can freeze the window until it is reloaded, as an app view can. Scripts stay on in
  the full view (owner, 2026-12-15): reports often draw their charts with script. A preview runs none, so listing reports
  stalls nothing.
- **Agents' own commands still reach the folder.** A session can read, write or delete it with the person's permissions, as
  any of their files: what Centralu offers decides who deletes, not the file system.
- **The title is the agent's words.** It is shown as text, never as HTML.
- **Same-user races** remain as in [desktop.md](desktop.md) "Project files and native handoff": a folder along the path can
  be swapped between the checks and the open. On Windows `O_NOFOLLOW` does not exist (Node gives 0), so `index.html` itself
  can be swapped for a link there too. What is read is still a regular file under the cap, through one descriptor.
- **A hard link passes.** `index.html` hard-linked to another file of the person's is a regular file, so the report shows that
  file's text, isolated as any report. Only the same user can make one, and the frame has no network to send it anywhere.
