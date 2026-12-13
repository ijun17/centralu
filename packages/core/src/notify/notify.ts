import { DEFAULT_NOTIFY_POLICY, readNotifyPolicy, type MailParty, type NotifyPolicy, type SessionState } from '@cc/protocol/client'
import { partyName } from '../inbox/mail-party.js'

export { DEFAULT_NOTIFY_POLICY, readNotifyPolicy, type NotifyPolicy }

export type NotifyRequest = { kind: 'approval' | 'mail'; sessionId?: string; title: string; body: string }

export type NotifyContext = {
  appFocused: boolean
  policy?: NotifyPolicy
}

export function notificationFor(
  session: { id: string; name: string; state: SessionState },
  prevState: SessionState,
  ctx: NotifyContext,
): NotifyRequest | null {
  const policy = policyNow(ctx)
  if (!policy || session.state === prevState) return null

  if (session.state === 'waiting_approval' && policy.approval) {
    return { kind: 'approval', sessionId: session.id, title: 'Awaiting approval', body: `${session.name} — agent is blocked, waiting` }
  }
  return null
}

export function mailNotification(arrived: { from: MailParty; needsReply: boolean; preview: string }, ctx: NotifyContext): NotifyRequest | null {
  if (!policyNow(ctx)) return null
  return { kind: 'mail', title: `${arrived.needsReply ? 'Question' : 'Mail'} from ${partyName(arrived.from)}`, body: arrived.preview }
}

function policyNow(ctx: NotifyContext): NotifyPolicy | null {
  const policy = ctx.policy ?? DEFAULT_NOTIFY_POLICY
  return ctx.appFocused && !policy.whenFocused ? null : policy
}

export function badgeCount(counts: { approval: number; error: number }): number {
  return counts.approval + counts.error
}
