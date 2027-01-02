# Security rules

What Centralu keeps apart, as rules a change must keep. Each rule names its guard: the test or lint rule that fails
when the rule is broken. A test path is under `packages/agent-host/src/` unless it starts with `protocol/`
(`packages/protocol/src/`), `tooling/`, `e2e/` or `content-verify/` (`apps/desktop/`); keeper tests are in its
`server/tests.rs`; `guard/…` and `local/…` are lint rules. UNGUARDED means nothing fails, so the author and the review
must check it. What a rule leaves open is stated on the rule ("Left open"), and a risk the owner accepted is in
[security-known-gaps.md](security-known-gaps.md), with the date and the issue where it was decided; any other way
around a rule here is a bug. A change to these rules is reviewed at the deep tier.

## 1. Who is trusted

1. **Only the person answers.** A card, a trust change or a grant of reach is answered only by the person in a window
   that holds the host's token: never by a session, a mini app, a script or a linked machine, whatever its
   role. Guard: `transport/method-rights.test.ts` "never lets the limited credential answer the person's cards"; for
   sessions UNGUARDED (no tool answers a card).
2. **A process of the person's user is not the person.** An agent, a script it wrote, a mini app server or a dev page
   runs as the same user, so Centralu removes the path where full power is one request away and makes the rest visible.
   It is not a wall between processes of one user, and no rule may claim it is. Guard: UNGUARDED.
3. **Project trust is the person's decision about a repository's code.** Before trust no session of the project
   starts or wakes, its repository settings do not apply, its mini apps neither start nor attach, and no git runs in its
   folder. Left open: a worktree Centralu made while the project was trusted is still looked at, and removed, with git,
   so that what would be lost is said first and nothing is left behind. Guard: `sessions/manager-projects.test.ts`,
   `sessions/git-before-trust.test.ts`, `guard/git-start`, `guard/repo-programs`, `miniapps/reach/miniapp-access.test.ts`.
4. **A new project's trust follows where its files came from.** An existing folder and a clone start untrusted; only an
   empty folder Centralu made starts trusted. One known to
   be inside an untrusted project asks first, and so does one in a named parent where that is not known: on
   a network share while any project is untrusted, or on a linked machine that does not say.
   Guard: `sessions/create-project.test.ts`, `sessions/clone-project.test.ts`, `links/links-assistant.test.ts`.
   **A project keeps its trust in another folder the person chooses for it** (`projects.setFolder`), whether its old
   folder is still there or not, and also when the new one is inside an untrusted project: the choice is the person's
   word that this is the same code. So only the person in a window makes it (rule 1), and no session, mini app or script
   can. Guard: `rpc/whole-host.test.ts` "a project whose folder is gone" and
   "a project that gets another folder while its own is there",
   `transport/method-rights.test.ts` "never lets the limited credential choose a project's folder".
5. **Working without asking never opens a trust gate, the agent depth or the role table.**
   Guard: `sessions/auto-boundaries.test.ts`.
6. **A linked machine is the person's own device, and the less trusted side.** Starting work there needs no card, but a
   machine reaches this computer only through the reverse allowlist (mail and its mini apps). The link names the machine,
   never the call. Left open: the machine names which of its own sessions sent a mail, so a compromised machine can mail
   as any of its sessions, never as the person; a hub has full access to each machine, so it can send as the person
   there. Guard:
   `links/reverse-asks.test.ts`, `links/reverse-app-calls.test.ts`.
7. **Only the person in a window of this computer adds, changes, checks or removes an agent of their own**
   ([own-agents.md](own-agents.md)): its command runs with the person's rights, each time a session starts. No session,
   mini app, script, program or linked computer can, and the list always shows the whole command. Left open: what the
   command names is a file, and a program of the same user can change what that file holds without anyone being asked.
   Guard: `assembly.test.ts` "only a window of this computer".

## 2. Reach

1. **One role table decides what a session sees and may call.** What a role is shown is what it may call; every call
   on every path is checked against the table again, and no check is keyed on a tool's name or a session's kind.
   Guard: `tools/runner.test.ts`, `tools/roles.test.ts`.
