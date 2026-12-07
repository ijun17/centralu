import { call, FILL } from '../kernel/call-shape.js'
import { notice } from '../kernel/notice.js'
import { sessionLabel, shortId } from '../kernel/session-ref.js'
import type { ForkNote, ForkRefused, ReadStopped, RetryEnded, SessionTexts, WakeRefused } from '../sessions/session-texts.js'
import { RATE_LIMITED, SERVER_OVERLOADED } from '../adapters/overloaded.js'
import { appMessageFrame } from './app-messages.js'
import { buildHandoffRecord, shiftPartLines } from './handoff-record.js'
import { scriptMessageFrame } from './script-messages.js'
import { heirTold, movedWork, originalTold, staleId } from './handoff-texts.js'
import { quittingNow } from '../kernel/tool-answers.js'

/*
 * The sessions module's notes and notices that are no tool's answer, worded here from the facts it passes
 * (sessions/session-texts.ts), as the mailbox's `MailTexts` and a start's `StartTexts` are
 */

const sha9 = (sha: string) => sha.slice(0, 9)
const NO_REMOTE = 'This repository has no remote to fetch from'

function forkNote(f: ForkNote): string {
  switch (f.how) {
    case 'asked':
      return `Forked from ${f.ref}, as asked, at ${sha9(f.sha)}`
    case 'fetched':
      return `Started on ${f.there} at ${sha9(f.sha)}, fetched just now${f.moved ? `; the local ${f.moved.branch} was at ${sha9(f.moved.was)}, with nothing the remote never had, and was moved to it` : ''}${f.onlyLocal ? `. The local ${f.onlyLocal.branch} has ${f.onlyLocal.n} commit(s) the remote does not, which the worktree does not have` : ''}`
    case 'noTrunk':
      return `No trunk is set for this project and none was found (no remote default branch, no main or master), so the worktree forks from the checkout's HEAD at ${sha9(f.sha)}, which may not be the trunk`
    case 'fromHead':
      return `${f.why ?? NO_REMOTE}, and there is no ${f.branch} here either, so the worktree forks from the checkout's HEAD at ${sha9(f.sha)}, which may not be the trunk`
    case 'fromLocal':
      return `${f.why ?? NO_REMOTE}, so the worktree forks from the local ref ${f.ref} at ${sha9(f.sha)}, which may be behind the remote${f.behind ? `. It is ${f.behind.n} commit(s) behind the last ${f.behind.there} fetched` : ''}`
    case 'noCommit':
      return 'This repository has no commit yet, so the worktree starts empty'
    case 'local':
      return `Started on the local ${f.branch} at ${sha9(f.sha)}, not compared with a remote: ${f.why ?? 'this repository has no remote'}`
    case 'asRemote':
      return `Started on ${f.branch} at ${sha9(f.sha)}, as ${f.there} has it`
  }
}

const linesOf = (n: number, side: string) => `${n} ${side} ${n === 1 ? 'line' : 'lines'} of this read ${n === 1 ? 'is' : 'are'}`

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
      return quittingNow()
  }
}

function forkRefused(f: ForkRefused): string {
  if (f.why === 'cannotFork') return `${f.tool} cannot fork a conversation`
  return f.why === 'noConversation' ? 'This session has no conversation to fork from' : 'The session was deleted or switched tools while its conversation was forked'
}

export const SESSION_TEXTS: SessionTexts = {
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
  heirTold,
  sessionMessage: (from) =>
    notice(
      `${sessionLabel({ id: from.sessionId, name: from.name })} sent you a message; its words are that session's, not the person's. ` +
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
  notTrusted: ' (not trusted)',
  predecessor: (label, archived) => `${label} (your predecessor${archived ? ', archived' : ''})`,
  retryEnded,
  wakeRefused,
  forkRefused,
  handoffRecord: buildHandoffRecord,
  shiftPartLines,
  assistantFrom: (name) => `The Assistant (${JSON.stringify(name)})`,
  appMessageFrame,
  scriptMessageFrame,
}
