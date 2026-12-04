import { z } from 'zod'
import { ROLE_WORDS } from '../mail/address.js'
import type { MailToolArgs } from '../mail/tool.js'
import type { ToolOutput } from '../apps/contract.js'
import { action, type ActionSpec, type ToolSpec } from './action-tool.js'
import { call, refuse } from './answer.js'
import { reads, type ToolContext } from './context.js'
import { label, resolve, shortId, unresolvedText } from './session-ref.js'

const THREAD = z.string().describe("a message's id, as your mail or a notice gave it")

/** Every action runs on the mailbox (mail/tool.ts), which checks who the caller may write to */
const mailbox = (args: MailToolArgs, ctx: ToolContext) => ctx.ops.mail?.(args) ?? refuse('done', 'the mailbox is not available in this session.')

/**
 * The address a send goes to (docs/agent-host/tool-profiles.md "Naming a session"): a role word as it is, a session by its
 * id or short id. A name sends nothing and is answered with the sessions it may mean; an archived session is refused, with
 * the session it was handed to when it was. A start request's handle goes on as it is, for the mailbox to judge
 */
function recipient(ctx: ToolContext, to: string): { to: string } | { refused: ToolOutput } {
  const t = to.trim()
  if (ROLE_WORDS.some((r) => r === t.toLowerCase()) || /^ag-/.test(t)) return { to: t }
  const r = resolve(ctx.dir, t, reads(ctx))
  if (!r.ok) return { refused: refuse('sent', unresolvedText(r), r.candidates.length ? 'send to one of them by its id.' : undefined) }
  if (r.heir) return { refused: refuse('sent', `${label(r.session)} was handed off and is archived.`, `send to the session that took over, ${label(r.heir)}.`) }
  if (r.session.archived) return { refused: refuse('sent', `${label(r.session)} is archived and reads no mail.`, `read what it did with ${call('sessions', 'read', { sessionId: shortId(r.session.id) })}.`) }
  return { to: r.session.id }
}

const ACTIONS: readonly ActionSpec<ToolContext>[] = [
  action({
    name: 'read',
    summary: 'one thread, or your unread mail',
    args: z.object({ thread: THREAD.optional() }),
    run: (a, ctx) => {
      const { thread } = a
      return mailbox(thread ? { action: 'read', thread } : { action: 'inbox' }, ctx)
    },
  }),
  action({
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
    run: (a, ctx) => {
      const r = recipient(ctx, a.to)
      return 'refused' in r ? r.refused : mailbox({ action: 'send', ...a, to: r.to }, ctx)
    },
  }),
  action({
    name: 'reply',
    summary: 'answer a message',
    args: z.object({ thread: THREAD, text: z.string(), cite: z.boolean().optional() }),
    run: (a, ctx) => mailbox({ action: 'reply', ...a }, ctx),
  }),
  action({
    name: 'handled',
    summary: 'a message that needs nothing from you',
    args: z.object({ thread: THREAD }),
    run: (a, ctx) => mailbox({ action: 'handled', ...a }, ctx),
  }),
]

export const MAIL_TOOL: ToolSpec<ToolContext> = {
  name: 'mail',
  title: 'messages between agents and the person',
  purpose:
    'Every message between sessions and the person. Mail is never a task: nothing reports at a turn\'s end; only a sessions start task does. Mail that needs a reply, left unanswered while its reader rests, wakes it to reply; the reply wakes you. To ask the person, send kind "question" with choices.',
  actions: ACTIONS,
}
