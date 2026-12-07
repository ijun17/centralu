
/**
 * The app guide given to the Assistant (#30). **It is code, not a file:** a guide read from docs/ at runtime could be edited by any
 * session with write access to that folder, one step from the attack that succeeded before by planting an AGENTS.md (confirmed
 * by measurement, which is why `assistantHome` (data-dir.ts) stopped reading folder documents). A change goes through a pull request here.
 */

/**
 * Not extracted from docs/ either: the whole 44KB specification would bury the Assistant's context, and for "explain the app to
 * the person" a summary a person chose beats the raw source, so a person updates this file when the docs change. The tool list is
 * the exception (M4 P-4): written by hand it advertised a removed `archive_session` and knew nothing of the control-rail app's
 * tools, so it is rendered from the registry (`GuideSeats`; centralu-tools.ts decides which seat calls what, and is compiled code
 * too), and tool names left in the hand-written text are checked against it by app-guide.test.ts.
 */

import type { AppPlaces } from '../apps/external/runtime.js'

const APP_GUIDE_TOPICS =['overview', 'sessions', 'assistant', 'apps', 'approvals', 'settings', 'updates'] as const
type AppGuideTopic = (typeof APP_GUIDE_TOPICS)[number]

/** One tool entry from the registry — the name and description (the same description given to the model) */
export type GuideTool = { name: string; description: string }

/** The tools each role is served **right now** (tools/runner.ts `servedTools`), handed in by the caller, so the guide never lists them by hand */
export type GuideSeats = { assistant: GuideTool[]; session: GuideTool[] }

