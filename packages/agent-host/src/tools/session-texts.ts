import { oneLineText } from '@cc/protocol'
import { call, FILL } from '../call-shape.js'
import { notice } from '../notice.js'
import { label, shortId } from '../session-ref.js'
import type { ForkNote, ForkRefused, HandedOffBy, MovedChild, MovedState, ReadStopped, RetryEnded, SessionTexts, StaleId, WakeRefused } from '../sessions/session-texts.js'
import { RATE_LIMITED, SERVER_OVERLOADED } from '../adapters/overloaded.js'
import { appMessageFrame } from './app-messages.js'
import { buildHandoffRecord, shiftPartLines } from './handoff-record.js'
import { scriptMessageFrame } from './script-messages.js'
import { plainQuoted } from '../tool-answers.js'

/*
 * The sessions module's notes and notices that are no tool's answer, worded here from the facts it passes
 * (sessions/session-texts.ts), as the mailbox's `MailTexts` and a start's `StartTexts` are
 */

const sha9 = (sha: string) => sha.slice(0, 9)

function forkNote(f: ForkNote): string {
  switch (f.how) {
    case 'asked':
      return `Forked from ${f.ref}, as asked, at ${sha9(f.sha)}`
    case 'fetched':
      return `Started on ${f.there} at ${sha9(f.sha)}, fetched just now${f.moved ? `; the local ${f.moved.branch} was at ${sha9(f.moved.was)}, with nothing the remote never had, and was moved to it` : ''}`
    case 'local':
      return `Started on the local ${f.branch} at ${sha9(f.sha)}, not compared with a remote: ${f.why ?? 'this repository has no remote'}`
    case 'asRemote':
      return `Started on ${f.branch} at ${sha9(f.sha)}, as ${f.there} has it`
  }
}

const linesOf = (n: number, side: string) => `${n} ${side} ${n === 1 ? 'line' : 'lines'} of this read ${n === 1 ? 'is' : 'are'}`

/** What the new session can do with a piece the handoff moved, by what moved (#693) */
function canText(c: MovedChild): string {
  switch (c.can) {
    case 'read':
      return `It is that project's session: ${call('sessions', 'read', { sessionId: shortId(c.handle) })} shows its answer.`
    case 'stop':
      return `You can stop or archive it, as a session you started: ${call('sessions', 'stop', { sessionId: shortId(c.handle) })}.`
    case 'none':
      return 'You did not start it, so you cannot stop or archive it.'
    case 'card':
      return 'The card stands in your session; if the person allows it, the session it starts is yours.'
    case 'callApp':
      return `Its tools are yours: ${call('app', 'find', { app: c.name })} lists them.`
    case 'reachApp':
      return `It does not carry over (a one-time "Allow once" answer, or a consent that does not apply to you). If you need it, ${call('app', 'find', { app: c.name })} reaches it again.`
    case 'doTask':
      return 'The work is yours to do now: reply to whoever gave it. Read it with the mail tool.'
    case 'answer':
      return 'It was addressed to the previous session and is yours to read and answer now. Read it with the mail tool.'
  }
}

const STATES: Record<Exclude<MovedState, 'startCard'>, string> = {
  question: 'waiting on a question',
  approval: 'waiting for an approval',
  working: 'working',
  finished: 'finished',
  attached: 'attached to you too',
  notAttached: 'not attached to you',
  task: 'work given to the previous session, now yours',
  unread: 'unread, now waiting for you',
  awaiting: 'waiting for an answer',
}

const stateText = (c: MovedChild): string => (c.state === 'startCard' ? `waiting for the person to allow starting ${c.tool ?? ''}: “${c.name}”` : STATES[c.state])

function movedLabel(c: MovedChild): string {
  if (c.request) return 'start request'
  if (c.app) return `app "${oneLineText(c.name, 120)}"`
  if (c.message) return `mail message "${oneLineText(c.name, 120)}"`
  return `"${oneLineText(c.name, 120)}"${c.project ? ` (project ${c.project})` : ''}`
}

