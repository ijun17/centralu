import { z } from 'zod'
import { ToolName } from '@cc/protocol'
import { trimmed } from '../../json-value.js'
import type { AppUpkeepRequest } from '../../sessions/app-upkeep-flow.js'
import { consentWords, type TrustRequest, type TrustTexts } from '../../sessions/trust-flow.js'
import { appLabel, awayLine, projectLabel as projectPlace, shown } from '../../sessions/app-lookup.js'
import { plainQuoted } from '../../sessions/tool-answers.js'
import { rows } from './projects.js'
import { call, FILL } from '../../call-shape.js'
import type { ToolContext } from '../context.js'
import { label, shortId } from '../../session-ref.js'
import { answered, command } from './command.js'

/*
 * Apps: their upkeep (versions, restarts, runs, errors, removal), their grants and sharing, and making new ones. Reads and
 * what undoes itself act at once; removing an app and sharing it wait for the person's card.
 */

const APP = z.string().describe('Its id or name.')
const PROJECT = z.string().optional().describe("The project whose app it is, by name or id; needed only when two projects' apps share a name.")

const upkeep = (req: AppUpkeepRequest, ctx: ToolContext) => answered(ctx.ops.appUpkeep?.(req, ctx.signal), 'This session cannot look after apps.')
const trust = (req: TrustRequest, ctx: ToolContext) => answered(ctx.ops.trust?.(req, ctx.signal), 'This session cannot change trust.')

/** The project field when given, for the flows that take it */
const inProject = (project: string | undefined) => (trimmed(project) ? { project: trimmed(project) } : {})

