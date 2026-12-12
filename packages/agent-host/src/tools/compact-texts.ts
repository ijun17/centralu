import { notice } from '../kernel/notice.js'
import { call, FILL } from '../kernel/call-shape.js'
import type { CompactOutcome, CompactTexts } from '../sessions/context/port.js'

/*
 * What the compaction module tells a session about its context (design §13 W25), worded here from the facts it passes
 * (sessions/context/context-nudges.ts), as the mailbox's `MailTexts` and a start's `StartTexts` are
 */

const COMPACT_CALL = call('sessions', 'compact', { then: FILL })

const notCompacted: CompactTexts['notCompacted'] = ({ used, floor }) =>
  used === null
    ? 'no size of the context was read since the last compaction, so it could not be told to be over the floor'
    : `the context was ${Math.round(used / 1000)}k tokens, under the ${floor / 1000}k floor`

export const COMPACT_TEXTS: CompactTexts = {
  contextFilling: ({ second, percent, used, point }) =>
    second && point !== null
      ? notice(`Your context is now about ${percent}% full (${used}), and the tool compacts it by itself in the middle of work at ${Math.round(point * 100)}%. When the current step is done, at the latest, call ${COMPACT_CALL} with then set to what you do next, and end your turn; do not stop what you are doing for it.`)
      : notice(`Your context is now about ${percent}% full (${used}). When this step of the work is done, call ${COMPACT_CALL} with then set to what you do next, and end your turn, so the next step starts from a summary; do not stop what you are doing for it.`),
  notCompacted,
  toldLine: (percent) => `Centralu told it its context is ${percent}% full: call ${COMPACT_CALL} with then set to its next step`,
  stepTurn: ({ why, ahead, focusAside, then }) =>
    [
      why === null
        ? notice('The compaction you asked for is done. This is the step you set with `then`.')
        : notice(`Your request to compact did not compact the conversation (${why}), so it is as it was. This is the step you set with \`then\`. Asking again before anything changed gets the same answer.`),
      ...(ahead ? ['A message from the person ran before the compaction and came first: what they asked weighs more than this step.'] : []),
      ...(focusAside ? [`This tool's compact takes no focus. What you asked the summary to keep: ${focusAside}`] : []),
      '',
      then,
    ].join('\n'),
  stepNotSent: (then, why, done) =>
    done
      ? notice(`The compaction you asked for is done, but your \`then\` was not sent (${why}). It was: ${then}`)
      : notice(`Your request to compact did not compact (${why}), so your \`then\` was not sent. It was: ${then}`),
  stepNotTaken: (then, why) =>
    notice(`${why === null ? 'The compaction you asked for is done' : `Your request to compact did not compact (${why})`}, but the session could not take your \`then\`. If you were not continued, go on with it yourself. It was: ${then}`),
  hostChanged: (then, how) =>
    notice(`Centralu changed hosts while your request to compact was pending (${how}), so it cannot tell whether the conversation was compacted or your \`then\` was sent. If you were not continued, go on with it yourself. It was: ${then}`),
}

/** What the sessions tool's compact answers (design §10), worded from the fact the request came to */
export function compactAnswer(o: CompactOutcome): { text: string; isError?: true } {
  switch (o.state) {
    case 'not_known':
      return { text: 'This session is not known to Centralu.', isError: true }
    case 'no_command':
      return { text: 'This tool has no compact command, so Centralu cannot compact this conversation. Nothing was asked; carry on as usual.', isError: true }
    case 'then_too_long':
      return { text: `\`then\` is ${o.length} characters, over the ${o.max} a request takes. Nothing was asked: put the plan in a file and name it in a shorter \`then\`.`, isError: true }
    case 'under_floor':
      return { text: `Not compacted: the context is ${Math.round(o.used / 1000)}k tokens, under the ${o.floor / 1000}k floor. Continue in this turn; ask again when it is over.` }
    case 'refused_again':
      return { text: `Not compacted (${notCompacted(o)}); nothing has changed since your last request, so no new turn is made for it. Continue in this turn.` }
    case 'joined': {
      const own = { new: 'Your `then` goes after it.', replaces: 'Your `then` replaces the earlier one and goes after it.', dropped: 'The earlier `then` is dropped: this call has none.', none: 'Nothing more is asked.' }[o.then]
      const next = o.then === 'new' || o.then === 'replaces'
      return { text: `A compaction is already on its way, asked for earlier, so none is asked for again${o.focus ? ' and the focus line comes too late for it' : ''}. ${own}${next ? ' End your turn now.' : ''}` }
    }
    case 'asked': {
      const after = o.then
        ? `The next turn starts from the summary with your \`then\`${o.aside ? " (the focus line at its head: this tool's compact takes none)" : ''}. If nothing is compacted, \`then\` still comes as your next turn, with a line saying why. End your turn now.`
        : `The next turn starts from the summary.${o.aside ? " This tool's compact takes no focus, so the focus line is not applied." : ''} Finish and answer as usual.`
      const text = `Centralu compacts this conversation when the current turn ends, never in the middle of one, if the context is then over ${o.floor / 1000}k tokens. ${after}`
      if (!o.replaced) return { text }
      const parts = [o.replaced.focus ? 'the focus line' : null, o.replaced.then ? '`then`' : null].filter(Boolean)
      return { text: `Already asked${parts.length ? ` (${parts.join(' and ')} ${parts.length > 1 ? 'are' : 'is'} replaced)` : ''}. ${text}` }
    }
  }
}