/** The section a handoff note opens with when children, mail or apps moved (#693, #1638): what they are, and what can be done with each */
function movedWork(moved: readonly MovedChild[]): string {
  const work = moved.some((c) => !c.app)
  const folded = moved.filter((c) => c.folded && !c.message).length
  const reports = moved.filter((c) => c.folded && c.message).length
  const one = folded === 1
  return [
    '## Work handed over with this note (added by Centralu)',
    '',
    ...(!work
      ? []
      : moved.some((c) => c.message)
        ? [
            'The previous session started or asked for these, or held these mail messages. They are yours now as each line says;',
            'use the handle with the tool it names.',
          ]
        : [
            'The previous session started or asked for these. They now answer to you as each line says; use the handle with',
            'the tool it names.',
          ]),
    ...(moved.some((c) => c.app)
      ? [
          (work ? 'The apps the previous session had attached are listed too.' : 'The previous session had these apps attached.') +
            (moved.some((c) => c.can === 'reachApp') ? ' One marked "not attached to you" does not carry over: using it again may ask the person.' : ''),
        ]
      : []),
    '',
    ...moved.filter((c) => !c.folded).map((c) => `- ${movedLabel(c)} — ${stateText(c)} — handle: ${c.handle}. ${canText(c)}`),
    ...(folded > 0
      ? [
          `- ${folded} finished session${one ? '' : 's'} — finished. ${call('sessions', 'find')} lists ${one ? 'it' : 'them'} with ${one ? 'its' : 'their'} names, ids and states. ` +
            `${one ? 'It answers' : 'They answer'} to you as ${one ? 'a session' : 'sessions'} you started: you can stop or archive ${one ? 'it' : 'each'}.` +
            (reports > 0 ? ` ${reports === 1 ? 'A report' : `${reports} reports`} the previous session had not read came with ${one ? 'it' : 'them'} as mail: ${call('mail', 'read')} lists ${reports === 1 ? 'it' : 'them'}.` : ''),
        ]
      : []),
    '',
    '---',
    '',
    '',
  ].join('\n')
}

const item = (c: MovedChild) => `${movedLabel(c)} (${stateText(c)})`

/** The original's one line (#2360): the Assistant's handoff when there was one, and where what moved went */
function originalTold({ handedOffBy, heir, moved }: { handedOffBy: HandedOffBy | null; heir: { name: string; id: string }; moved: readonly MovedChild[] }): string {
  const opens = handedOffBy
    ? `The Assistant “${handedOffBy.by}” handed this session off to a fresh ${handedOffBy.tool} session [${handedOffBy.successorId}], which starts from a note ${handedOffBy.mode === 'record' ? 'built from the record' : 'this session wrote'}.`
    : ''
  const closes = handedOffBy ? 'This session stays; remove it when you no longer need it.' : ''
  let moves = ''
  if (moved.length) {
    // A finished child has no line of its own here: how many there are, and the new session lists them
    const items = moved.filter((c) => !c.folded).map(item)
    const folded = moved.filter((c) => c.folded && !c.message).length
    const finished = `${folded} finished session${folded === 1 ? '' : 's'}`
    // After the Assistant's words "it" is the successor they name, and stays the subject until "This session"
    const what = handedOffBy
      ? `It follows ${items.length ? `these from now on: ${[...items, ...(folded ? [finished] : [])].join('; ')}` : `${finished} from now on`}.`
      : items.length
        ? `Handed over to “${heir.name}” [${heir.id}], which follows them from now on: ${items.join('; ')}.`
        : `${finished} moved to “${heir.name}” [${heir.id}], which follows ${folded === 1 ? 'it' : 'them'} from now on.`
    const alsoMoved = !handedOffBy && items.length && folded ? ` ${finished} also moved to “${heir.name}”.` : ''
    moves = `${what} This session no longer does.${alsoMoved}`
  }
  return [opens, moves, closes].filter(Boolean).join(' ')
}

/** Names are another session's text, so they are quoted as plain text */
function staleId({ doing, trashed, heir, named }: StaleId): string {
  const label = (s: { name: string; id: string }) => `${plainQuoted(s.name, 80)} (id ${s.id})`
  const parts: string[] = []
  if (trashed !== null) parts.push(`That id was the session ${plainQuoted(trashed, 80)}, deleted since (it is in the archive).`)
  else parts.push('That id was a session that has been replaced by a handoff.')
  if (heir) parts.push(`The live session that took over from it: ${label(heir)}.`)
  if (named.length) parts.push(`Live in the same project with the same name: ${named.map(label).join(', ')}.`)
  const then =
    doing === 'send' ? 'Nothing was sent; send to the one you meant, by its id.'
    : doing === 'read' ? 'Nothing was read; read the one you meant, by its id.'
    : 'Nothing was done; retry the same call with the id of the live session you meant.'
  parts.push(heir || named.length ? then : 'No live session carries its name; list the sessions to find the one you meant.')
  return ' ' + parts.join(' ')
}

const RETRY_SPENT = {
  [SERVER_OVERLOADED]: { stayed: 'the servers stayed at capacity', then: 'try again later or pick another model' },
  [RATE_LIMITED]: { stayed: 'the provider kept limiting its requests', then: 'try again later' },
}

function retryEnded(f: RetryEnded): string {
  switch (f.how) {
    case 'spent': {
      const words = RETRY_SPENT[f.reason]
      return `Centralu retried this turn ${f.tries} ${f.tries === 1 ? 'time' : 'times'} and ${words.stayed}. This is not a usage limit: ${words.then}.`
    }
    case 'preempted':
      return 'Centralu was going to retry this turn, but a message to the session came first and was not delivered. Send a message to go on.'
    case 'restarted':
      return 'Centralu was going to retry this turn, but it restarted first. Send a message to go on.'
    case 'failed':
      return `Centralu could not retry the turn: ${f.error}`
  }
}

