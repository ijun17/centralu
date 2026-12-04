import type { CardTexts } from '../sessions/host-cards.js'

/* What an agent reads of a card's answer, worded here from the facts the host cards pass (sessions/host-cards.ts) */

export const CARD_TEXTS: CardTexts = {
  contentChanged: (names) =>
    `${names.join(', ')} changed while the card stood, so it is not what the card showed and nothing was done. Ask again to show the person how it is now.`,
}
