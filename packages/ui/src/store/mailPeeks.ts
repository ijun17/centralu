import { errorMessage } from '@cc/protocol/client'
import type { MailItem } from '@cc/protocol/client'
import type { Platform } from '@cc/platform/ports'
import type { AppState } from './state.js'
import type { MailPeek } from './state/mail.js'
import { mailIdsIn, type ChatItem, type FoldFacts } from './transcript.js'

export type Peeks = AppState['mailPeeks']

export const READING: MailPeek = { state: 'reading' }

const PEEK_WAIT_MS = 5_000

const isWithPerson = (m: MailItem): boolean => m.sender.kind === 'person' || m.to.kind === 'person'

export const foldFacts = (views: Record<string, unknown> | undefined, peeks: Peeks, inbox: AppState['mail']): FoldFacts => ({
  hasView: (callId) => !!views?.[callId],
  withPerson: (mailId) => {
    const peek = peeks[mailId]
    return peek?.state === 'read' ? isWithPerson(peek.mail) : !!inbox && [...inbox.waiting, ...inbox.feed].some((m) => m.id === mailId)
  },
})

export const mailUnread = (item: ChatItem, peeks: Peeks): boolean =>
  mailIdsIn([item]).some((id) => (peeks[id] ?? READING).state === 'reading')

async function inTime<T>(answer: Promise<T>): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined
  const late = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error('Reading it took too long')), PEEK_WAIT_MS)
  })
  return Promise.race([answer, late]).finally(() => clearTimeout(timer))
}

export const mailRefused = (e: unknown): boolean => e instanceof Error && 'code' in e && e.code === 'refused'

export async function peekEach(platform: Platform, ids: readonly string[]): Promise<Peeks> {
  const peeks = await Promise.all(
    ids.map(async (id): Promise<[string, MailPeek]> => {
      try {
        return [id, { state: 'read', mail: (await inTime(platform.mail.peek({ id }))).mail }]
      } catch (e) {
        return [id, mailRefused(e) ? { state: 'gone' } : { state: 'failed', reason: errorMessage(e) }]
      }
    }),
  )
  return Object.fromEntries(peeks)
}

export async function mailOfPage(platform: Platform, items: readonly ChatItem[], held: Peeks): Promise<Peeks> {
  const ids = [...new Set(mailIdsIn(items))]
  const known = Object.fromEntries(ids.flatMap((id) => (held[id] && held[id].state !== 'reading' ? [[id, held[id]]] : [])))
  return { ...known, ...(await peekEach(platform, ids.filter((id) => !known[id]))) }
}

const isFinal = (peek: MailPeek | undefined): boolean => peek?.state === 'read' || peek?.state === 'gone'

export const withAnswers = (held: Peeks, answers: Peeks): Peeks => ({
  ...held,
  ...Object.fromEntries(Object.entries(answers).filter(([id]) => !isFinal(held[id]))),
})

export function heldPeeks(s: AppState): Peeks {
  const shown = [...Object.values(s.chat).flatMap(mailIdsIn), ...Object.values(s.replyingTo).map((m) => m.id)]
  const questions = shown.flatMap((id) => {
    const peek = s.mailPeeks[id]
    return peek?.state === 'read' && peek.mail.replyTo ? [peek.mail.replyTo] : []
  })
  const held = new Set([...shown, ...questions])
  return Object.fromEntries(Object.entries(s.mailPeeks).filter(([id, p]) => held.has(id) || (p.state === 'read' && held.has(p.mail.id))))
}