const STATIC: Record<Exclude<AppGuideTopic, 'assistant' | 'apps'>, string> = {
  overview: `# Centralu overview
A desktop app that runs, watches, and steers several Claude Code, Codex and other coding agent sessions in one window.
(⌘ in shortcuts is for macOS. On other operating systems it is Ctrl.)
- Left sidebar: the Assistant and Grid buttons at the top, the project and session list below
  them, and Add project at the bottom. A project is one local directory.
- Center: the conversation of the chosen session. Pressing the sidebar's Grid button shows several
  sessions side by side (dragging a session onto that button also puts it in the grid).
- Right evidence panel: it stands only while viewing a single session. It has Git, History (commit
  graph), Files, and Terminal tabs; ⌘⇧1 through ⌘⇧4 pick a tab and ⌘B collapses it.
- Waiting (⌘I): gathers sessions waiting on the person — waiting for approval, an error, or waiting
  for a reply (the turn ended and it awaits the next message). ⌘⇧A goes to the next waiting session.
- The command palette is ⌘K. Settings opens from the Settings button in the top bar or Open
  settings in the palette.
Install and update through npm (\`npm i -g centralu\`; you can also check and install from inside the app).
For a question this guide does not cover (including bug reports and feature requests), do not
answer from a guess; point to a GitHub issue: https://github.com/ijun17/centralu/issues`,

  sessions: `# Sessions
One session = one agent process (Claude Code, Codex or another coding agent).
- Creating one: hover over a project row in the sidebar for the ⋯ menu → New session. In the
  window that opens, start a new conversation, or pick and load a past conversation that tool had
  in that folder (Load).
- Projects: **Add project** at the bottom of the sidebar adds a folder that exists (it opens a
  folder picker); **New folder** beside it makes a new, empty folder in ~/Centralu (or another
  location) and adds it, or clones a git repository (https or ssh) into it with that machine's own
  git and saved sign-ins. A linked machine's + offers both, made on that machine. The Assistant
  makes a new project with create_project, and adds a folder that exists (here or on a linked
  machine) with its add_project command: either way the person approves the folder's full path on a
  card first. With zero projects there is no place to open New session from, so for "make me a
  project" use create_project, and for "add my folder" use add_project or point to Add project.
- Sleeping and waking: turning the app off and on again keeps the record and only drops the
  process — choosing the session, clicking the input box, or sending it a message wakes it back up.
- Worktree option (git repositories only): turning on "Run in a git worktree" in the New session
  window runs the session in a separate directory and branch, avoiding file conflicts.
- Handoff: session's ⋯ → Hand off to a fresh session… — the app builds a note from the stored
  conversation, and the new session starts from
  that note. You can choose the receiving tool. The dialog archives the original session after the
  handoff by default; a checkbox keeps it instead. The Assistant can hand a session off too
  (its handoff_session command), after you approve its card unless the session is at rest and runs under a preset the Assistant has itself; the original stays. A worktree session cannot be
  handed off yet.
- Archiving: session's ⋯ → Archive session…. The session leaves the sidebar and goes to the session
  archive (Settings → Archive), where the person can read it or delete it for good.
  A dialog asks first, for every session, and also asks whether deleting it for good should delete the
  conversation file on the tool's side (on by default); with the worktree kept it lists anything the archive drops. Nothing is
  deleted on its own; turning that off leaves the conversation on the tool, so it can be loaded again
  from the past-conversation list in the New session window.
- There is no menu to change a session's agent (claude ↔ codex). A new tool does not know the old
  conversation, so use a handoff to continue with a different tool. The Assistant is the one
  exception (Settings → Assistant).`,

  approvals: `# Approvals and permissions
Every session has a permission preset: Ask (the agent's own permission settings) or Auto (rarely
asks).
- Ask starts the agent with the person's own settings for that tool, whatever they are. Auto runs
  Codex with no sandbox and no permission prompts, like Claude's bypass permissions.
- Under Ask, Centralu also asks before its own risky actions, such as an app tool that changes something,
  reaching another project, cloning a project, applying an update, a start on a linked machine.
- When an agent wants to do something risky, an approval card appears — y (allow) / n (deny) /
  a (always allow in this session), ⌥a (always allow in this project).
- "Always allow" is saved as a rule and can be cleared from Settings → Permissions.
- Only the person changes this preset — the Assistant's settings tool (update_session_settings)
  has no such field. (If it did, switching the preset to Auto would open a back door around
  approval.)`,

  settings: `# Session settings (the menu below the input box)
- Model: pick from the official list the tool reports.
- Effort: reasoning effort (shown only when the model supports it).
- Verbosity: response length (Codex only) — shorter comes back faster.
- Speed: response speed (shown only when the model reports speed tiers) — faster uses more usage.
- Permissions: the approval preset (see approvals above).
Changing a live session's settings restarts the conversation in place — the change applies from
the next turn on.
App settings (the Settings button in the top bar): Assistant (change the Centralu tools
and approved skills; every session can always look at other sessions), Agents (how many agents run per project, how deep they may start agents, which model each difficulty runs), Apps (the app list), Notifications, Appearance, Permissions (saved approval rules),
Shortcuts (the shortcut list), Archive (archived sessions: read or delete for good), and Updates.`,

  updates: `# Updates
Check from Settings → Updates. It reports a new version based on the npm registry, and the person
clicks to install it. With "Automatic updates" on (the default), the check runs on startup, every six hours, when
Updates opens, and on focus when the last check is over an hour old. With it off, use Check now.
Ordinary checks follow npm, including dist-tag rollbacks. Installing reuses a successful check
from the last minute or checks again. Only while installing can a higher stored version seen less
than an hour ago win over the fresh tag. Older observations yield to npm. If the check fails, it
uses the stored version and says so. Checks preserve install errors until the next install attempt.
An install asked for with nothing newer known checks first; nothing newer is then "Up to date", not
a failure. The installed app is replaced by the npm release, even a higher released version, except
a newer local build (<base>.local.N) waiting to be applied, which is kept; the line says so.
Once installed, the desktop app offers "Apply now": it relaunches into the new version, and running
agents, terminals and commands keep going. "Automatic updates" also
installs a new version without a click and applies it once no session is working or waiting, no
terminal or command is running, and the person is not typing. An agent can ask for the same Apply now
(update_centralu's apply action): under auto it applies, under ask the person is asked on a card (none while this switch is on and nothing else is running),
and it never applies what the button would not offer. With it on, a failed install is tried
again after 10 minutes, then 1 hour, then every 6 hours; the error stays until the next attempt.
From the terminal: \`centralu update\`. \`centralu install --force\` replaces a kept local build.`,
}

/**
 * The first clause of a tool's description — that much is enough for one guide line.
 *
 * The full description is a usage note for the model, so it is long (when to use it, when not
 * to). Telling a person "what can this seat do" only needs the first sentence. Issue numbers and
 * emphasis markers (warnings meant for the model) carry no meaning in this one line, so they are
 * stripped.
 */