2. **A name resolves only within the caller's view.** An id outside it answers as one that names nothing, and a name
   where an id goes runs nothing. Guard: `kernel/session-ref.test.ts`.
3. **A session acts only on what it started, and starts only in its own project.** Stop and archive reach the caller's
   own children; only the Assistant starts a session in another project; the agent depth binds every start.
   Left open: the Assistant's task text comes from its model, so text injected into its context can
   reach another project as a task. Guard: `sessions/start-agent.test.ts`, `sessions/levels.test.ts`.
4. **Agents work without asking.** Where the person's own settings of a tool still ask, Centralu raises no card. Claude Code
   and Codex are refused, and the conversation says why; the other tools are allowed that one action, and refused with a
   line where they offer no way to allow it once. Only a deny in those settings holds for every tool. Guard: `adapters/centralu-approvals.test.ts`,
   `adapters/claude/auto-question.test.ts`.
5. **Claude's own cross-session messaging stays closed.** Sessions reach each other only through
   Centralu's mailbox. Left open: the organization's managed Claude settings outrank Centralu's and can reopen it.
   Guard: `adapters/claude/cross-session.test.ts`.
6. **`moveChildren` trusts its caller.** A new path an agent can reach into it checks the caller's authority first.
   Guard: UNGUARDED.
7. **A schedule gives its maker no right they do not have when it runs.** Each run is an ordinary mail or start of its
   maker, checked again at that time: project trust, the agent depth and the session's reach. A note to itself in an
   untrusted project waits, as all its mail does. A mini app's tool is called as its maker calls it: an agent's through
   the session's own reach, the person's as a view's call. Over the wire only a
   window makes, changes or runs one; an agent ends only its own. Guard: `sessions/schedules.test.ts`,
   `sessions/schedules-apps.test.ts`,
   `mail/schedules.test.ts`, `tools/mail-schedule.test.ts`, `transport/method-rights.test.ts` "never lets the limited
   credential make, change or run a schedule".

## 3. What asks

1. **What cannot be undone, or widens what runs without the person, asks.** Deleting for good,
   trust either way, linking, installing or removing a machine, the agent depth, silencing approval notifications and
   turning Automatic updates on all wait for the person's card. Guard: `rpc/method-rights-doc.test.ts` "classifies
   every call made after a card as asks".
2. **Every RPC method declares its rights class, with no default.** A method added to the protocol fails a test until
   it is classified, and the generated table follows the declarations. Guard: `transport/method-rights.test.ts`,
   `rpc/method-rights-doc.test.ts`.
3. **A card shows what will run, and only that runs.** Names are quoted on one line, a call too long to show whole is
   refused, and after Allow the target is read again: one that changed while the card stood does not run.
   Guard: `host-requests.test.ts`, `protocol/plain-line.test.ts`.
4. **The Assistant reaches what the window does only through the same host checks.** A change that widens waits for a
   card naming exactly what changes, read again after Allow; one that narrows acts at once. Guard: `preferences/preferences-coverage.test.ts` (a new preference only); the rest UNGUARDED.

## 4. Credentials

1. **Only a Centralu window gets the token from the keeper.** The keeper judges the peer's executable by its exact
   path; every other process of the user that asks is told the host's state, never its port or a credential.
   The port itself is no secret: `host.lock` names it for the person's programs. Left open: a process of the user
   can start the app's executable, which opens a window the person sees, or replace the file at a path the keeper
   accepts; and any program of the user can run `centralu serve --window` for a full credential, on every OS
   (security-known-gaps.md §3.6). Guard: keeper tests
   `no_reply_carries_the_token_to_a_process_that_is_not_a_window`,
   `only_the_accepted_window_executable_gets_the_token`.
2. **A session's credential is attribution, not proof, and never grants more than the limited credential's rights.**
   A bridge credential reaches only its own session's tool channel. Guard: `transport/session-token.test.ts`,
   `transport/server.test.ts`, `adapters/codex/bridge-apps.test.ts`.
