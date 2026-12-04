import { z } from 'zod'
import { trimmed, trustedJsonText } from '../../json-value.js'
import type { HousekeepingRequest, HousekeepingTexts } from '../../sessions/housekeeping-flow.js'
import { shown } from '../../sessions/app-lookup.js'
import { plainQuoted, plural } from '../../sessions/tool-answers.js'
import { consentWords, type TrustRequest, type TrustTexts } from '../../sessions/trust-flow.js'
import { awayLine, projectLabel as projectPlace } from '../../sessions/app-lookup.js'
import { call, FILL } from '../../call-shape.js'
import { projectLabel } from '../../session-ref.js'
import type { ToolContext } from '../context.js'
import { answered, command } from './command.js'

/*
 * Projects: making and adding them, their trust, and reading one's files and git. The card is the permission for a new
 * project (#515, #1220): the manager makes or registers nothing until the person approves, so an instruction carried in
 * through a session read or search reaches, at most, a card with the full path on it.
 */

const PROJECT = z.string().describe('Its name or id, from list_projects.')

const trust = (req: TrustRequest, ctx: ToolContext) => answered(ctx.ops.trust?.(req, ctx.signal), 'This session cannot change trust.')
const housekeeping = (req: HousekeepingRequest, ctx: ToolContext) => answered(ctx.ops.housekeeping?.(req, ctx.signal), 'This session cannot do this housekeeping.')

/** Where to start work in a project just made or added */
/** `web-shop (p_3f2a91c0)`, and the machine it is on */
const made = (r: { projectId: string; name: string; machine?: string }) => `${projectLabel({ id: r.projectId, name: r.name })}${r.machine ? ` on ${r.machine}` : ''}`

const startIn = (projectId: string) => `Start work in it with ${call('sessions', 'start', { project: projectId, task: FILL })}.`

