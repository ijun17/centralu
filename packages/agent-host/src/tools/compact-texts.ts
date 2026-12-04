import { call, FILL } from '../call-shape.js'
import type { CompactTexts } from '../sessions/context-nudges.js'

/*
 * What the compaction module tells a session about its context (design §13 W25), worded here from the facts it passes
 * (sessions/context-nudges.ts), as the mailbox's `MailTexts` and a start's `StartTexts` are
 */

const COMPACT_CALL = call('sessions', 'compact', { then: FILL })

export const COMPACT_TEXTS: CompactTexts = {
  contextFilling: ({ second, percent, used, point }) =>
    second && point !== null
      ? `[Centralu] Notice: Your context is now about ${percent}% full (${used}), and the tool compacts it by itself in the middle of work at ${Math.round(point * 100)}%. When the current step is done, at the latest, call ${COMPACT_CALL} with then set to what you do next, and end your turn; do not stop what you are doing for it.`
      : `[Centralu] Notice: Your context is now about ${percent}% full (${used}). When this step of the work is done, call ${COMPACT_CALL} with then set to what you do next, and end your turn, so the next step starts from a summary; do not stop what you are doing for it.`,
  toldLine: (percent) => `Centralu told it its context is ${percent}% full: call ${COMPACT_CALL} with then set to its next step`,
}
