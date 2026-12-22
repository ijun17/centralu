export const EXCEPTIONS = {
  'no-sleeps': {
    'e2e/app-change-loop.spec.ts': 3,
    'e2e/archive.spec.ts': 2,
    'e2e/build-loop.spec.ts': 1,
    'e2e/chat-fold.spec.ts': 1,
    'e2e/control-conversation-scroll.spec.ts': 1,
    'e2e/control-evidence-files.spec.ts': 2,
    'e2e/control-questions.spec.ts': 1,
    'e2e/control-session-lifecycle.spec.ts': 1,
    'e2e/control-terminal-usage.spec.ts': 1,
    'e2e/desktop-dialog-layers.spec.ts': 1,
    'e2e/fixtures/linked-hosts-scenarios.ts': 1,
    'e2e/fixtures/linked-hosts-ui-scenarios.ts': 3,
    'e2e/fixtures/ssh-hosts.ts': 1,
    'e2e/fixtures/theme.ts': 2,
    'e2e/fixtures/typography.ts': 2,
    'e2e/fixtures/usage-not-reported.ts': 1,
    'e2e/inbox-mail.spec.ts': 1,
    'e2e/inline-confirm.spec.ts': 1,
    'e2e/notifications-windows.spec.ts': 1,
    'e2e/panel-commands.spec.ts': 3,
    'e2e/panel-history-diff.spec.ts': 2,
    'e2e/public-apps.spec.ts': 1,
    'e2e/session-start.spec.ts': 1,
    'e2e/style-snapshot.spec.ts': 1,
    'packages/agent-host/src/adapters/antigravity/browser.test.ts': 2,
    'packages/agent-host/src/adapters/antigravity/setup.test.ts': 1,
    'packages/agent-host/src/adapters/claude/background-tasks.test.ts': 1,
    'packages/agent-host/src/adapters/claude/human-origin.test.ts': 1,
    'packages/agent-host/src/adapters/claude/idle-exit.test.ts': 1,
    'packages/agent-host/src/adapters/claude/index.test.ts': 1,
    'packages/agent-host/src/adapters/claude/interrupt.test.ts': 3,
    'packages/agent-host/src/adapters/claude/local-spawn.test.ts': 2,
    'packages/agent-host/src/adapters/claude/mail-input.test.ts': 1,
    'packages/agent-host/src/adapters/claude/mail-results.test.ts': 1,
    'packages/agent-host/src/adapters/claude/project-trust.test.ts': 1,
    'packages/agent-host/src/adapters/claude/subagent.test.ts': 1,
    'packages/agent-host/src/adapters/claude/turn-start.test.ts': 1,
    'packages/agent-host/src/adapters/claude/windows-start.test.ts': 1,
    'packages/agent-host/src/adapters/codex/client.test.ts': 1,
    'packages/agent-host/src/adapters/core/ledger.test.ts': 2,
    'packages/agent-host/src/adapters/fake-agent-cli.test-helpers.ts': 1,
    'packages/agent-host/src/adapters/local-process-sweep.test.ts': 1,
    'packages/agent-host/src/adapters/local-process.test.ts': 2,
    'packages/agent-host/src/app-views.test.ts': 3,
    'packages/agent-host/src/apps/external/app-process-sweep.test.ts': 2,
    'packages/agent-host/src/apps/external/app-process.test.ts': 1,
    'packages/agent-host/src/apps/external/app-template.test.ts': 2,
    'packages/agent-host/src/apps/external/busy.test.ts': 2,
    'packages/agent-host/src/apps/external/check.test.ts': 1,
    'packages/agent-host/src/apps/external/reload.test.ts': 2,
    'packages/agent-host/src/apps/inline-views.test.ts': 1,
    'packages/agent-host/src/dev-services/git-exec.test.ts': 1,
    'packages/agent-host/src/dev-services/process-tree.test-helpers.ts': 1,
    'packages/agent-host/src/drain.test.ts': 2,
    'packages/agent-host/src/lifecycle/host-process.test-helpers.ts': 1,
    'packages/agent-host/src/lifecycle/system-end.test.ts': 1,
    'packages/agent-host/src/links/auto-reconnect.test.ts': 2,
    'packages/agent-host/src/links/links-credentials.test.ts': 5,
    'packages/agent-host/src/links/links-host-start.test.ts': 1,
    'packages/agent-host/src/links/links-update.test.ts': 8,
    'packages/agent-host/src/links/remote-client.test.ts': 3,
    'packages/agent-host/src/machines/hub-auto.test.ts': 1,
    'packages/agent-host/src/machines/ssh-config.test.ts': 1,
    'packages/agent-host/src/os/kill-tree.test.ts': 3,
    'packages/agent-host/src/os/real.test.ts': 1,
    'packages/agent-host/src/preferences/themes.test.ts': 1,
    'packages/agent-host/src/process.test-helpers.ts': 1,
    'packages/agent-host/src/project-settings-events.test.ts': 3,
    'packages/agent-host/src/rpc.test.ts': 1,
    'packages/agent-host/src/sessions/background-tasks-swap.test.ts': 1,
    'packages/agent-host/src/sessions/handoff/handoff-children.test.ts': 1,
    'packages/agent-host/src/sessions/interruptions.test.ts': 5,
    'packages/agent-host/src/sessions/long-calls.test.ts': 1,
    'packages/agent-host/src/sessions/machine-commands.test.ts': 1,
    'packages/agent-host/src/sessions/manager-resume.test.ts': 1,
    'packages/agent-host/src/sessions/mcp-apps.test.ts': 1,
    'packages/agent-host/src/sessions/remote/linked-sessions.test.ts': 5,
    'packages/agent-host/src/sessions/session-lifecycle.test.ts': 1,
    'packages/agent-host/src/sessions/setting-files.test.ts': 1,
    'packages/agent-host/src/sessions/sleep.test.ts': 2,
    'packages/agent-host/src/sessions/start-agent.test.ts': 2,
    'packages/agent-host/src/terminal/strays.test.ts': 1,
    'packages/agent-host/src/terminal/terminal.test.ts': 1,
    'packages/agent-host/src/timing.test.ts': 5,
    'packages/agent-host/src/updates/update-apply.test.ts': 1,
    'packages/agent-host/src/updates/updates.test.ts': 1,
    'packages/platform/src/platform.contract.test.ts': 2,
    'packages/ui/src/app/ErrorBoundary.test.ts': 1,
    'packages/ui/src/store/store-connection.test.ts': 1,
    'packages/ui/src/store/store-handoff.test.ts': 2,
    'packages/ui/src/store/store-history.test.ts': 1,
    'packages/ui/src/store/store-projects.test.ts': 1,
    'packages/ui/src/store/store-sessions.test.ts': 2,
    'tooling/e2e-lock.test.ts': 1,
    'tooling/e2e-web-server.test.ts': 2,
    'tooling/host-process.test-helpers.ts': 1,
    'tooling/launcher-serve-run.test.ts': 1,
    'tooling/launcher-serve.test.ts': 1,
    'tooling/pre-pr.test.ts': 3,
    'tooling/project-board-code-age.test.ts': 1,
    'tooling/project-board-pre-pr.test.ts': 1,
    'tooling/project-board-queue.test.ts': 1,
    'tooling/project-board-release-approve.test.ts': 2,
    'tooling/rpc-recovery.test.ts': 1,
    'tooling/stop-leftover-apt.test.ts': 1,
  },
  'one-test-host': {
    'packages/agent-host/src/links/linked-pair.test-helpers.ts': { counts: { links: 1 }, reason: 'The linked pair itself: the one place tests build Links' },
    'e2e/fixtures/linked-host-main.ts': { counts: { links: 1 }, reason: 'The entry of a host process of its own that the linked-hosts scenarios start, with a tunnel of theirs' },
    'packages/agent-host/src/lifecycle/host-process.test-helpers.ts': { counts: { process: 1 }, reason: 'refusedHost, for the hosts that must refuse to start, read by their exit code: the starter waits for one that is ready' },
    'packages/agent-host/src/dev-services/instance-lock.test.ts': { counts: { process: 1 }, reason: 'A host that must refuse to start, read by its exit code: the starter waits for one that is ready' },
    'packages/agent-host/src/dev-services/store-min-reader.test.ts': { counts: { process: 1 }, reason: 'A host that must refuse to start, read by its exit code: the starter waits for one that is ready' },
  },
  'no-hand-split': {
    'packages/protocol/src/paths.ts': {
      reason: 'The one file allowed to write the separator down, because writing it down is its subject: every other file asks it (wireSegments, wireBaseName, wireJoin)',
    },
  },
  'git-start': {
    'packages/agent-host/src/dev-services/git-exec.ts': {
      reason: 'The one place that starts git (runGit): every other file goes through it, so a new call is locked before trust by default (#407)',
    },
    'packages/agent-host/src/machines/remote-install.mjs': {
      reason: "Runs on another machine, on its own Node, and imports nothing of the host: a dev build there checks the maintainer's working copy with the git on that machine's PATH (#1036, devBuild)",
    },
  },
  'agent-start': {
    'packages/agent-host/src/sessions/session-start.ts': {
      count: 1,
      reason: 'startFit, which bringUp calls for a new session and for a wake: the one place that starts an agent process (#2953)',
    },
  },
  'one-path-rule': {
    '.centralu/apps/project-board/queue-conflict.mjs': {
      count: 1,
      reason: "The board app runs from its own folder and imports nothing of the repository's: it keeps the one line relativeInside is",
    },
  },
  'repo-programs': {
    'packages/agent-host/src/dev-services/git-write.ts': {
      count: 1,
      reason: 'A write the person asks for runs hooks and filters as plain git does, trusted or not, a limit docs/security.md §8.3 states',
    },
    'packages/agent-host/src/projects/project-clone.ts': {
      count: 1,
      reason: 'A clone: the repository has no configuration or hooks of its own yet',
    },
  },
  'no-hand-coded-error': {
    'packages/agent-host/src/kernel/rpc-error.ts': {
      reason: 'rpcError builds the host\'s coded errors: the one place that assembles one (#850)',
    },
    'packages/platform/src/mock/mock-error.ts': {
      reason: 'mockError builds the mock\'s coded errors, typed by the protocol: the one place that assembles one (#850 item 14)',
    },
  },
  'purge-callers': {
    'packages/agent-host/src/sessions/archive/rpc.ts': {
      counts: { 'archive.trash.emptyTrash': 1, 'archive.purgeSession': 1, 'archive.trash.purgeTrashedRuns': 1 },
      reason: 'The RPC handlers: only the person deletes for good, and only through the RPC (#204)',
    },
    'packages/agent-host/src/sessions/archive/index.ts': {
      counts: { 'trash.purgeSession': 1 },
      reason: "The archive's front door: its port's purgeSession is this one, whose callers are counted where they call it",
    },
    'packages/agent-host/src/sessions/archive/session-trash.ts': {
      counts: { 'this.purge.purgeSession': 1, 'this.purge.emptyTrash': 1, 'this.host.store.keptRuns.purgeKeptRuns': 1 },
      reason: "The session archive's own methods hand deleting sessions for good to SessionPurge (session-purge.ts), whose callers are counted here, and an app's kept runs to the store",
    },
    'packages/agent-host/src/sessions/archive/session-purge.ts': {
      counts: { 'this.host.store.trash.purgeSession': 1, 'this.purgeSession': 1 },
      reason: 'emptyTrash purges one by one; purgeSession removes the rows through the store',
    },
    'packages/agent-host/src/sessions/session-start.ts': {
      counts: { 'this.host.store.trash.purgeSession': 1 },
      reason: 'A start that fails after its row was stored takes the row back: no window heard of that session, and it holds no conversation (#2953)',
    },
  },
  'subagent-purge-callers': {
    'packages/agent-host/src/sessions/archive/rpc.ts': {
      counts: { 'archive.trash.purgeSubagentSteps': 1 },
      reason: 'The RPC handler: only the person deletes subagent steps for good, and only through the RPC (#204)',
    },
    'packages/agent-host/src/sessions/archive/session-trash.ts': {
      counts: { 'this.host.store.subagentSteps.purge': 1 },
      reason: 'The session archive removes the steps through the store',
    },
  },
  'rpc-declarations': {
    'packages/agent-host/src/host-request-targets.ts': {
      count: 7,
      reason: "`EFFECTS`: the sentence a delete's card says, by method; none of them handles the call",
    },
  },
  'ui-type-scale': {
    'packages/ui/src/features/viewer/CodeViewer.tsx': {
      counts: { 'leading-[18px]': 1 },
      reason: "The virtual list's row height: a line height the list's arithmetic depends on",
    },
    'packages/ui/src/features/git/DiffView.tsx': {
      counts: { 'leading-[1.5]': 1 },
      reason: "The diff's virtual list's ~17px rows depend on it",
    },
  },
  'ui-radius-scale': {
    'packages/ui/src/features/session/SessionView.tsx': {
      count: 1,
      reason: "the folded composer inside the pane's 1px border: the panel corner less the border, a calc on the token",
    },
    'packages/ui/src/features/pinned-app/PinnedApps.tsx': {
      count: 1,
      reason: 'the same folded composer under a pinned app: the panel corner less the border, a calc on the token',
    },
    'apps/web/src/harness/shell-banner.tsx': {
      count: 1,
      reason: "the browser harness draws macOS's traffic lights as circles; not a screen of the app",
    },
  },
  'hand-made-looks': {
    'packages/ui/src/app/WindowControls.tsx': {
      counts: { button: 3 },
      reason: "the window's own minimize, maximize and close, drawn as the system draws them",
    },
    'packages/ui/src/app/App.tsx': {
      counts: { popover: 1 },
      reason: "the toast, placed at the window's bottom, not hung off a button",
    },
    'packages/ui/src/features/approval/QuestionCard.tsx': {
      counts: { button: 3, textarea: 1 },
      reason: {
        button: "answer options are selectable cards lit by a white edge (owner, 2026-10-18), and the tabs between questions with their answered dot",
        textarea: "an answer of several lines beside the options, sent by the card's own button",
      },
    },
    'packages/ui/src/features/assistant/AssistantDialogs.tsx': {
      counts: { button: 1 },
      reason: "the dialog's Cancel, not moved to Button yet",
    },
    'packages/ui/src/features/evidence/GitChanges.tsx': {
      counts: { button: 1 },
      reason: "a folder or file row of the changes tree, indented by its depth",
    },
    'packages/ui/src/features/evidence/PanelTabs.tsx': {
      counts: { button: 1 },
      reason: "a tab of the panel, dragged to reorder",
    },
    'packages/ui/src/features/files/FileTree.tsx': {
      counts: { button: 2 },
      reason: "a folder and a file row of the tree, indented by depth and dragged into a message",
    },
    'packages/ui/src/features/host-requests/HostRequestCards.tsx': {
      counts: { dialog: 1, popover: 1 },
      reason: {
        dialog: "a program's request, laid over the screen without taking the keyboard",
        popover: "the host's request cards, laid over the top of the screen, not hung off a button",
      },
    },
    'packages/ui/src/features/inbox/FoldedGroup.tsx': {
      counts: { button: 1 },
      reason: "the heading of a folded group, not moved to Disclosure yet",
    },
    'packages/ui/src/features/inbox/InboxPill.tsx': {
      counts: { button: 1, capsule: 1 },
      reason: {
        button: "the inbox capsule, the button that opens the inbox",
        capsule: "the inbox capsule: its peek line grows out of it with no flex gap and its own line heights (measured offsets), which Pill's bar size sets",
      },
    },
    'packages/ui/src/features/palette/CommandPalette.tsx': {
      counts: { input: 1 },
      reason: "the palette's own first line: a combobox as wide as the palette, with no frame",
    },
    'packages/ui/src/features/palette/SearchField.tsx': {
      counts: { button: 1 },
      reason: "the search box of the top bar, a button shaped as a field",
    },
    'packages/ui/src/features/pinned-app/MessageAsk.tsx': {
      counts: { dialog: 1, popover: 1 },
      reason: {
        dialog: "a pinned app's question, asked inside its pane and not over the window",
        popover: "a pinned app's question, laid over the bottom of its pane, not hung off a button",
      },
    },
    'packages/ui/src/features/machines/MachineTag.tsx': {
      counts: { button: 1 },
      reason: "the machine badge, a chip whose solid or dashed edge says whether the link is up",
    },
    'packages/ui/src/features/session/Autocomplete.tsx': {
      counts: { popover: 1 },
      reason: "the composer's completion list, as wide as the composer and moved by its text field's keys, not hung off a button",
    },
    'packages/ui/src/features/session/BackgroundTasks.tsx': {
      counts: { button: 1, capsule: 3 },
      reason: {
        button: "the background work capsule: 24px, its edge and ink follow running, ended and failed work",
        capsule: "the background work capsule, and two status dots (a ring and a dashed ring), not capsules",
      },
    },
    'packages/ui/src/features/session/CommandRunner.tsx': {
      counts: { button: 1 },
      reason: "a saved command's row: its fill belongs to the row, which also holds the run and edit buttons",
    },
    'packages/ui/src/features/session/Composer.tsx': {
      counts: { textarea: 1, input: 1 },
      reason: {
        textarea: "the session composer: mentions, commands and files on top of what TextComposer does",
        input: "the hidden file picker behind the attach button",
      },
    },
    'packages/ui/src/features/session/KeptDraft.tsx': {
      counts: { popover: 1 },
      reason: "the kept draft's notice, placed over the composer, not hung off a button",
    },
    'packages/ui/src/features/session/Markdown.tsx': {
      counts: { button: 3 },
      reason: "links inside an answer's text, and the link under an opened image",
    },
    'packages/ui/src/features/session/ReplyImage.tsx': {
      counts: { button: 1 },
      reason: "the link under an image that could not be shown",
    },
    'packages/ui/src/features/session/SessionSettings.tsx': {
      counts: { button: 2, capsule: 1 },
      reason: {
        button: "the session's model and permission menu trigger, a capsule held lit while its menu is open, and the menu's options with their check mark",
        capsule: "the same trigger",
      },
    },
    'packages/ui/src/features/session/SessionStart.tsx': {
      counts: { button: 1, capsule: 1 },
      reason: {
        button: "an option of the segmented tool switch (#1160)",
        capsule: "#1160's segmented tool switch (owner, 2026-10-18): options without frames inside one capsule, holding a loading placeholder; Segmented frames each option",
      },
    },
    'packages/ui/src/features/session/TextComposer.tsx': {
      counts: { textarea: 1 },
      reason: "the shared field for a message, which the other screens use",
    },
    'packages/ui/src/features/session/ZoomableImage.tsx': {
      counts: { button: 1 },
      reason: "an image pressed to be seen larger",
    },
    'packages/ui/src/features/session/chat-rows/CentraluCall.tsx': {
      counts: { button: 3, capsule: 1 },
      reason: {
        button: "the card's head and its chevron, and the session a Centralu call reached, a 24px chip that opens it",
        capsule: "the same chip",
      },
    },
    'packages/ui/src/features/session/chat-rows/ToolCard.tsx': {
      counts: { button: 1 },
      reason: "the card's head, pressed anywhere to open the card",
    },
    'packages/ui/src/features/session/chat-stream/StickyUser.tsx': {
      counts: { button: 2 },
      reason: "the person's own message held at the top, folded and open, in its bubble",
    },
    'packages/ui/src/features/settings/AddMachineForm.tsx': {
      counts: { button: 1 },
      reason: "the ssh hosts list: pressing the picked host asks it again, which Segmented (a press on the picked option does nothing) cannot do",
    },
    'packages/ui/src/features/settings/OtherChoice.tsx': {
      counts: { select: 1 },
      reason: "the shared select of the settings",
    },
    'packages/ui/src/features/settings/SettingSlider.tsx': {
      counts: { input: 1 },
      reason: "the shared slider of the settings",
    },
    'packages/ui/src/features/settings/SettingsLayout.tsx': {
      counts: { button: 1 },
      reason: "More, a link inside a setting's hint",
    },
    'packages/ui/src/features/settings/ThemeSection.tsx': {
      counts: { input: 1 },
      reason: "a color swatch, the system's color picker",
    },
    'packages/ui/src/features/sidebar/AssistantButton.tsx': {
      counts: { button: 2 },
      reason: "the Assistant's tile, and its menu button, not moved to IconButton yet",
    },
    'packages/ui/src/features/sidebar/GridButton.tsx': {
      counts: { button: 1 },
      reason: "a tile of the sidebar's head",
    },
    'packages/ui/src/features/sidebar/ReportButton.tsx': {
      counts: { button: 1 },
      reason: "a tile of the sidebar's head",
    },
    'packages/ui/src/features/sidebar/apps/AppRow.tsx': {
      counts: { button: 1 },
      reason: "an app's row in the sidebar, dragged to reorder",
    },
    'packages/ui/src/features/sidebar/project/ProjectHeader.tsx': {
      counts: { button: 2 },
      reason: "a project's row, dragged to reorder, and its menu button, not moved to IconButton yet",
    },
    'packages/ui/src/features/sidebar/rows/GroupToggle.tsx': {
      counts: { button: 1 },
      reason: "the row that folds a group of sessions, set to the sessions' indent",
    },
    'packages/ui/src/features/sidebar/rows/SessionChildRow.tsx': {
      counts: { button: 1 },
      reason: "a sub-session's row in the sidebar",
    },
    'packages/ui/src/features/sidebar/rows/SessionListRow.tsx': {
      counts: { button: 2 },
      reason: "a session's row in the sidebar, and its menu button, not moved to IconButton yet",
    },
    'packages/ui/src/features/sidebar/rows/SessionNameInput.tsx': {
      counts: { input: 1 },
      reason: "the name edited in place, in the row's own text",
    },
    'packages/ui/src/features/usage/Donut.tsx': {
      counts: { button: 1 },
      reason: "a tool's usage ring, drawn as one mark",
    },
    'packages/ui/src/features/usage/UsageDonuts.tsx': {
      counts: { capsule: 1 },
      reason: "a linked machine's donuts, drawn by an outline only (owner, 2026-10-18)",
    },
    'packages/ui/src/features/viewer/CodeViewer.tsx': {
      counts: { button: 1 },
      reason: "a file's path as a link in the list of near matches",
    },
  },
}