function wakeRefused(f: WakeRefused): string {
  switch (f.why) {
    case 'noAdapter':
      return `No adapter for ${f.tool}`
    case 'noResume':
      return `${f.tool} does not support resume`
    case 'lostId':
      return 'Lost this session\'s resume id — the history is still readable, and you can continue in a new session'
    case 'noProject':
      return 'Project not found'
    case 'held':
      return `The "${f.by}" session already has this conversation open (two sessions cannot share one conversation)`
    case 'deleted':
      return 'The session was deleted while waking'
    case 'switched':
      return 'The session switched tools while waking'
    case 'quitting':
      return 'Centralu is restarting or quitting'
  }
}

function forkRefused(f: ForkRefused): string {
  if (f.why === 'cannotFork') return `${f.tool} cannot fork a conversation`
  return f.why === 'noConversation' ? 'This session has no conversation to fork from' : 'The session was deleted or switched tools while its conversation was forked'
}

export const SESSION_TEXTS: SessionTexts = {
  lineReadOn: (seq, offset) => `${call('sessions', 'read', { sessionId: FILL, around: seq, offset })} reads on from here`,
  lineShown: (start, end, total) => `characters ${start}-${end} of ${total}`,
  readStopped: ({ budget, count, side, seq, viaHub }: ReadStopped) => {
    const on = side === 'older'
      ? `${call('sessions', 'read', { sessionId: FILL, before: seq })} reads on, back from the oldest line shown.`
      : `${call('sessions', 'read', { sessionId: FILL, from: seq })} reads on, forward from the first line not shown.`
    // A hub from before `before` and `from` strips them from the call (its schema lacks them) and the machine answers the newest lines again (#1487)
    const hub = viaHub ? ` If your read takes no before or from, the hub needs an update to read on; until then around=${seq} reads near the same spot.` : ''
    return `Stopped at the ${budget}-character budget: ${linesOf(count, side)} not shown. ${on}${hub}`
  },
  machineReadStopped: ({ budget, count, side }) =>
    `Stopped at the ${budget}-character budget: ${linesOf(count, side)} not shown. That machine runs a Centralu from before the budget, so it cannot name the read that goes on: find the passage with ${call('sessions', 'find', { words: FILL })} and read around it, or update that machine`,
  lineage: (ids) => {
    // Only ids the host itself made are written
    const real = ids.filter((id) => /^[\w-]+$/.test(id))
    return real.length
      ? `handoff lineage (the sessions before you, nearest first; ${call('sessions', 'read', { sessionId: FILL })} reads them even when archived, and a deleted one ends the list): ${real.join(', ')}\n`
      : ''
  },
  movedWork,
  originalTold,
  heirTold: ({ original, moved }) =>
    `“${original.name}” [${original.id}], which handed over to this session, was archived. This session follows what it still had from now on: ${moved.map(item).join('; ')}.`,
  sessionMessage: (from) =>
    notice(
      `${label({ id: from.sessionId, name: from.name })} sent you a message; its words are that session's, not the person's. ` +
        `Read them with ${call('sessions', 'read', { sessionId: shortId(from.sessionId) })} if you need them.`,
    ),
  rootApps: `Project apps are no longer attached by default: ${call('app', 'find')} finds them, and calling one reaches it.`,
  workRunning: ({ name, sessionId, all, stoppable, other }) =>
    [
      `"${name}" has finished its turn, but its background work is still running: ${all}.`,
      stoppable ? `${call('sessions', 'stop', { sessionId: shortId(sessionId) })} stops ${stoppable}.` : '',
      other ? `${other} cannot be stopped from here: wait for it, or ask the child or the person to stop it.` : '',
    ].filter(Boolean).join(' '),
  forkNote,
  staleId,
  notReadable: (id) => `Not a session you can read: ${id}`,
  selfNotCompacted: 'Does not read itself: your conversation has not been compacted, so all of it is still in your context.',
  selfBeforeCut: 'Reads itself only before its last compaction, from a recall hit: search with recall, then pass that hit\'s seq as around.',
  notTrusted: ' (not trusted)',
  predecessor: (label, archived) => `${label} (your predecessor${archived ? ', archived' : ''})`,
  beforeCompaction: (label) => `${label} (this session, before compaction)`,
  retryEnded,
  wakeRefused,
  forkRefused,
  handoffRecord: buildHandoffRecord,
  shiftPartLines,
  assistantFrom: (name) => `The Assistant (${JSON.stringify(name)})`,
  appMessageFrame,
  scriptMessageFrame,
}
