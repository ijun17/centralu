import { z } from 'zod'
import type { TrashRequest } from '../../sessions/trash-flow.js'
import { call, FILL } from '../../call-shape.js'
import type { ToolContext } from '../context.js'
import { answered, command } from './command.js'

/*
 * The session archive (#1219). Listing, restoring and moving subagent steps there act at once; deleting for good waits
 * for the person's card naming what goes. The flow writes each answer.
 */

const ARCHIVED_ID = z.string().describe('The id list_archive gives.')
const WHAT = z.enum(['session', 'steps']).optional()

const flow = (req: TrashRequest, ctx: ToolContext) => answered(ctx.ops.trash?.(req, ctx.signal), 'This session cannot manage the session archive.')

export const ARCHIVE = [
  command('archive', {
    name: 'list_archive',
    about: 'Lists the session archive: archived sessions, kept app runs, archived subagent steps, and sessions whose subagent steps could be archived.',
    args: z.object({}),
    run: (_a, ctx) => flow({ action: 'list' }, ctx),
  }),
  command('archive', {
    name: 'restore_archived',
    about: 'Brings a session back from the session archive, or (what "steps") puts its archived subagent steps back under their cards. No card.',
    args: z.object({ sessionId: ARCHIVED_ID, what: WHAT }),
    run: ({ sessionId, what }, ctx) => flow({ action: 'restore', sessionId: sessionId.trim(), what: what ?? 'session' }, ctx),
  }),
  command('archive', {
    name: 'archive_subagent_steps',
    about: "Archives a live session's subagent steps (its conversation stays); restore_archived brings them back. No card.",
    args: z.object({ sessionId: ARCHIVED_ID }),
    run: ({ sessionId }, ctx) => flow({ action: 'archive_steps', sessionId: sessionId.trim() }, ctx),
  }),
  command('archive', {
    name: 'delete_session',
    about:
      `Archives a session, as the window's delete does; restore_archived brings it back. Its worktree and the tool's own conversation file stay. A session you started is archived with ${call('sessions', 'archive', { sessionId: FILL })}. ` +
      'The person approves a card first when moving it drops something restoring does not bring back (a caller waiting for its reply, mail it owes), and always under the safe preset; an idle session nobody waits on is moved with no card, so tell the person what you archived. Refused while the session is working, waiting on the person or has a background job running.',
    args: z.object({ sessionId: z.string().describe(`The session's id, as ${call('sessions', 'find')} gives it.`) }),
    run: ({ sessionId }, ctx) => flow({ action: 'delete_session', sessionId: sessionId.trim() }, ctx),
  }),
  command('archive', {
    name: 'delete_archived',
    about: 'Deletes one archived session, or (what "steps") its archived subagent steps, for good. The person approves a card naming what goes first.',
    args: z.object({ sessionId: ARCHIVED_ID, what: WHAT }),
    run: ({ sessionId, what }, ctx) => flow({ action: 'delete', sessionId: sessionId.trim(), what: what ?? 'session' }, ctx),
  }),
  command('archive', {
    name: 'delete_all_archived',
    about: 'Deletes everything listed in the session archive for good, kept app runs included. The person approves a card naming what goes first.',
    args: z.object({}),
    run: (_a, ctx) => flow({ action: 'empty' }, ctx),
  }),
]
