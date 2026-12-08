import type { NormalizedEvent } from '@cc/protocol'
import type { Store } from '../dev-services/store.js'
import type { ReverseCallTable } from '../links/reverse-calls.js'
import { hostMail, mailReverse, mailSessionsOf, type MailSessionsSource } from './host-mail.js'
import { mailPeers } from './mail-peers.js'
import type { MailSessionsView } from './mail-sessions.js'
import type { MailTexts } from './mail-texts.js'
import { MailPerson, personSessions } from './person.js'

/** What the host's mailbox is made with */
export type MailHostDeps = {
  store: Store
  /** The sessions mail is read from and wakes */
  sessions: MailSessionsSource & { readonly mail: { readonly view: Pick<MailSessionsView, 'hooks'> } }
  /** This host's mail id (`hubSelfId`) */
  hostId: string
  texts: MailTexts
  /** Where a change of the person's mail goes to the screens */
  push: (e: NormalizedEvent) => void
}

/** The linked machines and hubs, once the links exist, that mail crosses (#2067 items 2 and 3, docs/plans/linked-mail.md §5 to §8) */
export type MailAcrossDeps = Omit<Parameters<typeof mailPeers>[0], 'hostId'> & { reverse: Pick<ReverseCallTable, 'onReverse'> }

/** The host's mailbox, its person's side, and mail across the linked machines */
export type MailHost = ReturnType<typeof mailHost>

/**
 * The mailbox (docs/plans/mailbox.md, M3a): messages addressed to parties, the reach and the one hold, the turns and guards, the delivery that
 * wakes a receiver with its mail and the version-1 tool mapped onto the message service. Delivery starts once the host is ready (`afterReady`).
 */
export function mailHost(deps: MailHostDeps) {
  const { store, sessions } = deps
  const mail = hostMail(store, mailSessionsOf(sessions), { hostId: deps.hostId, texts: deps.texts })
  sessions.mail.view.hooks.set(mail.hooks)
  // The person's side of the mailbox (design §8): the window reads and writes mail through the host's one mailbox
  const person = new MailPerson(mail.mailbox, store.mailbox, {
    session: personSessions((id) => {
      const s = sessions.table.sessionInfo(id)
      return s ? { name: s.name, state: s.state } : undefined
    }, mail),
    across: mail.across,
  })
  mail.mailbox.onChange((c) => deps.push(person.changeEvent(c)))
  return {
    mailbox: mail.mailbox,
    across: mail.across,
    delivery: mail.delivery,
    afterReady: () => mail.afterReady(),
    person,
    /** The linked machines and hubs, once they exist: every session on a machine mails every session this hub reaches, and finds them */
    linked({ reverse, ...peers }: MailAcrossDeps): void {
      mailReverse(reverse, mail.across)
      mail.across.linkUp(mailPeers({ ...peers, hostId: deps.hostId }))
    },
  }
}