export const APPS = [
  command('apps', {
    name: 'list_app_versions',
    about: "Lists an app's kept versions (a user-folder app's snapshots, or a project app's recent commits, which are git's).",
    args: z.object({ app: APP, project: PROJECT }),
    run: ({ app, project }, ctx) => upkeep({ action: 'versions', app, ...inProject(project) }, ctx),
  }),
  command('apps', {
    name: 'restore_app_version',
    about: 'Restores a user-folder app to a kept version; the code it replaces is kept as a version first, so it can be undone. Acts at once.',
    args: z.object({ app: APP, project: PROJECT, id: z.string().describe('The id list_app_versions gives.') }),
    run: ({ app, project, id }, ctx) => upkeep({ action: 'restore_version', app, id, ...inProject(project) }, ctx),
  }),
  command('apps', {
    name: 'restart_app',
    about: 'Stops an app (a call in progress ends) and clears its failures; it starts again the first time something calls it. Acts at once.',
    args: z.object({ app: APP, project: PROJECT }),
    run: ({ app, project }, ctx) => upkeep({ action: 'restart', app, ...inProject(project) }, ctx),
  }),
  command('apps', {
    name: 'check_app',
    about: "Restarts an app on its files and reports the problems with its manifest, tools and screens, as a session's app check does.",
    args: z.object({ app: APP, project: PROJECT }),
    run: ({ app, project }, ctx) => upkeep({ action: 'check', app, ...inProject(project) }, ctx),
  }),
  command('apps', {
    name: 'list_app_runs',
    about: "Lists an app's recent runs: tool calls to it and what it asked of Centralu, with status, caller and how it was called.",
    args: z.object({ app: APP, project: PROJECT, limit: z.number().int().optional().describe('1 to 100; 20 by default.') }),
    run: ({ app, project, limit }, ctx) => upkeep({ action: 'runs', app, ...inProject(project), ...(limit !== undefined ? { limit } : {}) }, ctx),
  }),
  command('apps', {
    name: 'list_app_errors',
    about: "Lists an app's recent errors since the host started, with the last lines of its standard error (the app's own words, quoted as data).",
    args: z.object({ app: APP, project: PROJECT }),
    run: ({ app, project }, ctx) => upkeep({ action: 'errors', app, ...inProject(project) }, ctx),
  }),
  command('apps', {
    name: 'app_usage',
    about: 'Says how much agent use an app requested over the last day and the last 30 days.',
    args: z.object({ app: APP, project: PROJECT }),
    run: ({ app, project }, ctx) => upkeep({ action: 'usage', app, ...inProject(project) }, ctx),
  }),
  command('apps', {
    name: 'remove_app',
    about: 'Removes a user-folder app: its folder moves to app-trash/ and no session reaches it any more. The person approves a card first. A project app is withdrawn through git.',
    args: z.object({ app: APP, project: PROJECT }),
    run: ({ app, project }, ctx) => upkeep({ action: 'remove', app, ...inProject(project) }, ctx),
  }),
  command('apps', {
    name: 'share_app',
    about: "Grants a project's inner app to the other projects (shares it), or stops. Sharing waits for the person's card; stopping acts at once.",
    args: z.object({ app: APP, project: PROJECT, shared: z.boolean() }),
    run: ({ app, project, shared }, ctx) => trust({ action: 'share_app', app, ...inProject(project), shared }, ctx),
  }),
  command('apps', {
    name: 'list_app_grants',
    about: "Lists apps with their trust, sharing and the person's remembered answers to what each asked for, and the consents of one project reaching another.",
    args: z.object({ app: APP.optional().describe('Only this app: its id or name.'), project: z.string().optional().describe("Only this project's apps, or where app is.") }),
    run: ({ app, project }, ctx) => trust({ action: 'list_app_grants', ...(trimmed(app) ? { app: trimmed(app) } : {}), ...inProject(project) }, ctx),
  }),
  command('apps', {
    name: 'forget_app_answer',
    about: "Forgets an app grant, the person's answer to one thing an app asked for: an allow at once, a deny once the person agrees.",
    args: z.object({ app: APP, project: PROJECT, capability: z.string().describe('As list_app_grants names it.') }),
    run: ({ app, project, capability }, ctx) => trust({ action: 'forget_app_answer', app, ...inProject(project), capability }, ctx),
  }),
  command('apps', {
    name: 'create_app',
    about:
      'Creates a new app from a template, when the person asks for a tool or screen that does something. An app is a small MCP server that ' +
      'the person clicks as a screen and an agent calls as the same tools. With project, it is made inside that project ' +
      '(`.centralu/apps/<id>/`, committed to the repository and shared with the team); without, it becomes a new project of its own, a folder <parent>/<id> ' +
      '(~/Centralu unless parent is given, which the person allows on a card first) whose root is the app. It can only be made in a trusted project, and an id that already exists is ' +
      "not overwritten. Deleting it is the person's job.",
    args: z.object({
      id: z.string().describe('App id (for example, resource-search): lowercase letters, digits and hyphens, 32 characters or fewer, not starting with "centralu" or "app-". Its folder name and the name the app tool calls it by.'),
      name: z.string().describe('The name shown to the person (for example, Resource Search).'),
      project: z.string().optional().describe('Project name or id. If omitted, a new project that is the app.'),
      parent: z.string().optional().describe('Without project: the full path of the folder its folder goes in. ~/Centralu if omitted.'),
      description: z.string().optional().describe('One line on what the app does.'),
      tool: ToolName.optional().describe("The tool for the building session. If omitted, the project's default tool."),
    }),
    run: async (args, ctx) => {
      const parent = trimmed(args.parent)
      const spec = { id: args.id.trim(), name: args.name.trim(), project: trimmed(args.project), description: args.description, tool: args.tool, ...(parent ? { parent } : {}) }
      if (!spec.id || !spec.name) return { text: 'Give id and name: a folder name and a name to show the person are needed for the app to stand.', isError: true }
      const r = await ctx.ops.createApp(spec, ctx.signal)
      if (!r.ok) return { text: `Could not create it: ${r.error}`, isError: true }
      const where = spec.project ? 'project' : 'a new project of its own'
      // What comes next belongs to the building session: the Assistant does not write app code. A failed start's reason is passed on as it is
      const next = r.builder
        ? `Building session: ${label({ id: r.builder.sessionId, name: r.builder.name })}. Mail it what to build, the person's request exactly as given: ${call('mail', 'send', { to: shortId(r.builder.sessionId), text: FILL, needsReply: true })}.`
        : `The building session did not start: ${r.builderError ?? 'no reason was given'}. Let the person know.`
      return {
        text:
          `Created the "${spec.name}" app (${where}, id ${r.appId}): ${r.dir}\n` +
          `It is the app exactly as the template gives it (a counter). A session's app tool calls it as "${r.appId}". The app comes up the first time it is needed.\n` +
          next,
      }
    },
  }),
  command('apps', {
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
    run: async (args, ctx) => {
      const spec = { name: args.name.trim(), command: args.command.trim(), args: args.args, why: args.why }
      if (!spec.name || !spec.command) return { text: 'Give name and command: a proposal cannot be made without knowing what to start and how.', isError: true }
      const r = await ctx.ops.proposeMcpServer(spec)
      if (!r.ok) return { text: `Could not propose it: ${r.error}`, isError: true }
      return {
        text:
          `Proposed the "${spec.name}" MCP server. An approval card appeared on screen, and once the person approves it, ` +
          `that server becomes a user-folder app and this session restarts; after the restart, the conversation continues and the app tool reaches the new tools as "${spec.name}". ` +
          'It is not installed until approved.',
      }
    },
  }),
]

