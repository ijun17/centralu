import { z } from 'zod'
import { trimmed, trustedJsonText } from '../../kernel/json-value.js'
import { flowAnswer, command, proposal } from './command.js'

const APP = z.string().describe('Its id or name.')
const PROJECT = z.string().optional().describe("The project whose add-on it is, by name or id; needed only when two projects' add-ons share a name.")

export const APPS = [
  command('apps', {
    name: 'list_app_versions',
    about: "Lists an add-on's kept versions (a user-folder add-on's snapshots, or a project add-on's recent commits, which are git's).",
    args: z.object({ app: APP, project: PROJECT }),
    run: ({ app, project }, ctx) => flowAnswer(ctx.appUpkeep.versions(app, trimmed(project))),
  }),
  command('apps', {
    name: 'restore_app_version',
    about: 'Restores a user-folder add-on to a kept version; the code it replaces is kept as a version first, so it can be undone. Acts at once.',
    args: z.object({ app: APP, project: PROJECT, id: z.string().describe('The id list_app_versions gives.') }),
    run: ({ app, project, id }, ctx) => flowAnswer(ctx.appUpkeep.restoreVersion(app, trimmed(project), id)),
  }),
  command('apps', {
    name: 'restart_app',
    about: 'Stops an add-on (a call in progress ends) and clears its failures; it starts again the first time something calls it. Acts at once.',
    args: z.object({ app: APP, project: PROJECT }),
    run: ({ app, project }, ctx) => flowAnswer(ctx.appUpkeep.restart(ctx.sessionId, app, trimmed(project))),
  }),
  command('apps', {
    name: 'check_app',
    about: "Restarts an add-on on its files and reports the problems with its manifest, tools and screens, as a session's add-on check does.",
    args: z.object({ app: APP, project: PROJECT }),
    run: ({ app, project }, ctx) => flowAnswer(ctx.appUpkeep.check(ctx.sessionId, app, trimmed(project))),
  }),
  command('apps', {
    name: 'list_app_runs',
    about: "Lists an add-on's recent runs: tool calls to it and what it asked of Centralu, with status, caller and how it was called.",
    args: z.object({ app: APP, project: PROJECT, limit: z.number().int().optional().describe('1 to 100; 20 by default.') }),
    run: ({ app, project, limit }, ctx) => flowAnswer(ctx.appUpkeep.runs(app, trimmed(project), limit)),
  }),
  command('apps', {
    name: 'list_app_errors',
    about: "Lists an add-on's recent errors since the host started, with the last lines of its standard error (the add-on's own words, quoted as data).",
    args: z.object({ app: APP, project: PROJECT }),
    run: ({ app, project }, ctx) => flowAnswer(ctx.appUpkeep.errors(app, trimmed(project))),
  }),
  command('apps', {
    name: 'app_usage',
    about: 'Says how much agent use an add-on requested over the last day and the last 30 days.',
    args: z.object({ app: APP, project: PROJECT }),
    run: ({ app, project }, ctx) => flowAnswer(ctx.appUpkeep.usage(app, trimmed(project))),
  }),
  command('apps', {
    name: 'remove_app',
    about: 'Removes a user-folder add-on: its folder moves to app-trash/ and no session reaches it any more. The person approves a card first. A project add-on is withdrawn through git.',
    asks: (a) => `to remove ${trustedJsonText(a.app)}`,
    args: z.object({ app: APP, project: PROJECT }),
    run: ({ app, project }, ctx) => flowAnswer(ctx.appUpkeep.remove(ctx.sessionId, app, trimmed(project), ctx.signal)),
  }),
  command('apps', {
    name: 'list_app_grants',
    about: 'Lists add-ons with their trust.',
    args: z.object({ app: APP.optional().describe('Only this add-on: its id or name.'), project: z.string().optional().describe("Only this project's add-ons, or where the add-on is.") }),
    run: ({ app, project }, ctx) => flowAnswer(ctx.trust.listAppGrants(trimmed(app), trimmed(project))),
  }),
  proposal('apps', {
    name: 'propose_mcp_server',
    about:
      'Proposes installing an MCP server to the person, when a capability like browser automation (Playwright) is needed. ' +
      'It installs nothing itself. If the person approves, that server becomes a root add-on (a new project in the projects folder); ' +
      'the addon tool reaches its tools.',
    args: z.object({
      name: z.string().describe('Server name (for example, playwright): lowercase letters, digits and hyphens, 32 characters or fewer. Becomes the tool prefix.'),
      command: z.string().describe('The command to run (for example, npx).'),
      args: z.array(z.string()).default([]).describe('Command arguments (for example, ["-y", "@playwright/mcp@latest"]).'),
      why: z.string().optional().describe('A short note on what it is needed for: what the person judges the proposal by.'),
    }),
    proposed: (a) => ({ name: a.name.trim(), command: a.command.trim(), args: a.args, why: a.why }),
    lacking: (p) => (p.name && p.command ? null : 'Give name and command: a proposal cannot be made without knowing what to start and how.'),
    send: (proposals, p) => proposals.proposeMcpServer(p),
    words: (p) => ({ what: `the "${p.name}" MCP server`, approved: 'that server becomes a root add-on (a new project in the projects folder)', after: `the addon tool reaches the new tools as "${p.name}"`, until: 'It is not installed until approved.' }),
  }),
]