3. **No secret goes into a start environment or a file unless it has to.** A token is handed on stdin; the limited,
   session and bridge credentials are derived from it; a remote host's file holds verifiers and public keys, never a
   full credential. The key a hub links with is new for each connection line and only in its memory.
   Guard: keeper test `a_host_gets_the_token_on_stdin`, `lifecycle/start.test.ts`,
   `lifecycle/serve-credentials.test.ts`, `links/tunnel.test.ts`.
4. **A pairing that cannot be prevented is listed.** Every full credential a remote host holds shows on the hub's
   machine row with Revoke. An entry belongs to the hub whose id its label ends in, whatever name that computer has: a
   hub's next pairing ends its earlier ones. Guard: `lifecycle/serve-credentials.test.ts`, `tooling/launcher-keys.test.ts`.
5. **Another program's credential goes only where its program sends it.** It is sent to one fixed address, never
   logged, kept or moved into another program. UNGUARDED.
6. **A secret the person puts in a mail reply is in one file, on the computer its session runs on.** Only a full
   credential can write it, and only the person asks for its field. The value is in no mail, conversation, log or event;
   the mail holds its name and the file's place. The agent is told to have a command read the file, and never gets it as
   an `@` path, which a tool may read into the model by itself. A computer that is away is not sent one, nor the
   reply, and nothing of them waits for it. Each Send writes the file anew in the same place, so a linked computer knows a resend by its words;
   the host deletes it 24 hours after the last write, or at its next start. It deletes nothing else in that folder and
   follows no link. Left open: an agent can open the file against the
   instruction, any program of the same user can read it, and a backup can keep a copy (security-known-gaps.md §3.7). A
   mini app's permanent values stay in its own secrets. Guard: `dev-services/secret-files.test.ts`,
   `agent-host/src/rpc.test.ts`, `mail/delivery.test.ts`, `links/links-lifecycle.test.ts`, `rpc-client.test.ts`,
   `e2e/secret-host.spec.ts`.
7. **A tool's sign-in is the tool's own.** Centralu starts the tool's official sign-in and keeps nothing of it. An API
   key goes from the field to the tool on its stdin: only a full credential can send it, and it is in no file of
   Centralu, log, event, mail or command line. The address of a browser sign-in is opened by the host and told to no
   window; a page or code a window shows is one the tool gave, over https on that tool's own host;
   the hub checks the host again for a linked computer. Left open: whose sign-in its code belongs to
   (security-known-gaps.md §3.8). A sign-in that runs ends with the host. Guard: `adapters/core/sign-in.test.ts`, `adapters/codex/sign-in.test.ts`,
   `adapters/claude/sign-in.test.ts`, `adapters/grok/sign-in-command.test.ts`, `adapters/opencode/sign-in.test.ts`,
   `lifecycle/shutdown.test.ts`, `links/links-lifecycle.test.ts`, `links/router.test.ts`, `rpc-client.test.ts`.
8. **A program of the person's has a key of its own, with the limited credential's rights and no more.** Only the person
   allows or revokes one, in a window of this computer; a linked computer cannot. The host keeps the key's hash and
   shows the key once, in the answer to the window that asked. Its messages stand under the name the person gave, and
   Revoke closes its open connections at once. Left open: what it started goes on, and rule 2 of §1. Guard:
   `assembly.test.ts`, `transport/method-rights.test.ts`, `lifecycle/host-process-start.test.ts`.

### Local transport

- **The host listens on loopback, behind a token; a hub and a linked host prove themselves to each other by signature.**
  A browser also needs an allowed `Origin`, and `Origin: null` is refused. The two public keys cross over ssh with the
  connection line. A hub says hello only to a host that signed under the line's key, and its own signature is good for
  that one socket. Guard: `transport/server.test.ts`,
  `transport/link-proof.test.ts`, `links/remote-client.test.ts`.
