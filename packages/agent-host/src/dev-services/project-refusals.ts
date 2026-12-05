import { FOLDER_NAME_PROBLEMS, GIT_SOURCE_PROBLEMS } from '@cc/protocol'
import { z } from 'zod'
import { failureFactOf, refusedWith, type OtherFailure } from '../rpc-error.js'

/*
 * Why a new project's folder was not made, or a folder not added as a project, as a fact (design §10): the owner throws the
 * dialog's sentence with it (`refusedWith`), and create_project / add_project word it (`PROJECT_CREATION_TEXTS.notDone`).
 */
const Known = z.discriminatedUnion('reason', [
  z.object({ reason: z.literal('bad_name'), name: z.string(), problem: z.enum(FOLDER_NAME_PROBLEMS) }),
  /** A location or folder given that is not a full path */
  z.object({ reason: z.literal('not_full_path'), given: z.string() }),
  /** This host has no default location for a new project */
  z.object({ reason: z.literal('no_default_location') }),
  z.object({ reason: z.literal('no_folder'), path: z.string() }),
  z.object({ reason: z.literal('parent_is_file'), path: z.string() }),
  z.object({ reason: z.literal('name_taken'), name: z.string(), parent: z.string() }),
  /** The folder could not be made, in the OS's words */
  z.object({ reason: z.literal('not_made'), path: z.string(), cause: z.string() }),
  z.object({ reason: z.literal('bad_source'), problem: z.enum(GIT_SOURCE_PROBLEMS), scheme: z.string().optional() }),
  z.object({ reason: z.literal('bad_branch'), branch: z.string() }),
  /** A clone's address gives no folder name, and none was given */
  z.object({ reason: z.literal('no_folder_name') }),
  /** The clone failed: no git, too slow, a sign-in it lacks, no such branch, the host not reached, no repository there, or git's own words */
  z.object({
    reason: z.literal('clone_failed'),
    why: z.enum(['no_git', 'timeout', 'sign_in', 'no_branch', 'unreachable', 'no_repository', 'git']),
    git: z.string(),
    cause: z.string(),
  }),
])

export type ProjectRefusal = z.infer<typeof Known>
export type ProjectFailure = ProjectRefusal | OtherFailure

export const projectRefusal = (sentence: string, fact: ProjectRefusal) => refusedWith(sentence, fact)

/** What a project's creation or addition that threw says, as its fact */
export const projectFailureOf = (e: unknown): ProjectFailure => failureFactOf(Known, e)

/** A refusal a linked machine answered as data (`projects.createPreview`'s `refusal`), as its fact */
export const projectRefusalOf = (data: unknown): ProjectFailure => failureFactOf(Known, { code: 'refused', data })
