import { saidState, type NormalizedEvent } from '@cc/protocol'
import type { Store } from '../dev-services/store.js'
import type { ReverseCallTable } from '../links/reverse-calls.js'
import { hostMail, mailReverse, mailSessionsOf, type MailSessionsSource } from './host-mail.js'
import { mailPeers } from './mail-peers.js'
import type { MailSessionsView } from './mail-sessions.js'
import type { MailTexts } from './mail-texts.js'
import { MailPerson, personSessions } from './person.js'

export type MailHostDeps = {
  store: Store
  sessions: MailSessionsSource & { readonly mail: { readonly view: Pick<MailSessionsView, 'hooks'> } }
  hostId: string
  texts: MailTexts
  push: (e: NormalizedEvent) => void
  sweepSecrets: () => Promise<void>
}

export type MailAcrossDeps = Parameters<typeof mailPeers>[0] & { reverse: Pick<ReverseCallTable, 'onReverse'> }

export function mailHost(deps: MailHostDeps) {
  const { store, sessions } = deps
  const mail = hostMail(store, mailSessionsOf(sessions), { hostId: deps.hostId, texts: deps.texts, delivery: { secrets: { sweep: deps.sweepSecrets } }, schedulesChanged: () => deps.push({ type: 'schedules_changed' }) })
  sessions.mail.view.hooks.set(mail.hooks)
  const party = personSessions((id) => {
    const s = sessions.table.sessionInfo(id)
    return s ? { name: s.name, state: saidState(s) } : undefined
  }, mail)
  const person = new MailPerson(mail.mailbox, store.mailbox, { session: party, across: mail.across })
  mail.mailbox.onChange((c) => deps.push(person.changeEvent(c)))
  return {
    mailbox: mail.mailbox,
    across: mail.across,
    delivery: mail.delivery,
    schedules: mail.schedules,
    sent: mail.sent,
    afterReady: () => mail.afterReady(),
    person,
    party,
    linked({ reverse, ...peers }: MailAcrossDeps): void {
      mailReverse(reverse, mail.across)
      mail.across.linkUp(mailPeers(peers))
    },
  }
}
