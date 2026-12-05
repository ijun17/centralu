import { z } from 'zod'
import { failureFactOf, refusedWith, type OtherFailure } from '../rpc-error.js'

/*
 * Why the session archive did not archive, restore or delete something, as a fact (design §10): the archive throws its sentence for
 * the window with the reason word and its data (`data`, code `refused`, protocol.md §5), the flow reads the fact here, and the
 * MCP module words it (`ARCHIVE_TEXTS.refused`), here or from a linked machine's answer.
 */
const Known = z.discriminatedUnion('reason', [
  /** A restore, a delete for good or an archive of it is under way */
  z.object({ reason: z.literal('busy') }),
  z.object({ reason: z.literal('worktree_removing') }),
  z.object({ reason: z.literal('steps_busy') }),
  /** Its tool cannot delete its own conversation file, which the entry is set to remove */
  z.object({ reason: z.literal('no_file_delete'), tool: z.string() }),
  z.object({ reason: z.literal('folder_unknown') }),
  /** Its project was deleted and the project's folder is gone */
  z.object({ reason: z.literal('project_folder_gone'), path: z.string().nullable() }),
  z.object({ reason: z.literal('another_assistant') }),
  /** Its project folder is gone, so git cannot remove its worktree */
  z.object({ reason: z.literal('repo_gone'), repo: z.string(), path: z.string() }),
  z.object({ reason: z.literal('worktree_not_removed'), path: z.string(), cause: z.string() }),
])

export type ArchiveRefusal = z.infer<typeof Known> | OtherFailure

/** The archive's refusal: the window's sentence, with the fact as its `data` */
export const archiveRefusal = (sentence: string, fact: z.infer<typeof Known>) => refusedWith(sentence, fact)

/** What an archive, restore or delete that threw says, as its fact */
export const archiveRefusalOf = (e: unknown): ArchiveRefusal => failureFactOf(Known, e)