/** The trust answers of the apps area: the answers the person gave apps, and sharing a project app */
export const APP_TRUST_TEXTS = {
  grants: ({ apps, more, all, consents }) => {
    const out: string[] = []
    for (const { app: a, answers } of apps) {
      const sharing = a.root ? "reached through its project's trust" : a.projectId ? (a.shared ? 'shared with your other projects' : 'not shared') : 'a user-folder app, available everywhere'
      out.push(`- ${appLabel(a, all)}: ${a.trusted ? 'trusted' : 'untrusted'}; ${sharing}`)
      if (answers === null) out.push('  Its remembered answers could not be read just now.')
      for (const p of answers ?? []) {
        out.push(`  ${p.decision === 'allow' ? 'Allowed' : 'Denied'}: ${shown(p.capability)} (${plainQuoted(p.text, 300)}), since ${new Date(p.decidedAt).toISOString().slice(0, 10)}${p.current ? '' : '; its uses changed, so a calling session under safe is asked again'}`)
      }
    }
    if (more) out.push(`- and ${more} more apps`)
    const count = apps.length + more
    const lines = [
      count ? `${count} ${count === 1 ? 'app' : 'apps'}, with the answers the person gave when asked (only a calling session under safe asks; forget_app_answer forgets one; share_app shares a project app):` : 'No app.',
      ...out,
    ]
    if (consents) {
      lines.push(
        consents.length ? `${consents.length} remembered ${consents.length === 1 ? 'consent' : 'consents'} of one project reaching another (revoke_project_consent revokes one, so the next reach asks again):` : 'No remembered consent of one project reaching another.',
        ...rows(consents, (c) => `- ${projectPlace({ id: c.fromProjectId, name: c.fromName }, all.machines)} may ${consentWords(c.kind)} ${projectPlace({ id: c.toProjectId, name: c.toName, machine: c.machine ?? null }, all.machines)}, since ${new Date(c.decidedAt).toISOString().slice(0, 10)}`),
      )
    }
    lines.push(...awayLine(all, 'the apps and answers kept'))
    return lines.join('\n')
  },
  noAnswer: (label, capability) => `${label} has no remembered answer for ${shown(capability)}; list_app_grants names them.`,
  answerChanged: (label, capability) => `The answer for ${shown(capability)} of ${label} changed while the card stood, so nothing was forgotten.`,
  forgot: (label, answer) => {
    const after = answer.decision === 'allow' ? 'a calling session under safe is asked again before the app uses that' : 'the app can use that again, asked first only when a calling session is under safe'
    return `Forgot the answer ${answer.decision === 'allow' ? 'allowing' : 'denying'} ${shown(answer.capability)} for ${label}: ${after}.`
  },
  shareUserFolder: (label) => `${label} is a user-folder app, available to every project already; it has no share switch.`,
  shareRoot: (label) => `${label} is its project's root app: it is reached through its project's trust (set_project_trust) and has no share switch.`,
  alreadyShared: (label, shared) => `${label} is already ${shared ? 'shared' : 'not shared'}; nothing changed.`,
  unshared: (label) => `${label} is not shared any more: it is detached from every session of another project that attached it.`,
  sharedWhileCard: (label) => `${label} was shared while the card stood; nothing more changed.`,
  canChanged: (label) => `What ${label} can do changed while the card stood, so it is not what the card named and nothing was shared. Ask again to show the person what it can do now.`,
  shared: (label) => `${label} is shared now: a session in another project can attach it once the person allows that pair of projects.`,
} satisfies Partial<TrustTexts>
