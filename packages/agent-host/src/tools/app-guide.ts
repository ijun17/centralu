
import type { MiniappPlaces } from '../miniapps/port.js'

const APP_GUIDE_TOPICS =['overview', 'sessions', 'assistant', 'apps', 'approvals', 'settings', 'updates'] as const
type AppGuideTopic = (typeof APP_GUIDE_TOPICS)[number]

export type GuideTool = { name: string; description: string }

export type GuideSeats = { assistant: GuideTool[]; session: GuideTool[] }

const STATIC: Record<Exclude<AppGuideTopic, 'assistant' | 'apps'>, string> = {
  overview: `# Centralu overview
A desktop app that runs, watches, and steers several Claude Code, Codex and other coding agent sessions in one window.
(⌘ in shortcuts is for macOS. On other operating systems it is Ctrl.)
- Left sidebar (⌘B hides it): search, Assistant, Grid and Report at the top, below them the heading
  Projects with the button that adds one, then the project and session list. A sidebar layout
  (see settings) can place all of it differently. A project is one local directory.
- Center: the conversation of the chosen session. Pressing the sidebar's Grid button shows several
  sessions side by side (dragging a session onto that button also puts it in the grid).
- Right evidence panel: it stands only while viewing a single session. It has Git, History (commit
  graph), Files, and Terminal tabs; ⌘⇧1 through ⌘⇧4 pick a tab and ⌘⌥B collapses it.
- With the Assistant open, the right panel lists the sessions it started outside any project instead.
  Pressing one opens its conversation beside the list; ⌘⌥B collapses the panel.
- Waiting (⌘I): gathers sessions waiting on the person — waiting for approval, an error, or waiting
  for a reply (the turn ended and it awaits the next message). ⌘⇧A goes to the next waiting session.
- The command palette is ⌘K. Settings opens from the Settings button in the top bar or Open
  settings in the palette.
Install and update through npm (\`npm i -g centralu\`; you can also check and install from inside Centralu).
For a question this guide does not cover (including bug reports and feature requests), do not
answer from a guess; point to a GitHub issue: https://github.com/ijun17/centralu/issues`,

  sessions: `# Sessions
One session = one agent process (Claude Code, Codex or another coding agent).
- Creating one: hover over a project row in the sidebar for the ⋯ menu → New session. In the
  window that opens, start a new conversation, or pick and load a past conversation that tool had
  in that folder (Load).
- Projects: the folder button beside the sidebar's heading Projects, or Add a project in the
  palette, adds a folder that exists (it opens a folder picker). With linked machines the button asks
  first on which one; there the person types the folder's path. The Assistant makes a new project
  with create_project (an empty folder in ~/Centralu/projects or another location, or a clone of a
  git repository, here or on a linked machine), and adds a folder that exists (here or on a linked
  machine) with its add_project command, which the person approves on a
  card first. With zero projects there is no place to open New session from, so for "make me a
  project" use create_project, and for "add my folder" use add_project or point to that button.
- Sleeping and waking: turning Centralu off and on again keeps the record and only drops the
  process — choosing the session, clicking the input box, or sending it a message wakes it back up.
- Worktree option (git repositories only): turning on "Run in a git worktree" in the New session
  window runs the session in a separate directory and branch, avoiding file conflicts.
- Handoff: session's ⋯ → Hand off to a fresh session… — Centralu builds a note from the stored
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
- Under Ask, Centralu also asks before its own risky actions, such as a Centralu mini app's tool that changes something,
  reaching another project, cloning a project, applying an update, a start on a linked machine.
- When an agent wants to do something risky, an approval card appears — y (allow) / n (deny) /
  a (always allow in this session), ⌥a (always allow in this project).
- "Always allow" is saved as a rule and can be cleared from Settings → Permissions.
- Only the person changes this preset — an agent's settings call (sessions model) has no such
  field. (If it did, switching the preset to Auto would open a back door around
  approval.)`,

  settings: `# Session settings (the menu below the input box)
- Model: pick from the official list the tool reports.
- Effort: reasoning effort (shown only when the model supports it).
- Verbosity: response length (Codex only) — shorter comes back faster.
- Speed: response speed (shown only when the model reports speed tiers) — faster uses more usage.
- Permissions: the approval preset (see approvals above).
Changing a live session's settings restarts the conversation in place — the change applies from
the next turn on.
Centralu's settings (the Settings button in the top bar): Assistant (change the Centralu tools
and approved skills; every session can always look at other sessions), Agents (how deep agents may start agents, which model each difficulty runs), Mini apps (the list of Centralu mini apps), Notifications, Appearance (theme, text, and the sidebar's layout: the Assistant changes it with set_preferences sidebarLayout, and the page goes back to the one before or to Centralu's own), Permissions (saved approval rules),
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
a failure. The installed Centralu is replaced by the npm release, even a higher released version, except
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
- The Assistant (this may be you): there is only one. It reads every session, stops and archives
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

export const BUILD_RULES = `# Building a Centralu mini app
A Centralu mini app is not a mobile or web app, nor a plugin of your own CLI: it is a program that runs inside Centralu, with tools agents call and a screen the person uses.
Rules to follow (the mini app folder's AGENTS.md has the detailed rules — read it once, at the start):
- A mini app is one folder: centralu.miniapp.json (the manifest, whose id matches the folder name),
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
  write files into the mini app folder.
- stdout is the MCP channel. Log with console.error.
- To start a session of the person's agent (centralu.agent: its work is a mail that needs a reply,
  whose answer centralu.answers reads), call another mini app (centralu.callApp), or read Centralu's data
  (centralu.host), declare it under "uses" in the manifest (agent, miniapps, host). Centralu refuses a
  request that was not declared.
- Do not touch files outside the mini app unless the person separately asks you to.
- miniapp check actually starts the mini app and reads its tool list and screen, then reports any problem;
- miniapp call calls your mini app's own tools to confirm the behavior.
- A running mini app restarts once its folder has changed and stayed quiet, after any call in progress
  finishes. To confirm something right away, use miniapp check — it restarts the mini app from the files as
  they are now.`

function appsTopic(places: MiniappPlaces): string {
  return `# Centralu mini apps
A Centralu mini app is a small tool built where it is used: a folder with a manifest (centralu.miniapp.json) and an
MCP server. A person uses it through its screen, and agents call the same tools.
- Where they live: inside a project, at .centralu/miniapps/<id>/, committed with it; or as a root mini app,
  a project whose folder holds the mini app at its root. Either runs only if its project is trusted.
- Making one: copy the mini app template (${places.template}) to .centralu/miniapps/<id>/ in a project; for a
  mini app of its own, make a project named <id> (create_project) and copy the template's files to its
  root. Then replace {{MINIAPP_ID}}, {{MINIAPP_NAME}} and {{MINIAPP_DESCRIPTION}} in its files and run miniapp check.
- Using one: mini apps stand in the sidebar under their project; opening one
  shows its screen in the main area, and it can be pinned into the grid. When an agent calls a
  mini app tool that has a screen, the screen opens under that call's card in the conversation.
- Which sessions call which mini apps: a project's sessions call that project's mini apps; the Assistant, and
  the sessions of a trusted project, also call other trusted projects' root mini apps, found with miniapp find.
- "Used in", under a mini app in Settings → Mini apps, lists the projects it reads and pushes into, at first its own. With an
  empty list its screen and tools still work; the "Runs on this computer" switch beside it turns the mini app off.
- Settings → Mini apps lists every mini app with its status and, when something is wrong, why.`
}

export function appGuide(seats: GuideSeats, places: MiniappPlaces): string {
  const topic = (k: AppGuideTopic) => (k === 'assistant' ? assistantTopic(seats) : k === 'apps' ? appsTopic(places) : STATIC[k])
  return [BUILD_RULES, ...APP_GUIDE_TOPICS.map(topic)].join('\n\n')
}