- **A socket cannot hold the host's memory or a slot without end.** Before its hello it may send one small frame, in
  limited time, with a limited number waiting at once. Guard: `transport/server.test.ts`.
- **A browser tab gets the window's rights only from the window.** The window asks for a code that works once, within five
  minutes, and only together with a key the page makes; the code alone, or with another key, opens nothing. A session, a
  script and a linked machine get no code. Left open: security-known-gaps.md §4.1 to §4.3. Guard:
  `transport/window-tabs.test.ts`, `transport/server.test.ts`, `transport/limited-token.test.ts`, `tooling/dev-tab.test.ts`.
- **A loopback port is not per user.** Any user of the machine can reach it, so a served page carries no credential,
  and the dev tab is for a single-user machine only. Guard: UNGUARDED.

## 5. Untrusted text

1. **What a session, a mini app or a script wrote is data, never the person's instruction.** It reaches a model quoted
   under Centralu's own header naming its kind of author; the person's words reach a session only through the window.
   In mail, only the person's has text below its quote: the closing lines that name the files they attached
   and the secrets they gave. Guard: `mail/mailbox.test.ts`, `tools/app-messages.test.ts`, `tools/mail-kinds.test.ts`,
   `links/linked-person-mail.test.ts`.
2. **Who wrote each line travels with it, and no text can forge a mark.** Every later line of a message is indented
   or quoted, and a name is shown on one line through the strict name rule. Guard: `sessions/transcript-view.test.ts`,
   `sessions/assistant/assistant-seat.test.ts`, `guard/display-name`.
3. **A worker's report to a directing session is Centralu's words.** The receiver's model reads how the work ended;
   the worker's own text is shown only where `sessions read` would show it, quoted. Guard: UNGUARDED.
4. **Full tool output stays in the store.** Readers, events and the search index get the card, so one session's tool
   output never reaches another's prompt. Guard: `sessions/manager-messages.test.ts`,
   `dev-services/store-tool-record.test.ts`.
5. **A mini app's text enters a conversation only as the mini app's.** A view's message is sent only after the person
   presses Send, and only to its own conversation or the one the person picks. Left open: an agent a mini app starts
   works from the mini app's text, which may carry what the mini app pulled in from outside, and a view's call is the
   mini app's own code, not proof of the person's gesture (security-known-gaps.md §1.4). Guard:
   `miniapps/views/inline-views.test.ts`, `sessions/app-mail.test.ts`.
6. **Data from outside the process is checked, never asserted.** A zod schema or a narrowing guard, never `as T`.
   Guard: type-aware lint, `guard/type-assertions`, `tooling/type-aware-lint.test.ts`.
7. **Only words the person typed are the person's.** Only they carry `origin: human` or are stored as theirs; a script,
   a mini app, mail and Centralu's own notes never are. A continue or a retry goes through Centralu's channel
   (`deliverMail`), and nothing the person wrote is sent again. What a mini app adds to the person's message goes beside
   it as a quiet input of Centralu's channel; in a tool without quiet input the joined text is not stamped. Guard:
   `adapters/claude/human-origin.test.ts`, `sessions/miniapp-hooks.test.ts`; the other tools UNGUARDED.
8. **A sidebar layout file is a drawing, never code.** One reader turns it into a list of known elements and a style
   sheet of known words, in the host before it is stored and in the window before it is drawn; the file's own text is
   never put into the page. It has no script, address or image, its style reaches only the sidebar's own elements, and it
   is stored without its comments. It can hide a session; the Inbox and notifications do not depend on it. Guard:
   `sidebar-layout.test.ts`, `e2e/sidebar-layout.spec.ts`.
9. **A theme or page is a list of styles, never code.** `readPage` takes only `<style>`, `<title>` and the color scheme
   out of the file, in the host and in the window; the rest is left out, and the file's own text is never put into the
   document. What a style may load is bound by the desktop CSP. A page is a file in `<data>/pages/`.
   A linked computer's events about its pages are dropped. Guard:
   `packages/protocol/src/theme.test.ts`, `tooling/desktop-csp.test.ts`, `preferences/pages.test.ts`,
   `links/links-lifecycle.test.ts`.

