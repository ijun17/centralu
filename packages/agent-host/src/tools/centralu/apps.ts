import { z } from 'zod'
import { trimmed } from '../../kernel/json-value.js'
import { flowAnswer, command, proposal } from './command.js'

const MINIAPP = z.string().describe('Its id or name.')
const PROJECT = z.string().optional().describe("The project whose mini app it is, by name or id; needed only when two projects' mini apps share a name.")

export const MINIAPPS = [
  command('miniapps', {
    name: 'list_miniapp_versions',
    about: "Lists a mini app's kept versions: snapshots of a root mini app whose folder is not a git repository, or recent commits, which are git's.",
    args: z.object({ miniapp: MINIAPP, project: PROJECT }),
    run: ({ miniapp, project }, ctx) => flowAnswer(ctx.appUpkeep.versions(miniapp, trimmed(project))),
  }),
  command('miniapps', {
    name: 'restore_miniapp_version',
    about: 'Restores a root mini app whose folder is not a git repository to a kept version; the code it replaces is kept as a version first, so it can be undone. Acts at once.',
    args: z.object({ miniapp: MINIAPP, project: PROJECT, id: z.string().describe('The id list_miniapp_versions gives.') }),
    run: ({ miniapp, project, id }, ctx) => flowAnswer(ctx.appUpkeep.restoreVersion(miniapp, trimmed(project), id)),
  }),
  command('miniapps', {
    name: 'restart_miniapp',
    about: 'Stops a mini app (a call in progress ends) and clears its failures; it starts again the first time something calls it. Acts at once.',
    args: z.object({ miniapp: MINIAPP, project: PROJECT }),
    run: ({ miniapp, project }, ctx) => flowAnswer(ctx.appUpkeep.restart(ctx.sessionId, miniapp, trimmed(project))),
  }),
  command('miniapps', {
    name: 'check_miniapp',
    about: "Restarts a mini app on its files and reports the problems with its manifest, tools and screens, as a session's mini app check does.",
    args: z.object({ miniapp: MINIAPP, project: PROJECT }),
    run: ({ miniapp, project }, ctx) => flowAnswer(ctx.appUpkeep.check(ctx.sessionId, miniapp, trimmed(project))),
  }),
  command('miniapps', {
    name: 'list_miniapp_runs',
    about: "Lists a mini app's recent runs: tool calls to it and what it asked of Centralu, with status, caller and how it was called.",
    args: z.object({ miniapp: MINIAPP, project: PROJECT, limit: z.number().int().optional().describe('1 to 100; 20 by default.') }),
    run: ({ miniapp, project, limit }, ctx) => flowAnswer(ctx.appUpkeep.runs(miniapp, trimmed(project), limit)),
  }),
  command('miniapps', {
    name: 'list_miniapp_errors',
    about: "Lists a mini app's recent errors since the host started, with the last lines of its standard error (the mini app's own words, quoted as data).",
    args: z.object({ miniapp: MINIAPP, project: PROJECT }),
    run: ({ miniapp, project }, ctx) => flowAnswer(ctx.appUpkeep.errors(miniapp, trimmed(project))),
  }),
  command('miniapps', {
    name: 'miniapp_usage',
    about: 'Says how much agent use a mini app requested over the last day and the last 30 days.',
    args: z.object({ miniapp: MINIAPP, project: PROJECT }),
    run: ({ miniapp, project }, ctx) => flowAnswer(ctx.appUpkeep.usage(miniapp, trimmed(project))),
  }),
  command('miniapps', {
    name: 'list_miniapp_grants',
    about: 'Lists mini apps with their trust.',
    args: z.object({ miniapp: MINIAPP.optional().describe('Only this mini app: its id or name.'), project: z.string().optional().describe("Only this project's mini apps, or where the mini app is.") }),
    run: ({ miniapp, project }, ctx) => flowAnswer(ctx.trust.listAppGrants(trimmed(miniapp), trimmed(project))),
  }),
  proposal('miniapps', {
    name: 'propose_mcp_server',
    about:
      'Proposes installing an MCP server to the person, when a capability like browser automation (Playwright) is needed. ' +
      'It installs nothing itself. If the person approves, that server becomes a root mini app (a new project in the projects folder); ' +
      'the miniapp tool reaches its tools.',
    args: z.object({
      name: z.string().describe('Server name (for example, playwright): lowercase letters, digits and hyphens, 32 characters or fewer. Becomes the tool prefix.'),
      command: z.string().describe('The command to run (for example, npx).'),
      args: z.array(z.string()).default([]).describe('Command arguments (for example, ["-y", "@playwright/mcp@latest"]).'),
      why: z.string().optional().describe('A short note on what it is needed for: what the person judges the proposal by.'),
    }),
    proposed: (a) => ({ name: a.name.trim(), command: a.command.trim(), args: a.args, why: a.why }),
    lacking: (p) => (p.name && p.command ? null : 'Give name and command: a proposal cannot be made without knowing what to start and how.'),
    send: (proposals, p) => proposals.proposeMcpServer(p),
    words: (p) => ({ what: `the "${p.name}" MCP server`, approved: 'that server becomes a root mini app (a new project in the projects folder)', after: `the miniapp tool reaches the new tools as "${p.name}"`, until: 'It is not installed until approved.' }),
  }),
]