export const PROJECTS = [
  command('projects', {
    name: 'create_project',
    about:
      'Makes a new project: an empty folder, or a clone of git, in ~/Centralu or in parent. The person approves a clone, or any folder in parent, on a card first; ' +
      'the call waits for the answer.',
    asks: (a) => (a.name ? `to create the project ${trustedJsonText(a.name)}` : 'to create a project'),
    args: z.object({
      name: z.string().optional().describe("Folder and project name; with git, the repository's if omitted."),
      parent: z.string().optional().describe('Full path of the folder to make it in.'),
      git: z.string().optional().describe('Repository to clone: https, ssh or user@host:path.'),
      branch: z.string().optional(),
      machine: z.string().optional().describe('A linked machine to make it on, by the name list_machines gives; this computer if omitted.'),
    }),
    run: async (args, ctx) => {
      // An empty folder in the default location holds nothing to run and sits in no one's repository, so it is made at once (#2643)
      const folder = args.name ?? ''
      const git = trimmed(args.git)
      if (!folder.trim() && !git) return { text: 'Give a name: the new folder is named by it, and so is the project.', isError: true }
      const parent = trimmed(args.parent)
      const branch = git ? trimmed(args.branch) : undefined
      const source = git ? { git, ...(branch ? { branch } : {}) } : undefined
      const machine = trimmed(args.machine)
      const r = await ctx.ops.createProject({ name: folder, ...(parent ? { parent } : {}), ...(source ? { source } : {}), ...(machine ? { machine } : {}) }, ctx.signal)
      if (!r.ok) return { text: `No project was made: ${r.error}`, isError: true }
      // The names come back JSON-quoted: the folder's name is whatever the model was given
      return {
        text:
          `Made the project ${made(r)}, ${git ? `a clone of ${trustedJsonText(git)}` : 'an empty folder'} at ${trustedJsonText(r.path)}. ${startIn(r.projectId)}`,
      }
    },
  }),
  command('projects', {
    name: 'add_project',
    about:
      'Adds a folder that already exists, on this computer or a linked machine, as a project. The person approves it on a card ' +
      'showing the machine, the full path and whether it is a git repository; the call waits for the answer. A missing path, a file ' +
      'or a folder that is already a project is refused first.',
    asks: (a) => `to add ${trustedJsonText(a.path)} as a project`,
    args: z.object({
      path: z.string().describe("The folder's full path on that machine; ~ is that machine's home."),
      machine: z.string().optional().describe('A linked machine, by the name list_machines gives; this computer if omitted.'),
    }),
    run: async (args, ctx) => {
      const path = trimmed(args.path)
      if (!path) return { text: "Give path: the folder's full path on that machine.", isError: true }
      if (!ctx.ops.addProject) return { text: 'This session cannot add projects.', isError: true }
      const machine = trimmed(args.machine)
      const r = await ctx.ops.addProject({ path, ...(machine ? { machine } : {}) }, ctx.signal)
      if (!r.ok) return { text: `No project was added: ${r.error}`, isError: true }
      return { text: `Added the folder ${trustedJsonText(r.path)} as the project ${made(r)}. ${startIn(r.projectId)}` }
    },
  }),
  command('projects', {
    name: 'list_projects',
    about: 'Lists the projects with their id, folder, machine and whether each is trusted.',
    args: z.object({}),
    run: (_a, ctx) => trust({ action: 'list_projects' }, ctx),
  }),
  command('projects', {
    name: 'set_project_trust',
    about: "Trusts a project (its apps run, its settings apply) or takes trust away. Either waits for the person's card.",
    asks: (a) => `to ${a.trusted ? 'trust' : 'stop trusting'} ${trustedJsonText(a.project)}`,
    args: z.object({ project: PROJECT, trusted: z.boolean() }),
    run: ({ project, trusted }, ctx) => trust({ action: 'project_trust', project, trusted }, ctx),
  }),
  command('projects', {
    name: 'revoke_project_consent',
    about: 'Revokes a grant of one project reaching another (a remembered consent), so the next reach asks again. Acts at once.',
    asks: (a) => `to take back what ${trustedJsonText(a.from)} may do in ${trustedJsonText(a.to)}`,
    args: z.object({ from: z.string().describe('Project name or id.'), to: z.string().describe('Project name or id.'), kind: z.enum(['delegate', 'apps', 'agents']) }),
    run: ({ from, to, kind }, ctx) => trust({ action: 'revoke_consent', from, to, kind }, ctx),
  }),
  command('projects', {
    name: 'project_git_status',
    about: "Says a project's branch, how many files changed and its origin. Reads only.",
    args: z.object({ project: PROJECT }),
    run: ({ project }, ctx) => housekeeping({ action: 'git_status', project }, ctx),
  }),
  command('projects', {
    name: 'search_project_files',
    about: "Finds files of a project by part of their name, as the composer's @ does. Reads only.",
    args: z.object({ project: PROJECT, query: z.string(), limit: z.number().int().optional().describe('1 to 50; 20 by default.') }),
    run: ({ project, query, limit }, ctx) => housekeeping({ action: 'search_files', project, query, ...(limit !== undefined ? { limit } : {}) }, ctx),
  }),
]

/** A path the project holds, quoted and escaped but not cut: the end of a path is what tells two files apart */
const shownPath = (path: string): string => plainQuoted(path, 4096)

