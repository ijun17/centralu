import { z } from 'zod'
import { trimmed, trustedJsonText } from '../../json-value.js'
import { trustFlow, upkeepFlow, command, proposal } from './command.js'

/*
 * Apps: their upkeep (versions, restarts, runs, errors, removal), their grants and sharing, and making new ones. Reads and
 * what undoes itself act at once; removing an app and sharing it wait for the person's card.
 */

const APP = z.string().describe('Its id or name.')
const PROJECT = z.string().optional().describe("The project whose app it is, by name or id; needed only when two projects' apps share a name.")

/** The project field when given, for the flows that take it */
const inProject = (project: string | undefined) => (trimmed(project) ? { project: trimmed(project) } : {})

export const APPS = [
  command('apps', {
    name: 'list_app_versions',
    about: "Lists an app's kept versions (a user-folder app's snapshots, or a project app's recent commits, which are git's).",
    args: z.object({ app: APP, project: PROJECT }),
    run: ({ app, project }, ctx) => upkeepFlow({ action: 'versions', app, ...inProject(project) }, ctx),
  }),
  command('apps', {
    name: 'restore_app_version',
    about: 'Restores a user-folder app to a kept version; the code it replaces is kept as a version first, so it can be undone. Acts at once.',
    args: z.object({ app: APP, project: PROJECT, id: z.string().describe('The id list_app_versions gives.') }),
    run: ({ app, project, id }, ctx) => upkeepFlow({ action: 'restore_version', app, id, ...inProject(project) }, ctx),
  }),
  command('apps', {
    name: 'restart_app',
    about: 'Stops an app (a call in progress ends) and clears its failures; it starts again the first time something calls it. Acts at once.',
    args: z.object({ app: APP, project: PROJECT }),
    run: ({ app, project }, ctx) => upkeepFlow({ action: 'restart', app, ...inProject(project) }, ctx),
  }),
  command('apps', {
    name: 'check_app',
    about: "Restarts an app on its files and reports the problems with its manifest, tools and screens, as a session's app check does.",
    args: z.object({ app: APP, project: PROJECT }),
    run: ({ app, project }, ctx) => upkeepFlow({ action: 'check', app, ...inProject(project) }, ctx),
  }),
  command('apps', {
    name: 'list_app_runs',
    about: "Lists an app's recent runs: tool calls to it and what it asked of Centralu, with status, caller and how it was called.",
    args: z.object({ app: APP, project: PROJECT, limit: z.number().int().optional().describe('1 to 100; 20 by default.') }),
    run: ({ app, project, limit }, ctx) => upkeepFlow({ action: 'runs', app, ...inProject(project), ...(limit !== undefined ? { limit } : {}) }, ctx),
  }),
  command('apps', {
    name: 'list_app_errors',
    about: "Lists an app's recent errors since the host started, with the last lines of its standard error (the app's own words, quoted as data).",
    args: z.object({ app: APP, project: PROJECT }),
    run: ({ app, project }, ctx) => upkeepFlow({ action: 'errors', app, ...inProject(project) }, ctx),
  }),
  command('apps', {
    name: 'app_usage',
    about: 'Says how much agent use an app requested over the last day and the last 30 days.',
    args: z.object({ app: APP, project: PROJECT }),
    run: ({ app, project }, ctx) => upkeepFlow({ action: 'usage', app, ...inProject(project) }, ctx),
  }),
  command('apps', {
    name: 'remove_app',
    about: 'Removes a user-folder app: its folder moves to app-trash/ and no session reaches it any more. The person approves a card first. A project app is withdrawn through git.',
    asks: (a) => `to remove ${trustedJsonText(a.app)}`,
    args: z.object({ app: APP, project: PROJECT }),
    run: ({ app, project }, ctx) => upkeepFlow({ action: 'remove', app, ...inProject(project) }, ctx),
  }),
  command('apps', {
    name: 'share_app',
    about: "Grants a project's inner app to the other projects (shares it), or stops. Sharing waits for the person's card; stopping acts at once.",
    asks: (a) => `to ${a.shared ? 'share' : 'stop sharing'} ${trustedJsonText(a.app)}`,
    args: z.object({ app: APP, project: PROJECT, shared: z.boolean() }),
    run: ({ app, project, shared }, ctx) => trustFlow({ action: 'share_app', app, ...inProject(project), shared }, ctx),
  }),
  command('apps', {
    name: 'list_app_grants',
    about: "Lists apps with their trust, sharing and the person's remembered answers to what each asked for, and the consents of one project reaching another.",
    args: z.object({ app: APP.optional().describe('Only this app: its id or name.'), project: z.string().optional().describe("Only this project's apps, or where app is.") }),
    run: ({ app, project }, ctx) => trustFlow({ action: 'list_app_grants', ...(trimmed(app) ? { app: trimmed(app) } : {}), ...inProject(project) }, ctx),
  }),
  command('apps', {
    name: 'forget_app_answer',
    about: "Forgets an app grant, the person's answer to one thing an app asked for: an allow at once, a deny once the person agrees.",
    asks: (a) => `to forget their answer to ${trustedJsonText(a.app)} for ${trustedJsonText(a.capability)}`,
    args: z.object({ app: APP, project: PROJECT, capability: z.string().describe('As list_app_grants names it.') }),
    run: ({ app, project, capability }, ctx) => trustFlow({ action: 'forget_app_answer', app, ...inProject(project), capability }, ctx),
  }),
  proposal('apps', {
    name: 'propose_mcp_server',
    about:
      'Proposes installing an MCP server to the person, when a capability like browser automation (Playwright) is needed. ' +
      'It installs nothing itself. If the person approves, that server becomes a user-folder app and ' +
      'this session restarts; after the restart, the app tool reaches its tools.',
    args: z.object({
      // The character rule is decided in one place, mcpServerNameError (#93): a regex here too would be a second copy
      name: z.string().describe('Server name (for example, playwright): lowercase letters, digits and hyphens, 32 characters or fewer. Becomes the tool prefix.'),
      command: z.string().describe('The command to run (for example, npx).'),
      args: z.array(z.string()).default([]).describe('Command arguments (for example, ["-y", "@playwright/mcp@latest"]).'),
      why: z.string().optional().describe('A short note on what it is needed for: what the person judges the proposal by.'),
    }),
    proposed: (a) => ({ name: a.name.trim(), command: a.command.trim(), args: a.args, why: a.why }),
    lacking: (p) => (p.name && p.command ? null : 'Give name and command: a proposal cannot be made without knowing what to start and how.'),
    send: (ops, p) => ops.proposeMcpServer(p),
    words: (p) => ({ what: `the "${p.name}" MCP server`, approved: 'that server becomes a user-folder app', after: `the app tool reaches the new tools as "${p.name}"`, until: 'It is not installed until approved.' }),
  }),
]