## 6. Mini apps

1. **Every mini app call goes through one path, which checks trust and visibility at each call.**
   A view reaches only `app` tools, an agent only `model` tools, and a refused call never reaches the mini app. Hiding a
   tool from a list is not refusing it: the call path checks visibility both ways.
   Guard: `miniapps/broker/mediation.test.ts`; the single path itself UNGUARDED.
2. **An untrusted project's mini apps run nowhere.** They start nowhere and attach to no session, and
   trust is read again at every call. What one added to a session's start is not given at a launch once its
   project is untrusted. Guard: `miniapps/reach/miniapp-access.test.ts`, `sessions/app-access-manager.test.ts`,
   `sessions/miniapp-hooks.test.ts`, `sessions/miniapp-hooks-host.test.ts`.
3. **What a mini app declares in `uses` is the consent.** An undeclared request never runs. Guard: `miniapps/rules/capabilities.test.ts`, `sessions/app-capabilities.test.ts`.
4. **What a mini app does with its caller's rights (`run_agent`, `call_app`) must cite a live run of the same mini app on the
   same pipe.** Reading and the mini app's own acts need no run. Guard: `miniapps/broker/mediation.test.ts`,
   `miniapps/broker/broker-records.test.ts`.
5. **A mini app gets its declared secrets and nothing of the host's environment.** A secret's value appears in no log,
   record, list, event or answer, only its name. Guard: `miniapps/runtime/lifecycle.test.ts`, `app-secrets.test.ts`,
   `miniapps/process/redactor.test.ts`.
6. **A view runs sandboxed, at an address that opens that view and nothing else, under a policy it can only tighten.**
   A mini app with an origin of its own is loaded inside that page from its own port, where the same holds. Its instance
   fixes its mini app, and a declared host of this machine is dropped. Guard: `e2e/app-frame.spec.ts`,
   `miniapps/views/view-host.test.ts`, `miniapps/views/csp.test.ts`, `transport/server.test.ts`.
7. **Our desktop commands answer only the main window on a local origin, and mini app content is never served from one.**
   No capability is `remote`. Guard: `tooling/desktop-permissions.test.ts`, `tooling/desktop-csp.test.ts`; serving
   from a local origin UNGUARDED.
8. **A report is shown as an opaque view with nothing declared.** It is named by its folder, reads no network, and only
   the person or the Assistant deletes it. The host reads its `index.html` and puts into the page the image files of
   that folder its `<img src>` name: regular files only, never through a link, and nothing outside the folder. Each
   page has an address of its own, which opens that page and nothing else, and its frame
   can show no other. The page that prints a report, opened in the default browser, isolates it the same way and lets it
   show dialogs besides, since the report itself asks to print. Guard: `reports/reports.test.ts`,
   `miniapps/views/opaque-page.test.ts`, `miniapps/views/print-page.test.ts`, `transport/server.test.ts`,
   `e2e/reports.spec.ts`, `e2e/report-print.spec.ts`.
9. **Nothing sends a mini app's error bundles to an agent by itself**: an agent could break and fix a mini app in a loop
   behind the person's back. Guard: UNGUARDED.
10. **A linked machine's view is served on the hub's own door, at an address the hub gives, and one call reaches one
    machine.** The hub builds the view's policy itself from the machine's raw resource; a call naming two machines, or
    a machine and the hub, is refused. Guard: `miniapps/linked/linked-views.test.ts`, `links/router.test.ts`.
11. **A session a mini app starts reaches that mini app's tools and no other's**, and so does every session it asks for on
    the same machine and the one such a session is handed off to. Guard: `sessions/miniapp-agent-tools.test.ts`.
12. **A project's sessions call its mini apps, and a root mini app is called from everywhere.** A notice goes to an address the
    calling session gave, so it belongs to calling. Guard: `miniapps/rules/reach.test.ts`.
