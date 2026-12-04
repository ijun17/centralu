import { createHash } from 'node:crypto'
import { call } from '../tools/answer.js'
import { shortId } from '../tools/session-ref.js'

/**
 * Cards in a session another session gave work (docs/plans/mailbox.md §10.6.4): the giver is told once and can read the card,
 * but only the person answers it (#2633). The rules live in `RoutedCards` (routed-cards.ts); this module holds a card's handle
 * and the words the giver is told with.
 */

/** The handle a card is read and told by: the request id and a digest of the turn and the card. An adapter's request ids restart in a new process, so one id can name a new card (#676) */
export function cardHandle(turnId: string, requestId: string, content: unknown): string {
  const digest = createHash('sha256').update(`${turnId}\0${requestId}\0${JSON.stringify(content)}`).digest('hex').slice(0, 8)
  return `${requestId}.${digest}`
}

/** What a giver is told of a card in work it gave, wherever it reads one */
export function waitsOnPerson(sessionId: string): string {
  return `${call('sessions', 'read', { sessionId: shortId(sessionId) })} shows it. Only the person answers a card; tell them if it matters for your work.`
}

/** What a giver is told when a card comes up in its session's work (docs/plans/mailbox.md §10.6.4): never the card's text, which the giver reads with sessions read */
export function cardNotice(kind: 'question' | 'approval', sessionId: string): string {
  const head = kind === 'question'
    ? '[Centralu] The session you gave work to is asking the person a question.'
    : "[Centralu] The session you gave work to is waiting on the person's approval."
  return `${head}
sourceSessionId: ${sessionId}
${waitsOnPerson(sessionId)}`
}
