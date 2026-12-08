import { declare, type Declaration } from '../rpc/declare.js'
import { HUB } from '../links/routes.js'
import { rpcError } from '../kernel/rpc-error.js'
import type { MailAcross } from './across.js'
import type { MailPerson } from './person.js'
import type { CallContext } from '../transport/server.js'

/** The RPC methods of mail (docs/architecture.md §2): what the limited credential may do with each, how it reaches a linked machine, and its handler */

/**
 * What the handlers reach: the person's side of the mailbox, the mail across hosts, and the hub that offered on a connection (the
 * services of rpc/whole-host.ts `RpcServices` it names; that file takes the assembly, which builds this module)
 */
type MailContext = {
  mailPerson?: Pick<MailPerson, 'inbox' | 'read' | 'answer' | 'done'>
  mailAcross?: Pick<MailAcross, 'fromHub' | 'rows' | 'moveFromHub'>
  hubs?: { on?(client: number): { id: string; name: string } | undefined }
}

const requireMail = (mail: MailContext['mailPerson']): NonNullable<MailContext['mailPerson']> => {
  if (!mail) throw rpcError('The mailbox is unavailable on this host')
  return mail
}

/** The hub that offered on the calling connection (`host.hubOffer`), with the mail across hosts, or a refusal saying what only it `does` */
function offeredHub({ hubs, mailAcross }: MailContext, ctx: CallContext | undefined, does: string) {
  const hub = ctx ? hubs?.on?.(ctx.client) : undefined
  if (!mailAcross || !hub) throw rpcError(`Only a hub that offered on this connection ${does}`)
  return { hub, mailAcross }
}

export const DECLARATIONS: readonly Declaration<MailContext>[] = [
  declare('mail.inbox', {
    // The person's side of the mailbox (#1347): what the person writes and decides is theirs by who is asking, so only a
    // window holding the token speaks as them. An agent's mail goes through its own tool channel (the bridge's), never here
    rights: 'window',
    // The mailbox is the hub's: a linked machine's mail reaches it there (slice 4 of #1347)
    route: HUB,
    handler: async ({ before }, { mailPerson }) => requireMail(mailPerson).inbox(before),
  }),
  declare('mail.read', {
    // Every session's tasks, mail the caller may not be in: the person's window alone reads them (owner, 2026-11-14)
    rights: 'window',
    // Every machine's open work in one list (#2268, router.ts); a machine's mail opens there (`<machine>.<mail id>`): reply and Done are the hub's mailbox's
    route: { kind: 'chain', result: (r, q) => q.mailOpened(r) },
    handler: async ({ id }, { mailPerson }) => requireMail(mailPerson).read(id),
  }),
  declare('mail.answer', {
    rights: 'window',
    route: HUB,
    handler: async ({ id, text, choice }, { mailPerson }) => requireMail(mailPerson).answer(id, text, choice),
  }),
  declare('mail.done', {
    rights: 'window',
    route: HUB,
    handler: async ({ id }, { mailPerson }) => {
      requireMail(mailPerson).done(id)
      return { ok: true as const }
    },
  }),
  declare('host.mail', {
    // From a hub that offered on the same connection only (its handler), as `host.hubOffer` (#2067 item 2)
    rights: 'link',
    // Mail from a hub to this host's sessions, and what became of mail that crossed (#2067 item 2): answered here, never passed on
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
