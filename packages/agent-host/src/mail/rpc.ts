import { declare, type Declaration } from '../rpc/declare.js'
import { DECLARATIONS as schedules, type SchedulesContext } from './schedules-rpc.js'
import { HUB } from '../links/routes.js'
import { rpcError, requireService } from '../kernel/rpc-error.js'
import type { MailAcross } from './across.js'
import type { MailPerson } from './person.js'
import type { CallContext } from '../transport/server.js'

type MailContext = {
  mailPerson?: Pick<MailPerson, 'inbox' | 'read' | 'peek' | 'answer' | 'done'>
  mailAcross?: Pick<MailAcross, 'fromHub' | 'rows' | 'moveFromHub'>
  hubs?: { on?(client: number): { id: string; name: string } | undefined }
}

const NO_MAIL = 'The mailbox is unavailable on this host'

function offeredHub({ hubs, mailAcross }: MailContext, ctx: CallContext | undefined, does: string) {
  const hub = ctx ? hubs?.on?.(ctx.client) : undefined
  if (!mailAcross || !hub) throw rpcError(`Only a hub that offered on this connection ${does}`)
  return { hub, mailAcross }
}

export const DECLARATIONS: readonly Declaration<MailContext & SchedulesContext>[] = [
  ...schedules,
  declare('mail.inbox', {
    rights: 'window',
    route: HUB,
    handler: async ({ before }, { mailPerson }) => requireService(mailPerson, NO_MAIL).inbox(before),
  }),
  declare('mail.read', {
    rights: 'window',
    route: { kind: 'chain', result: (r, q) => q.mailOpened(r) },
    handler: async ({ id }, { mailPerson }) => requireService(mailPerson, NO_MAIL).read(id),
  }),
  declare('mail.peek', {
    rights: 'window',
    route: { kind: 'chain', result: (r, q) => q.mailPeeked(r) },
    handler: async ({ id }, { mailPerson }) => requireService(mailPerson, NO_MAIL).peek(id),
  }),
  declare('mail.answer', {
    rights: 'window',
    route: HUB,
    handler: async ({ id, text, choice }, { mailPerson }) => requireService(mailPerson, NO_MAIL).answer(id, text, choice),
  }),
  declare('mail.done', {
    rights: 'window',
    route: HUB,
    handler: async ({ id }, { mailPerson }) => {
      requireService(mailPerson, NO_MAIL).done(id)
      return { ok: true as const }
    },
  }),
  declare('host.mail', {
    rights: 'link',
    route: HUB,
    handler: async (p, host, ctx) => {
      const { hub, mailAcross } = offeredHub(host, ctx, 'sends mail here')
      return mailAcross.fromHub(hub, p)
    },
  }),
  declare('host.mailRows', {
    rights: 'link',
    route: HUB,
    handler: async (p, host, ctx) => {
      const { hub, mailAcross } = offeredHub(host, ctx, 'says what became of mail here')
      await mailAcross.rows(p.rows, { hub: hub.id })
      return { ok: true as const }
    },
  }),
  declare('host.mailMove', {
    rights: 'link',
    route: HUB,
    handler: async (p, host, ctx) => {
      const { hub, mailAcross } = offeredHub(host, ctx, 'moves the work it gave here')
      return mailAcross.moveFromHub(hub, p)
    },
  }),
]
