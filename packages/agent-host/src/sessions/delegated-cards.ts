import { createHash } from 'node:crypto'

/**
 * Cards in a session another session gave work (docs/plans/mailbox.md §10.6.4): the giver is told once and can read the card,
 * but only the person answers it (#2633). The rules live in `RoutedCards` (routed-cards.ts); this module holds a card's handle.
 */

/** The handle a card is read and told by: the request id and a digest of the turn and the card. An adapter's request ids restart in a new process, so one id can name a new card (#676) */
export function cardHandle(turnId: string, requestId: string, content: unknown): string {
  const digest = createHash('sha256').update(`${turnId}\0${requestId}\0${JSON.stringify(content)}`).digest('hex').slice(0, 8)
  return `${requestId}.${digest}`
}
