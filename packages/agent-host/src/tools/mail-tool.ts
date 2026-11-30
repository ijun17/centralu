import { z } from 'zod'
import type { MailToolArgs } from '../mail/tool.js'
import type { ActionSpec, ToolSpec } from './action-tool.js'
import { refuse } from './answer.js'
import type { ToolContext } from './context.js'

const THREAD = z.string().describe("a message's id, as your mail or a notice gave it")

/** Every action runs on the mailbox (mail/tool.ts), which checks who the caller may write to */
const mailbox = (args: MailToolArgs, ctx: ToolContext) => ctx.ops.mail?.(args, ctx.signal) ?? refuse('done', 'the mailbox is not available in this session.')

const ACTIONS: readonly ActionSpec<ToolContext>[] = [
  {
    name: 'read',
    summary: 'one thread, or your unread mail',
    args: z.object({ thread: THREAD.optional() }),
    run: (a, ctx) => {
      const { thread } = a as { thread?: string }
      return mailbox(thread ? { action: 'read', thread } : { action: 'inbox' }, ctx)
    },
  },
  {
    name: 'send',
    summary: 'to "person", "assistant", "parent" or a session id',
    args: z.object({
      to: z.string().describe('"person", "assistant", "parent" (the session that started you) or a session id'),
      text: z.string(),
      kind: z.string().optional().describe('"question" asks and waits for the answer; "note" needs no reply'),
      choices: z.array(z.string()).optional().describe('with kind "question" to the person: 2 to 6 short answers to pick from'),
      cite: z.boolean().optional().describe('to "assistant": only when the person\'s last message here asked for this'),
    }),
    example: { to: 'person', text: 'Merge now or wait for the review?', kind: 'question', choices: ['Merge now', 'Wait'] },
    run: (a, ctx) => mailbox({ action: 'send', ...(a as Omit<MailToolArgs, 'action'>) }, ctx),
  },
  {
    name: 'reply',
    summary: 'answer a message',
    args: z.object({ thread: THREAD, text: z.string(), cite: z.boolean().optional() }),
    run: (a, ctx) => mailbox({ action: 'reply', ...(a as Omit<MailToolArgs, 'action'>) }, ctx),
  },
  {
    name: 'handled',
    summary: 'a message that needs nothing from you',
    args: z.object({ thread: THREAD }),
    run: (a, ctx) => mailbox({ action: 'handled', ...(a as { thread: string }) }, ctx),
  },
]

export const MAIL_TOOL: ToolSpec<ToolContext> = {
  name: 'mail',
  purpose:
    'Use this for every message between sessions and the person. To give a session work, send it; to ask the person, send kind "question" with choices. A sent task is answered by a reply or when the session ends its turn, and you are woken then.',
  actions: ACTIONS,
}
