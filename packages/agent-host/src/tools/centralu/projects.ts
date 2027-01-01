import { z } from 'zod'
import { trimmed, trustedJsonText } from '../../kernel/json-value.js'
import type { HousekeepingTexts } from '../../sessions/archive/index.js'
import { counted } from '../../kernel/tool-answers.js'
import type { TrustTexts } from '../../projects/port.js'
import { awayLine, notPlain } from './words.js'
import { acrossRefused } from '../remote-texts.js'
import { nothingWas } from '../project-texts.js'
import { projectPlace, shown, shownPath } from '../../kernel/place-labels.js'
import { call, FILL } from '../../kernel/call-shape.js'
import { projectLabel } from '../../kernel/session-ref.js'
import { flowAnswer, command } from './command.js'

const PROJECT = z.string().describe('Its name or id, from list_projects.')

const made = (r: { projectId: string; name: string; machine?: string }) => `${projectLabel({ id: r.projectId, name: r.name })}${r.machine ? ` on ${r.machine}` : ''}`

const startIn = (projectId: string) => `Start work in it with ${call('sessions', 'create', { project: projectId, task: FILL })}.`

export const PROJECTS = [
  command('projects', {
    name: 'create_project',
    about:
      'Makes a new project: an empty folder, or a clone of git, in ~/Centralu/projects or in parent. The person approves an empty folder in an untrusted project first; ' +
      'you are told when they answer.',
    asks: (a) => (a.name ? `to create the project ${trustedJsonText(a.name)}` : 'to create a project'),
    args: z.object({
      name: z.string().optional().describe("Folder and project name; with git, the repository's if omitted."),
      parent: z.string().optional().describe('Full path of the folder to make it in.'),
      git: z.string().optional().describe('Repository to clone: https, ssh or user@host:path.'),
      branch: z.string().optional(),
      machine: z.string().optional().describe('A linked machine to make it on, by the name list_machines gives; this computer if omitted.'),
    }),
    run: async (args, ctx) => {
      const folder = args.name ?? ''
      const git = trimmed(args.git)
      if (!folder.trim() && !git) return { text: 'Give a name: the new folder is named by it, and so is the project.', isError: true }
      const parent = trimmed(args.parent)
      const branch = git ? trimmed(args.branch) : undefined
      const source = git ? { git, ...(branch ? { branch } : {}) } : undefined
      const machine = trimmed(args.machine)
      const r = await ctx.projects.createProjectWhere(ctx.sessionId, { name: folder, ...(parent ? { parent } : {}), ...(source ? { source } : {}), ...(machine ? { machine } : {}) }, ctx.signal)
      if (!r.ok) return { text: 'said' in r ? nothingWas('made', acrossRefused(r.said)) : r.error, isError: true }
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
      'showing the machine and the full path; you are told when they answer. A missing path, a file ' +
      'or a folder that is already a project is refused first.',
    asks: (a) => `to add ${trustedJsonText(a.path)} as a project`,
    args: z.object({
      path: z.string().describe("The folder's full path on that machine; ~ is that machine's home."),
      machine: z.string().optional().describe('A linked machine, by the name list_machines gives; this computer if omitted.'),
    }),
    run: async (args, ctx) => {
      const path = trimmed(args.path)
      if (!path) return { text: "Give path: the folder's full path on that machine.", isError: true }
      const machine = trimmed(args.machine)
      const r = await ctx.projects.addFolderWhere(ctx.sessionId, { path, ...(machine ? { machine } : {}) }, ctx.signal)
      if (!r.ok) return { text: 'said' in r ? nothingWas('added', acrossRefused(r.said)) : r.error, isError: true }
      return { text: `Added the folder ${trustedJsonText(r.path)} as the project ${made(r)}. ${startIn(r.projectId)}` }
    },
  }),
  command('projects', {
    name: 'list_projects',
    about: 'Lists the projects with their id, folder, machine and whether each is trusted.',
    args: z.object({}),
    run: (_a, ctx) => flowAnswer(ctx.trust.listProjects()),
  }),
  command('projects', {
    name: 'set_project_trust',
    about: "Trusts a project (its Centralu mini apps run, its settings apply) or takes trust away. The person approves a card first.",
    asks: (a) => `to ${a.trusted ? 'trust' : 'stop trusting'} ${trustedJsonText(a.project)}`,
    args: z.object({ project: PROJECT, trusted: z.boolean() }),
    run: ({ project, trusted }, ctx) => flowAnswer(ctx.trust.projectTrust(ctx.sessionId, project, trusted, ctx.signal)),
  }),
  command('projects', {
    name: 'project_git_status',
    about: "Says a project's branch, how many files changed and its origin. Reads only.",
    args: z.object({ project: PROJECT }),
    run: ({ project }, ctx) => flowAnswer(ctx.housekeeping.gitStatus(project)),
  }),
  command('projects', {
    name: 'search_project_files',
    about: "Finds files of a project by part of their name, as the composer's @ does. Reads only.",
    args: z.object({ project: PROJECT, query: z.string(), limit: z.number().int().optional().describe('1 to 50; 20 by default.') }),
    run: ({ project, query, limit }, ctx) => flowAnswer(ctx.housekeeping.searchFiles(project, query, limit)),
  }),
]

export const PROJECT_HOUSEKEEPING_TEXTS = {
  gitUntrusted: (label) => `${label} is not trusted, so its git state is not read. set_project_trust asks the person to trust it.`,
  git: ({ label, path, status, origin }) => {
    const g = status.git
    if (status.unreachable) return `${label}: its machine cannot be reached just now, so its git state is not known.`
    if (!g) return `${label}: ${shownPath(path)} is not a git repository.`
    if (g.denied) return `${label}: the folder cannot be read (access was refused).`
    const changed = g.unknown ? 'changes not counted' : `${counted(g.changedFiles, 'changed file')}${g.more ? ' or more' : ''}`
    return `${label}: on the branch ${shown(g.branch)}, ${changed}${origin ? `; origin ${shown(origin)}` : '; no origin'}.`
  },
  queryMissing: 'Give query: part of a file name to look for.',
  queryHidden: notPlain('query'),
  files: ({ label, query, paths }) =>
    paths.length ? [`${counted(paths.length, 'file')} of ${label} match ${shown(query)}:`, ...paths.map((p) => `- ${shownPath(p)}`)].join('\n') : `No file of ${label} matches ${shown(query)}.`,
} satisfies Partial<HousekeepingTexts>

const ROWS = 50

export function rows<T>(items: readonly T[], line: (t: T) => string, max = ROWS): string[] {
  return [...items.slice(0, max).map(line), ...(items.length > max ? [`- and ${items.length - max} more`] : [])]
}

export const PROJECT_TRUST_TEXTS = {
  projects: (all) => {
    const away = awayLine(all.away, 'the projects')
    if (!all.projects.length) return ['No project is registered. add_project and create_project make one.', ...away].join('\n')
    const line = (p: (typeof all.projects)[number]) =>
      `- ${projectPlace(p, all.machines)}: ${shownPath(p.path)}; ${p.trusted ? 'trusted' : 'not trusted'}${p.unreachable ? ' (its machine is not reachable: as last known)' : ''}`
    return [`${all.projects.length} ${all.projects.length === 1 ? 'project' : 'projects'} (set_project_trust changes trust):`, ...rows(all.projects, line), ...away].join('\n')
  },
  projectUnreachable: (label) => `The machine of ${label} cannot be reached just now, so its trust is not changed from here; list_projects shows it as last known.`,
  alreadyTrusted: (label, trusted) => `${label} is already ${trusted ? 'trusted' : 'not trusted'}; nothing changed.`,
  appsNotListed: (label) => `The Centralu mini apps of ${label} could not be listed just now (its machine did not answer for them), so its trust is not changed from here: the card has to name what trusting covers.`,
  trusted: (label) => `${label} is trusted now: its Centralu mini apps may run and its settings apply.`,
  untrusted: (label) =>
    `${label} is not trusted now: its Centralu mini apps stop and attach nowhere, and its sessions stop (an idle one now, a busy one when its turn ends) and cannot start until it is trusted again. set_project_trust with trusted true asks the person to trust it again.`,
} satisfies Partial<TrustTexts>
