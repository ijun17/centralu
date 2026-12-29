import { z } from 'zod'
import { GitSource, ProjectId, SessionId } from '../../entities.js'
import { ATTACHMENT_MAX_BASE64, FS_EXISTS_MAX_PATHS, FsResolvePurpose } from '../files.js'
import { machineParam } from '../machine-fields.js'
import { SavedCommand } from '../projects.js'

export const projectsParams = {
  'git.status': z.object({ projectId: ProjectId }),
  'git.diff': z.object({ projectId: ProjectId, path: z.string(), staged: z.boolean().optional() }),
  'git.log': z.object({ projectId: ProjectId, limit: z.number().optional() }),
  'git.commitDetail': z.object({ projectId: ProjectId, sha: z.string() }),
  'git.branches': z.object({ projectId: ProjectId }),
  'git.ignoredEntries': z.object({ projectId: ProjectId }),
  'git.checkout': z.object({ projectId: ProjectId, branch: z.string(), dryRun: z.boolean().optional() }),
  'git.stage': z.object({
    projectId: ProjectId,
    paths: z.array(z.string()),
    unstage: z.boolean().optional(),
  }),
  'git.commit': z.object({ projectId: ProjectId, message: z.string() }),
  'git.push': z.object({ projectId: ProjectId }),
  'git.cancel': z.object({ projectId: ProjectId }),
  'attachments.save': z.object({
    sessionId: SessionId,
    name: z.string(),
    mime: z.string(),
    dataBase64: z.string().max(ATTACHMENT_MAX_BASE64, 'This attachment is too large'),
  }),
  'fs.listDir': z.object({ projectId: ProjectId, path: z.string() }),
  'fs.watch': z.object({ projectId: ProjectId, paths: z.array(z.string()) }),
  'fs.readFile': z.object({ projectId: ProjectId, path: z.string(), sessionId: SessionId.optional() }),
  'fs.exists': z.object({
    projectId: ProjectId,
    paths: z.array(z.string()).max(FS_EXISTS_MAX_PATHS),
    sessionId: SessionId.optional(),
  }),
  'fs.move': z.object({ projectId: ProjectId, from: z.string(), toDir: z.string() }),
  'fs.importFile': z.object({
    projectId: ProjectId,
    toDir: z.string(),
    name: z.string(),
    dataBase64: z.string(),
  }),
  'fs.resolve': z.object({
    projectId: ProjectId,
    path: z.string(),
    purpose: FsResolvePurpose.optional(),
    sessionId: SessionId.optional(),
  }),
  'projects.add': z.object({ path: z.string(), ...machineParam }),
  'projects.inspect': z.object({ path: z.string().max(4096), ...machineParam }),
  'projects.create': z.object({
    name: z.string().max(255),
    parent: z.string().max(4096).optional(),
    source: GitSource.optional(),
    ...machineParam,
  }),
  'places.make': z.object({
    project: z.object({ id: z.string().min(1).max(200), name: z.string().min(1).max(255) }),
    git: z.string().max(2048),
    branch: z.string().min(1).max(255),
    ...machineParam,
  }),
  'projects.createPreview': z.object({
    name: z.string().max(255),
    parent: z.string().max(4096).optional(),
    source: GitSource.optional(),
    ...machineParam,
  }),
  'projects.delete': z.object({ projectId: ProjectId, deleteFiles: z.boolean().optional() }),
  'projects.deleteOutlook': z.object({ projectId: ProjectId }),
  'projects.setFolder': z.object({ projectId: ProjectId, path: z.string().max(4096) }),
  'projects.setTrusted': z.object({ projectId: ProjectId, trusted: z.boolean() }),
  'projects.reorder': z.object({ orderedIds: z.array(z.string()) }),
  'projects.setCommands': z.object({ projectId: ProjectId, commands: z.array(SavedCommand) }),
  'worktrees.setTrunk': z.object({ projectId: ProjectId, baseBranch: z.string() }),
  'projects.setWorktreeSetup': z.object({
    projectId: ProjectId,
    setup: z.object({ command: z.string(), copyFiles: z.array(z.string()) }).nullable(),
  }),
  'projects.list': z.object({ withoutGit: z.boolean().optional() }),
  'projects.gitStatus': z.object({ projectId: ProjectId }),
  'projects.origin': z.object({ projectId: ProjectId }),
  'files.search': z.object({ projectId: ProjectId, query: z.string(), limit: z.number().default(20), sessionId: SessionId.optional() }),
} as const
