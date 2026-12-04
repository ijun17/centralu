import { call, FILL } from '../call-shape.js'
import type { CompactTexts } from '../sessions/context-nudges.js'
import { COMPACT_FLOOR_TOKENS } from '../sessions/self-compaction.js'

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
  notKnown: 'This session is not known to Centralu.',
  noCommand: 'This tool has no compact command, so Centralu cannot compact this conversation. Nothing was asked; carry on as usual.',
  thenTooLong: (length, max) => `\`then\` is ${length} characters, over the ${max} a request takes. Nothing was asked: put the plan in a file and name it in a shorter \`then\`.`,
  refusedAgain: (why) => `Not compacted (${why}); nothing has changed since your last request, so no new turn is made for it. Continue in this turn.`,
  joined: ({ focus, then }) => {
    const own = { new: 'Your `then` goes after it.', replaces: 'Your `then` replaces the earlier one and goes after it.', dropped: 'The earlier `then` is dropped: this call has none.', none: 'Nothing more is asked.' }[then]
    const next = then === 'new' || then === 'replaces'
    return `A compaction is already on its way, asked for earlier, so none is asked for again${focus ? ' and the focus line comes too late for it' : ''}. ${own}${next ? ' End your turn now.' : ''}`
  },
  asked: ({ then, aside, replaced }) => {
    const after = then
      ? `The next turn starts from the summary with your \`then\`${aside ? " (the focus line at its head: this tool's compact takes none)" : ''}. If nothing is compacted, \`then\` still comes as your next turn, with a line saying why. End your turn now.`
      : `The next turn starts from the summary.${aside ? " This tool's compact takes no focus, so the focus line is not applied." : ''} Finish and answer as usual.`
    const text = `Centralu compacts this conversation when the current turn ends, never in the middle of one, if the context is then over ${COMPACT_FLOOR_TOKENS / 1000}k tokens. ${after}`
    if (!replaced) return text
    const parts = [replaced.focus ? 'the focus line' : null, replaced.then ? '`then`' : null].filter(Boolean)
    return `Already asked${parts.length ? ` (${parts.join(' and ')} ${parts.length > 1 ? 'are' : 'is'} replaced)` : ''}. ${text}`
  },
  stepTurn: ({ why, ahead, focusAside, then }) =>
    [
      why === null
        ? '[Centralu] Notice: The compaction you asked for is done. This is the step you set with `then`.'
        : `[Centralu] Notice: Your request to compact did not compact the conversation (${why}), so it is as it was. This is the step you set with \`then\`. Asking again before anything changed gets the same answer.`,
      ...(ahead ? ['A message from the person ran before the compaction and came first: what they asked weighs more than this step.'] : []),
      ...(focusAside ? [`This tool's compact takes no focus. What you asked the summary to keep: ${focusAside}`] : []),
      '',
      then,
    ].join('\n'),
  stepNotSent: (then, why, done) =>
    done
      ? `[Centralu] Notice: The compaction you asked for is done, but your \`then\` was not sent (${why}). It was: ${then}`
      : `[Centralu] Notice: Your request to compact did not compact (${why}), so your \`then\` was not sent. It was: ${then}`,
  stepNotTaken: (then, why) =>
    `[Centralu] Notice: ${why === null ? 'The compaction you asked for is done' : `Your request to compact did not compact (${why})`}, but the session could not take your \`then\`. If you were not continued, go on with it yourself. It was: ${then}`,
  hostChanged: (then, how) =>
    `[Centralu] Notice: Centralu changed hosts while your request to compact was pending (${how}), so it cannot tell whether the conversation was compacted or your \`then\` was sent. If you were not continued, go on with it yourself. It was: ${then}`,
}