13. **Trust lets a mini app run; its "Used in" list is the door for pushing into a project and for reading it.** An empty
    list only closes that door; its switch turns the mini app off. Guard: `miniapps/used-in/used-in.test.ts`, `sessions/miniapp-hooks-host.test.ts`.
14. **A hook fails open.** A mini app that is late, broken or gone is gone on without, also when it would have refused a
    start; a refusal counts only for a start an agent asked for. A late start text is mailed only while the mini app
    is trusted, on and listed for the project. Only the host calls a hook tool, and what comes back
    is cut and labeled as information. Guard: `miniapps/hooks/fire.test.ts`, `sessions/miniapp-hooks-host.test.ts`,
    `sessions/miniapp-late-texts.test.ts`.

## 7. Containment

1. **A file path is checked against the canonical root, and a link is resolved before it is followed.** A path that
   leaves the root, or leads to a network share, is refused unread. Whether a path is inside a folder is decided in
   `os/rules.ts` alone. These checks are not filesystem isolation.
   Guard: `dev-services/path-guard.test.ts`, `dev-services/path-guard-share.test.ts`,
   `dev-services/fs-read-identity.test.ts`, `os/rules.test.ts`, `guard/one-path-rule`.
2. **A path from a reply is read only if that session's replies wrote it, and only on this machine.** The card of a
   report is also given for a link in a mail that session sent. Guard: `sessions/message-image.test.ts`,
   `reports/reports.test.ts`, `mail/sent.test.ts`.
   `messages.image` also reads the files the person attached: only those in the named session's own attachments folder,
   by their name there, and for an archived session until it is deleted from the archive. Guard:
   `sessions/message-image-rpc.test.ts`.
3. **Nothing a repository wrote goes to an OS opener.** Local files are revealed, never opened, and the one command
   that opens a file takes only a report's page. Guard: `report_page_tests` in the desktop shell; the rest UNGUARDED.
4. **A program is started by its absolute path, never by a bare name in a project folder.** Guard:
   `tool-launch.test.ts`, `os.test.ts`.
5. **The data folder is its owner's only.** Guard: `data-dir.test.ts`.
6. **The OS is touched only in the OS layer, and only processes Centralu started are signalled.** Guard:
   `local/os-imports`, `local/platform-checks`, `tooling/launcher-serve-detach.test.ts`.
7. **Only signed content runs from outside the app bundle.** The verifier trusts only the compiled-in keys, and a
   release build cannot carry the test key. Guard: `content-verify/tests/in_place.rs`, `tooling/shell-bundle.test.ts`,
   `tooling/keeper-executable.test.ts`, `tooling/shell-release-workflow.test.ts`.
8. **The macOS shell only verifies, copies and spawns.** It has no UI, network or settings; it never runs content of a
   lower version unless asked for a rollback, a newer installed shell is never replaced by an older one, and an
   unpinned shell is never installed or opened. Guard: `content-verify/tests/version.rs`, the desktop shell's
   `shell/install/tests.rs` and `shell/tests.rs`; the shell's narrow job UNGUARDED.

## 8. Honest limits

1. **No mini app server and no agent is sandboxed.** Trust is a decision about code; what trusted code does with the
   person's rights is not confined. Left open: an administrator's ssh login on Windows runs a linked machine's host
   and its agents elevated; Centralu says so on the machine's row and does not refuse it. Guard: UNGUARDED.
2. **A frame says where text came from; it does not make the text safe to obey.** The authorization is the role
   table and the cards, never the wording. Guard: UNGUARDED.
3. **Git in a trusted project runs as plain git does.** The hooks, filters and other programs its repository names run
   with it. Guard: `guard/repo-programs`, whose exceptions in `tooling/guard-exceptions.js` name each place that starts
   git without asking for trust.
4. **A rule states what it leaves open.** A residual is a short "Left open" clause on its rule; one the owner accepted
   goes into [security-known-gaps.md](security-known-gaps.md) with its date and issue in the same pull request. A
   claim says what it was checked against. Guard: UNGUARDED.