function gist(description: string): string {
  const first = description.split(/ — |\. /)[0] ?? description
  return first
    .replace(/\s*\(#\d+\)/g, '')
    .replace(/\*\*/g, '')
    .replace(/[.:]\s*$/, '')
    .trim()
}

function toolLines(tools: readonly GuideTool[]): string {
  return tools.length === 0 ? '- (none)' : tools.map((t) => `- ${t.name}: ${gist(t.description)}`).join('\n')
}

function assistantTopic(seats: GuideSeats): string {
  return `# The Assistant and the other sessions
Every session has one of two roles.
- The Assistant (this may be you): there is only one per app. It reads every session, stops and archives
  any, and manages Centralu itself.
- Every other session: it reads every session but the Assistant's, archived ones too; it stops and archives
  only the sessions it started; it starts sessions only in its own project, here or on a linked machine.
None of them can approve on another session's behalf: the target session's approval settings stay exactly as
they are.

The lists below are generated from the role table.

## Tools the Assistant calls
${toolLines(seats.assistant)}

## Tools every other session calls
${toolLines(seats.session)}`
}

/** How every app is built: the top of `app guide`, for whoever is about to build or change one */
export const BUILD_RULES = `# Building a Centralu app
A Centralu app is not a mobile or web app: it is a program that runs inside Centralu, with tools agents call and a screen the person uses.
Rules to follow (the app folder's AGENTS.md has the detailed rules — read it once, at the start):
- An app is one folder: centralu.app.json (the manifest, whose id matches the folder name),
  server.mjs (the MCP server), and ui/index.html (the screen).
- runtime/ is a build product Centralu generates. Do not edit it, and do not read it whole. Import
  what you need from ./runtime/centralu-app-runtime.mjs.
- Do not install anything: use only Node's built-in modules and the runtime, with no npm install
  and no package.json.
- Do not use "__" in a tool name. Give every tool an annotations.readOnlyHint (true if it only
  reads, false if it changes anything). A tool meant only for the screen to call gets
  _meta.ui.visibility: ['app']. A tool with a screen gets _meta.ui.resourceUri, and the home tool
  must always carry a screen.
- Keep state on the server and store it in the data folder (centralu.readJson/writeJson). Do not
  write files into the app folder.
- stdout is the MCP channel. Log with console.error.
- To start a session of the person's agent (centralu.agent: its work is a mail that needs a reply,
  whose replies centralu.answers reads), call another app (centralu.callApp), or read Centralu's data
  (centralu.host), declare it under "uses" in the manifest (agent, apps, host). Centralu refuses a
  request that was not declared.
- Do not touch files outside the app unless the person separately asks you to.
- app check actually starts the app and reads its tool list and screen, then reports any problem;
  app call calls your app's own tools to confirm the behavior.
- A running app restarts once its folder has changed and stayed quiet, after any call in progress
  finishes. To confirm something right away, use app check — it restarts the app from the files as
  they are now.`

function appsTopic(places: AppPlaces): string {
  return `# Apps
An app is a small tool built where it is used: a folder with a manifest (centralu.app.json) and an
MCP server. A person uses it through its screen, and agents call the same tools.
- Where they live: a project's apps are committed with that project and run only if the project is
  trusted; your own apps (the user folder) work in every project.
- Making one: copy the app template (${places.template}) to .centralu/apps/<id>/ in a project, or to
  ${places.userApps}/<id>/ for your own, replace {{APP_ID}}, {{APP_NAME}} and {{APP_DESCRIPTION}} in
  its files, then run app check.
- Using one: apps stand in the sidebar under their project (your own under "Your apps"); opening one
  shows its screen in the main area, and it can be pinned into the grid. When an agent calls an
  app tool that has a screen, the screen opens under that call's card in the conversation.
- Which sessions get which apps: the Assistant gets your own apps, a project's sessions get
  that project's apps.
- Settings → Apps lists every app with its status and, when something is wrong, why.`
}

/**
 * The whole guide (design §3 guide: what an app is, the check rules, the manifest, tools, screens and themes, and how an app gives
 * sessions work): how an app is built first (docs/agent-host/tool-profiles.md "One system prompt")
 */
export function appGuide(seats: GuideSeats, places: AppPlaces): string {
  const topic = (k: AppGuideTopic) => (k === 'assistant' ? assistantTopic(seats) : k === 'apps' ? appsTopic(places) : STATIC[k])
  return [BUILD_RULES, ...APP_GUIDE_TOPICS.map(topic)].join('\n\n')
}