export const ARCHIVE_ALLOWED = [
  { own: true, file: "ui\\/src\\/features\\/files\\/FileTree\\.tsx$", text: "\\bto (the )?Trash\\b", why: "the OS bin that \"Move to Trash\" in the file tree uses" },
  { own: true, file: "(ui\\/src\\/features\\/(project\\/DeleteProjectDialog|reports\\/DeleteReportDialog)\\.tsx|agent-host\\/src\\/(os\\/trash|projects\\/project-deletion|host-request-targets)\\.ts|protocol\\/src\\/commands\\/methods\\/projects\\.results\\.ts|platform\\/src\\/mock\\/projects\\.ts)$", text: "The folder itself goes to the Trash|Move the folder to the Trash( too)?|Delete and trash folder|folder goes to this computer's trash|folder moves to the Trash|report to the Trash|to move its folder to its Trash|^trashed$|^\\.?Trash-?$|\\.trashinfo$|^\\[Trash Info\\]|trashItemAtURLResultingItemURLError|'trashed'", why: "the OS bin a project's or a report's folder is moved to, on this computer or a linked machine (#2874: the Recycle Bin, the macOS Trash, the freedesktop Trash)" },
  { own: true, file: "ui\\/src\\/features\\/settings\\/ThemeSection\\.tsx$", text: "theme to the trash", why: "the OS bin a theme file is moved to" },
  { own: true, file: "platform\\/src\\/web\\/index\\.ts$", text: "A browser has no trash", why: "the OS bin a file is moved to, which a browser lacks" },
  { own: true, file: "platform\\/src\\/tauri\\/index\\.ts$", text: "^trash_path$", why: "the name of the shell command that moves a file to the OS bin" },
  { own: true, file: "platform/src/web/index.ts$", text: "^trash$", why: "the `fs.resolve` purpose \"trash\": the entry that goes to the OS bin" },
  { own: true, file: "agent-host/src/projects/workspace/project-files.ts$", text: "^trash$", why: "the `fs.resolve` purpose \"trash\": the entry that goes to the OS bin" },
  { file: ".", text: "\\bapp-trash\\b", why: "the folder on disk where a removed app is kept" },
  { file: ".", text: "^(trash\\.\\w+|subagents\\.trash|messages\\.subagentTrashed)$", why: "protocol method names" },
  { file: "agent-host\\/src\\/dev-services\\/store\\/", text: "\\b(?:[a-z]\\.)?trash\\b(?=[),]| =| TEXT| FROM| (?:as|AS)\\b)|\\btrashed_at\\b|\\b(?:as|AS) trashed?\\b|^trash$|\\bsubagent_messages_trash\\b", why: "SQL on the `sessions.trash` and `subagent_messages.trashed_at` columns" },
  { own: true, file: "protocol\\/src\\/commands\\/files\\.ts$", text: "^trash$", why: "the `fs.resolve` purpose \"trash\": the entry that goes to the OS bin" },
]
