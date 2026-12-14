# Repository configuration and project trust

## One gate: no session starts in an untrusted project (#2643)

No session of any tool starts or wakes in a project the person has not trusted. The check is one place,
`startFit` in `session-start.ts`, which every start and wake passes through: a new session, a wake or
resume, a handoff's successor, a session `sessions create_sub` starts in its caller's project or the
Assistant's `sessions create` in another, an app's agent, a worktree child, and the host's own restarts. It refuses in the trust
sentence (`ProjectRegistry.trustGate`, boundary "starting sessions"), before any process starts. The
Assistant, coordinators and user-folder app sessions belong to no project and are not gated. The `auto`
preset does not open this gate, nor any other trust gate: it waives approval cards, not the person's trust.

A project that loses trust stops its sessions: an idle one at once, a busy one when its turn ends
(`LaunchRecords.refreshLaunchSettings` restarts each, and the gate refuses the restart). A process kept from an
earlier build is restarted the same way even when its launch settings read unchanged. `sessions create` into an
untrusted project starts nothing. Text from an untrusted project's past sessions is marked
untrusted where another session reads it.

What stays for a session that lost trust: until its turn ends it still runs; it starts no session, and new mail to it is
refused ([mailbox-and-requests.md](mailbox-and-requests.md)), while what it already has stays. Presets carry no trust rule: a
new session runs under `auto` unless it names another, and a session the Assistant starts in a project under its
own preset. One trust rule outside the gate remains for
a linked machine: an `auto` caller's child there runs `auto` only in a project that machine trusts, because a
build from before this gate still starts sessions in an untrusted one. `launchRefusal`'s trust clause stays
because a session of no project launches as untrusted, and it keeps a tool that would read that folder's own
instruction files from running a user-folder app's agent. The Assistant and a coordinator, which read no settings
files, run on any tool (owner, #2712): one that cannot keep a folder's files out (OpenCode, Antigravity, Grok Build)
reads the Assistant's folder, which other sessions can write to. That is a risk the owner accepted (2026-12-09), not
a gap. What each reads there:
- OpenCode runs there with `OPENCODE_DISABLE_PROJECT_CONFIG=1`, as any session that reads no folder's files, which keeps
  the folder's config and rules out, but it still imports the plugins in that folder (#2592): code a worker writes there
  runs with the Assistant's rights.
- Antigravity reads the folder's own instruction files, and no flag or variable of its own is known to stop it, so a
  worker can plant instructions there that the Assistant follows; which files exactly was not measured in that folder.
  On macOS and Linux it also writes its `run_workflow` skill there, as `skills/system/run-workflow/SKILL.md`, at
  `session/new` (#2320).
- Grok Build runs there with `GROK_FOLDER_TRUST=1`, which keeps the folder's `AGENTS.md` and `.mcp.json` out (measured
  on 1.0.106); whether its hooks there stay out was not measured.

**Adding a project.** An existing folder added as a project starts untrusted and asks for trust on its card. A
new empty folder the Assistant makes with `create_project` in the default location (`~/Centralu/projects`, no `parent`)
is made and trusted at once, with no card: it holds nothing to run. Given a `parent`, the folder may sit inside
an untrusted project or repository whose files (its git config and hooks, an ancestor `CLAUDE.md`) a trusted
session there would read, so the card stays, under both presets (`cardFor`: `askHost` with no `action`); so it does when the
default location lies inside an untrusted project on this computer (a home folder added as a project). A linked machine's projects are not read from here, so
there the default location is taken as inside none: the one case left to that machine's person. A clone (`create_project` with `git`) holds someone else's files, so
it keeps its card and stays untrusted until the person trusts it.

Whatever a tool reads at launch is also kept out by trust, as below, so a project's files reach no session
until it is trusted, whichever check would fail first.

## What a session of a project reads

A project the user has not marked trusted cannot change how its sessions ask for approval
(#92). Claude sessions load only the user's own settings (`settingSources: ['user']`), so
the repository's `.claude/` settings, local settings, hooks, commands and `CLAUDE.md` do
not apply. Codex threads are started with the project's paths marked `untrusted` for that
thread only, and `project_doc_max_bytes = 0`. That keeps the repository's `.codex/config.toml`,
hooks, exec rules and `AGENTS.md` out, and it stops Codex from persisting the folder as
trusted in `~/.codex/config.toml` on first use. OpenCode, Antigravity and Grok Build are not counted
as keeping out a project's files, so they run in trusted projects only (`keepsRepoFilesOut: false`). Grok Build
left a project's `AGENTS.md` and `.mcp.json` out unless told to trust the folder (`GROK_FOLDER_TRUST=0`, passed
for a trusted project only; measured on 1.0.106). Every other session gets `GROK_FOLDER_TRUST=1`, which outranks
the host's environment and the person's `[folder_trust] enabled` (Grok's source); a folder the person trusted in
Grok itself stays trusted. In a trusted project, Grok 1.0.106 runs the tools of the project's `.mcp.json` servers
and the shell commands on its own allowlist (such as `touch`) without sending `session/request_permission`, under
the `ask` preset too, so Centralu shows no card for them: that is the vendor's behaviour, and trusting a project
grants it. The servers Centralu passes in `session/new` (its own bridge) do ask. Its hooks there were not measured. OpenCode's
`OPENCODE_DISABLE_PROJECT_CONFIG` keeps out its instructions and config, but it still imports the project's
plugins, running their code (1.19.4, #2592). The user's own settings in `~/.claude` and
`~/.codex` still decide under the `ask` preset. What a session reads follows from what the
session is, not from whether it carries Centralu's own tools (#152). Only the Assistant and
coordinators read no settings files, trusted or not: they belong to no project and work in a folder
other sessions can write to (in Claude, `settingSources: []`, which leaves out `~/.claude` too, except
the person's own `defaultMode`, carried under `ask` since #382; in Codex, their folder is marked
`untrusted` and `project_doc_max_bytes = 0`, while `~/.codex` still loads). Agents a session started (in its folder or a worktree) follow their project's trust like any worker
(decision 3).

The same switch decides whether the project's apps may run (M4 decision 3; [apps/trust-lifecycle-calls.md](../apps/trust-lifecycle-calls.md#trust)).
An untrusted project's apps are discovered and listed with the reason, but never started, never
attached to a session, and every call to them is refused.
Trust is re-read at every app call, not only when an app is attached (`runtime.ts` `call`,
`session-apps.ts`; tests "an app in an untrusted project never starts even when a request
arrives", "turning off trust immediately stops a running app", "a call after trust is lost is
blocked — checked again on every call, not only when it attached").
What this closed was measured with the real CLI (#152, `scripts/probe-project-trust.mts`, CLI
2.1.282): a committed `settings.json` allow rule was already ignored by the CLI; the holes were
`settings.local.json` allow rules and a project hook answering "allow", which turned the approval
card off even under `safe` (a preset before #2633 that set Claude's `default` mode whatever the person's settings).

What each planted file did, by the settings the session read (probe: a `.claude/` planted into a temporary folder standing in
for a checked-out repo, the session asked to run `touch`; CLI 2.1.282, SDK 0.3.263; the user's own settings untouched).
"Callback" is Centralu's approval card:

| Planted | `default` mode, all sources read (omitted) | `default` mode, `['user']` |
|---|---|---|
| `permissions.allow` in `settings.json` | callback called | callback called |
| `allow` in `settings.local.json` | **callback not called** | callback called |
| `PreToolUse` hook (allow) in `settings.json` | **callback not called**, the hook runs | callback called, the hook does not run |

Under `ask` with the person's own bypass in `~/.claude` the same hook leaves the callback uncalled in both columns: that is
theirs to set everywhere. Centralu does not override the person's `defaultMode` to force a card because the folder is
untrusted. A hook is itself an arbitrary command as well.

A planted `CLAUDE.md` or `.claude/commands` is read and listed when all sources are read, and neither when only `['user']` is, under any preset.

How projects get trust: a project registered now starts untrusted, and the sidebar asks once when
it is added, whether the person added it or allowed the Assistant's `add_project` card (#1220; the host names the
project in `projects_changed.added`). The exception is a new empty folder Centralu made itself (`projects.create` or `create_project`
without a Git source, here or on a linked machine, #655): only the person and Centralu wrote there, so it starts
trusted. A clone stays untrusted, because an agent can ask for any URL and the contents come from outside. The `trusted` column arrived untrusted by default (store v33); v35 then marked every
project that existed at that moment as trusted, once, so an update did not silently start ignoring
the `.claude/` settings of folders the user had chosen and worked in. v35 does not run again, so
trust turned off later stays off.

Limits:

- Trust is read when a session's tool process starts. A project that loses trust stops its sessions
  (a busy one at its turn's end, so that turn finishes under the settings it started with). Apps
  follow at once: a project that loses trust has its running apps stopped and detached immediately.
- Projects that existed before v35 were trusted without being asked.
- Codex still loads repository skills (`.codex/skills`, `.agents/skills`) in untrusted
  folders. They are instructions only; whatever they lead the model to do still passes approval.
- The Codex behaviour is verified from Codex source and the installed binary's strings, not
  by a logged-in run.

## Git before trust (#407)

A folder copied from somewhere (a zip, a shared drive) carries its own `.git/config` and
`.git/hooks`, and plain git reads run several of the programs named there. Measured against a
planted copy with git 2.54: `status` runs `core.fsmonitor`, the clean filter of each file whose stat
data no longer matches the index, and the `post-index-change` hook when it rewrites the index;
`check-ignore` and `ls-files` run `core.fsmonitor`; `diff` and `show` run textconv drivers and smudge
and clean filters; `log` and `show` run `gpg.program` on a signed commit when `log.showSignature`
is set; `worktree add` runs `post-checkout`, `reference-transaction` and smudge filters. The host
reads a project as soon as it is added (`projects.list` asks for its branch and change count), so
every one of these was reachable before the person answered the trust question.

**Before a project is trusted, no git read the host makes runs a program the repository chose.**
Every git the host starts goes through `runGit` (`dev-services/git-exec.ts`); the lint rule `guard/git-start`
(`tooling/eslint-guards.js`) fails if any other source starts git. A read for an untrusted project gets:

- `--no-optional-locks`, so the index is not rewritten and the folder is left as it was found;
- `-c core.hooksPath=<null device>` (`/dev/null`, or `\\.\nul` on Windows), under which no hook
  can exist;
- `-c core.fsmonitor=` (empty reads as off in every git; `false` is a boolean only from 2.36);
- `-c log.showSignature=false`, so no signature is verified and `gpg.program` never starts;
- for every filter driver git would see in that folder (listed first with
  `git config --get-regexp '^filter\.'` under the same flags, so `include.path` and `includeIf`
  resolve exactly as for the read), `clean`, `smudge` and `process` set to no command and
  `required` to false. The user's own drivers (Git LFS) are turned off too;
- `--no-textconv --no-ext-diff` on `diff`, `show` and `log`, and `--ignore-submodules=all` on
  `status` and `diff`: a submodule has its own config, whose drivers were not listed.

The listing is its own git process before each read.

Command-line configuration outranks every configuration file and is handed to the git processes
git starts itself, so an included file or a nested call cannot undo it. The reads this covers are
the change count and branch (`projects.list`, `projects.gitStatus`, the app broker's status),
`git.status`, `git.diff` (tracked and untracked), `git.log`, `git.commitDetail`, `git.branches`,
`git.ignoredEntries`, the `git.checkout` dry run, the file tree's `check-ignore`, file search's
`ls-files`, a project app's version history, and the worktree dirty check. A worktree session
cannot be started in an untrusted project at all: checking out runs the repository's filters and
hooks by design, turning them off would leave files they never converted (an LFS pointer, a
git-crypt blob) for the session to edit and commit back, and `--no-checkout` would leave an empty
folder. The manager refuses with the reason, and `gitWorktreeAdd` refuses too unless told the
project is trusted.

A new worktree forks from the project's trunk **as the remote has it** (#1484): `resolveForkBase` runs
one `git fetch` of the trunk, which reads the repository's network settings (`core.sshCommand`, a
credential helper, `core.gitProxy`, `url.*.insteadOf`), so it runs only in a trusted project, as
the checkout does, with a prompt-free environment (`cloneEnv`) and a 20-second bound. An untrusted
project forks from the local trunk ref and the start answer says it was not fetched. Test:
`git-worktree.test.ts` "an untrusted project is not fetched".

What a read still does before trust: it reads the repository's files, its configuration and any
file that configuration includes, and `core.excludesFile`. It does not start a pager (stdout is a
pipe) or an editor, and it does not touch the network, so `core.sshCommand` and
`credential.helper` are never read. `safe.directory` is left to git: git honours it only from the
user's own and the system configuration, and the host never sets it, so a folder owned by another
user is refused as it would be in a terminal.

A trusted project's reads run as plain git does (fsmonitor stays on for the checkout dry run and
the worktree dirty check, which can otherwise approach the 10-second limit on a large repository).
`git.log` runs locked for every project; the signature check it skips only printed into output
the parser never read. Tests: `git-untrusted.test.ts` runs each read against the planted copy and
requires no marker, with the same read for a trusted project as the control; `manager-projects.test.ts`
"runs none of the repository's programs before project trust, through every door that reads it".

Limits:

- **Writes the person asks for run as plain git does, trusted or not.** Stage runs clean filters;
  commit runs `pre-commit`, `commit-msg` and `post-commit` and may sign with `gpg.program`;
  switching branches runs `post-checkout` and smudge filters; push runs `pre-push`, credential
  helpers and `core.sshCommand`. Turning filters off would change what gets committed, so these
  are not locked; they happen only on the person's click.
- Before trust, status does not look inside submodules. The untrusted worktree dirty check counts
  each submodule as a change, so a removal asks first.
- Before trust, a file under a clean filter (Git LFS) whose stat data changed shows as modified,
  and diffs show raw content without textconv.
- A filter driver whose name contains `=` cannot be named in `-c`; the read is refused instead.
- The driver list is read just before the read. Something that changes `.git/config` in between
  is already running on the machine.
- The Windows null-device hooks path is covered by the Windows CI job running these tests; no
  person has run it on a Windows machine.
