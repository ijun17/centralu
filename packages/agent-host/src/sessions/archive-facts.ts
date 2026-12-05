import { errorMessage } from '@cc/protocol'
import { z } from 'zod'
import { asObj } from '../json-value.js'
import { rpcError } from '../rpc-error.js'
import { refusedReason } from './starred.js'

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

export type ArchiveRefusal =
  | z.infer<typeof Known>
  /** Not in the session archive, or no longer a live session (code `session_not_found`) */
  | { reason: 'not_found' }
  /** A refusal word this build does not know (a linked machine's newer one) */
  | { reason: 'other'; word: string }
  /** An error with no reason word: its own text, as the cause */
  | { reason: 'failed'; cause: string }

/** The archive's refusal: the window's sentence, with the fact as its `data` */
export function archiveRefusal(sentence: string, fact: z.infer<typeof Known>) {
  return rpcError(sentence, 'refused', { data: fact })
}

/** What an archive, restore or delete that threw says, as its fact */
export function archiveRefusalOf(e: unknown): ArchiveRefusal {
  const known = Known.safeParse(asObj(e).data)
  if (known.success) return known.data
  if (asObj(e).code === 'session_not_found') return { reason: 'not_found' }
  const word = refusedReason(e)
  return word ? { reason: 'other', word } : { reason: 'failed', cause: errorMessage(e) }
}
