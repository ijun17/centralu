import { createHash } from 'node:crypto'
import { call } from '../tools/answer.js'
import { shortId } from '../tools/session-ref.js'

/**
 * Cards in a session another session gave work (docs/plans/mailbox.md §10.6.4): a session P has work open in session A (ask_project, start_agent,
 * an answer to A's question about its task), and A raised a card. P is told once and can read the card, but only the person answers it (#2633): a child that needs P's
 * decision asks it by mail, and P answers that mail or asks the person. The rules live in `RoutedCards` (routed-cards.ts); this module holds the
 * pure parts: a card's handle and the words P is told with.
 */

/**
 * The handle a card is read and told by: the request id, and a digest of the turn and of what the card asks. An adapter's request ids start
 * again in a new process, so the same id can name a new card in the same session; its handle differs, and a notice of the earlier card is not
 * taken for the new one (#676).
 */
export function cardHandle(turnId: string, requestId: string, content: unknown): string {
  const digest = createHash('sha256').update(`${turnId}\0${requestId}\0${JSON.stringify(content)}`).digest('hex').slice(0, 8)
  return `${requestId}.${digest}`
}

/** What a giver is told of a card in work it gave, wherever it reads one: it waits on the person, who alone answers it, and where it shows */
export function waitsOnPerson(sessionId: string): string {
  return `${call('sessions', 'read', { sessionId: shortId(sessionId) })} shows it. Only the person answers a card; tell them if it matters for your work.`
}

/**
 * What a giver of a session's work is told when a card comes up there (docs/plans/mailbox.md §10.6.4): one notice, marked as from that session.
 * Never the card's text: that is the session's, and the giver reads it with sessions read, not in the person's seat
 */
export function cardNotice(kind: 'question' | 'approval', sessionId: string): string {
  const head = kind === 'question'
    ? '[Centralu] The session you gave work to is asking the person a question.'
    : "[Centralu] The session you gave work to is waiting on the person's approval."
  return `${head}
sourceSessionId: ${sessionId}
${waitsOnPerson(sessionId)}`
}
