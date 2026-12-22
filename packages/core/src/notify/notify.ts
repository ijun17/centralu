import { DEFAULT_NOTIFY_POLICY, readNotifyPolicy, type MailParty, type NotifyPolicy } from '@cc/protocol/client'
import { partyName } from '../inbox/mail-party.js'

export { DEFAULT_NOTIFY_POLICY, readNotifyPolicy, type NotifyPolicy }

export type NotifyRequest = { title: string; body: string }

export type NotifyContext = {
  appFocused: boolean
  policy?: NotifyPolicy
}

type ArrivedMail = { from: Pick<MailParty, 'kind' | 'name' | 'address'>; needsReply: boolean }

export const mailTitle = (m: ArrivedMail): string => `${m.needsReply ? 'Question' : 'Mail'} from ${partyName(m.from)}`

export function mailNotification(arrived: ArrivedMail & { preview: string }, { appFocused, policy = DEFAULT_NOTIFY_POLICY }: NotifyContext): NotifyRequest | null {
  if (!policy.approval || (appFocused && !policy.whenFocused)) return null
  return { title: mailTitle(arrived), body: arrived.preview }
}