/** The housekeeping answers of the projects area: git state and file search */
export const PROJECT_HOUSEKEEPING_TEXTS = {
  git: ({ label, path, status, origin }) => {
    const g = status.git
    if (status.unreachable) return `${label}: its machine cannot be reached just now, so its git state is not known.`
    // The host says no git state for a folder that is no repository
    if (!g) return `${label}: ${shownPath(path)} is not a git repository.`
    if (g.denied) return `${label}: the folder cannot be read (access was refused).`
    const changed = g.unknown ? 'changes not counted' : `${plural(g.changedFiles, 'changed file')}${g.more ? ' or more' : ''}`
    return `${label}: on the branch ${shown(g.branch)}, ${changed}${origin ? `; origin ${shown(origin)}` : '; no origin'}.`
  },
  queryMissing: 'Give query: part of a file name to look for.',
  queryHidden: 'query has a control or formatting character in it; give it as plain text.',
  files: ({ label, query, paths }) =>
    paths.length ? [`${plural(paths.length, 'file')} of ${label} match ${shown(query)}:`, ...paths.map((p) => `- ${shownPath(p)}`)].join('\n') : `No file of ${label} matches ${shown(query)}.`,
} satisfies Partial<HousekeepingTexts>

/** How many rows of a list name their items; the rest are counted */
const ROWS = 50

/** The first rows of a list, then how many more */
export function rows<T>(items: readonly T[], line: (t: T) => string): string[] {
  return [...items.slice(0, ROWS).map(line), ...(items.length > ROWS ? [`- and ${items.length - ROWS} more`] : [])]
}

/** The trust answers of the projects area: the projects, their trust, and the consents between them */
export const PROJECT_TRUST_TEXTS = {
  projects: (all) => {
    const away = awayLine(all, 'the projects')
    if (!all.projects.length) return ['No project is registered. add_project and create_project make one.', ...away].join('\n')
    const line = (p: (typeof all.projects)[number]) =>
      `- ${projectPlace(p, all.machines)}: ${shownPath(p.path)}; ${p.trusted ? 'trusted' : 'untrusted'}${p.unreachable ? ' (its machine is not reachable: as last known)' : ''}`
    return [`${all.projects.length} ${all.projects.length === 1 ? 'project' : 'projects'} (set_project_trust changes trust):`, ...rows(all.projects, line), ...away].join('\n')
  },
  projectUnreachable: (label) => `The machine of ${label} cannot be reached just now, so its trust is not changed from here; list_projects shows it as last known.`,
  alreadyTrusted: (label, trusted) => `${label} is already ${trusted ? 'trusted' : 'untrusted'}; nothing changed.`,
  appsNotListed: (label) => `The apps of ${label} could not be listed just now (its machine did not answer for them), so its trust is not changed from here: the card has to name what trusting covers.`,
  movedTrust: (label) => `${label} is not in the folder the card named any more, so nothing was trusted. Ask again to show the person where it is now.`,
  movedUntrust: (label) => `${label} is not in the folder the card named any more, so nothing was changed.`,
  unreachableAfter: (label, notDone) => `The machine of ${label} could not be reached after the card was answered, so nothing was ${notDone}.`,
  trustedWhileCard: (label) => `${label} was trusted while the card stood; nothing more changed.`,
  appsNotListedAgain: (label) => `The apps of ${label} could not be listed again after the card was answered, so nothing was trusted.`,
  appsChanged: (label) => `The apps of ${label} changed while the card stood, so it is not what the card named and nothing was trusted. Ask again to show the person its apps as they are now.`,
  trusted: (label) => `${label} is trusted now: its apps may run and its settings apply.`,
  untrustedWhileCard: (label) => `${label} was untrusted while the card stood; nothing more changed.`,
  untrusted: (label) =>
    `${label} is untrusted now: its apps stop and attach nowhere, and its sessions stop (an idle one now, a busy one when its turn ends) and cannot start until it is trusted again. set_project_trust with trusted true asks the person to trust it again.`,
  noConsent: ({ from, to, kind }) => `No remembered consent lets ${shown(from)} ${consentWords(kind)} ${shown(to)}; list_app_grants lists them.`,
  consentsMatch: (n) => `${n} remembered consents match; give the project ids list_app_grants shows.`,
  revoked: (c) => `Revoked: ${shown(c.fromName)} may no longer ${consentWords(c.kind)} ${shown(c.toName)} unasked; the next time it does, the person is asked again.`,
} satisfies Partial<TrustTexts>
