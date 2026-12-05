import { relative } from 'node:path'
import { frameField, type ExternalAppInfo } from '@cc/protocol'

/**
 * Which app a session builds and where (M4 C-2), the first lines of `app guide` for that app's builder session
 * (docs/agent-host/tool-profiles.md "One system prompt": no session has a prompt of its own). Read from the app as it is now.
 * The app folder's AGENTS.md and CLAUDE.md state the same rules, but cannot be relied on: a project app's building session
 * has its cwd at the project root, so it does not go looking for the app folder's own guidance, and once a project's trust
 * is revoked its setting files are not read at all.
 */
export function buildingText(app: ExternalAppInfo, cwd: string): string {
  // The manifest's name is the app author's text: one line and quoted, so it cannot add a rule of its own (#838)
  const name = JSON.stringify(frameField(app.name ?? app.appId))
  const rel = relative(cwd, app.dir) || '.'
  const where =
    app.projectId === null
      ? `This is a user-folder app (used across several projects). Your working folder is the app folder: ${app.dir}`
      : app.root
        ? `This project is the app: its manifest stands at the project's root (its id names the app), so your working folder is the app folder: ${app.dir}`
        : `This is this project's app (committed to the repository and shared with the team). App folder: ${rel}/ (${app.dir})`
  return `You are the session that builds the Centralu app ${name} (id ${app.appId}). ${where}
The person uses this app as a screen, and an agent calls the same tools as functions. When the
person says "fix this here," you are the one who fixes it.`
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
- The app restarts once when your turn ends (if the app folder changed, and after any call in
  progress finishes). To confirm something right away within the turn, use app check — it restarts
  the app from the files as they are now.`
