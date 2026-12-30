import type { InboxItem } from '@cc/core'
import { SHUTDOWN_WORDS, isLossAlone, turnStop, type TurnStop } from '@cc/protocol/client'
import { gaveUpWords, waitedFor } from '../components/primitives.js'
import { appCanLines } from './uses-lines.js'

export function inboxLine(it: InboxItem, now: number, name = it.name): string {
  if (it.arrival) return [`${name} is a new mini app`, ...appCanLines(it.arrival.asks)].join('. ')
  if (it.proposal) return `The assistant wants to ${it.proposal.kind === 'mcp' ? 'install the MCP server' : 'save the skill'} ${name}`
  if (it.pendingApproval) return `${name} asks for approval`
  const question = it.pendingQuestions?.[0]?.questions[0]?.question
  if (question !== undefined) return `${name} asks: ${question}`
  const stop = turnStop(it)
  if (stop) return `${name} ${stopWords(stop, it.lastError, now)}`
  return `${name} ${it.interruption ? 'has been retrying for more than 5 minutes' : 'asks for approval'}`
}

function stopWords(stop: TurnStop, error: string | null | undefined, now: number): string {
  const lossAlone = stop.kind === 'stopped' && isLossAlone(stop)
  if (lossAlone && !stop.error) return 'stopped before it got your message. Send it again'
  const why = reasonWords(lossAlone ? { kind: 'error' } : stop, error, now)
  const lost = stop.kind === 'wait' ? stop.interruption.undelivered : stop.kind === 'stopped' && stop.undelivered
  return lost ? `${why.replace(/\.$/, '')}. It did not get your message. Send it again` : why
}

function reasonWords(stop: TurnStop, error: string | null | undefined, now: number): string {
  if (stop.kind === 'error') return `stopped with an error${error ? `: ${error}` : ''}`
  if (stop.kind === 'wait') {
    if (stop.interruption.reason === 'sign_in') return 'lost its sign-in. It continues when you sign in again'
    const at = stop.interruption.autoContinue?.at
    return at === undefined ? 'lost the network. It continues when the network is back' : `reached its usage limit. It continues ${waitedFor(at, now)}`
  }
  const why = {
    network: 'stopped: the network was lost',
    limit: `stopped at its usage limit${stop.resetAt === undefined ? '' : `, which resets ${waitedFor(stop.resetAt, now)}`}`,
    sign_in: 'stopped: its sign-in was lost',
    quit: 'stopped because Centralu quit or restarted',
    shutdown: `stopped because ${SHUTDOWN_WORDS}`,
    interrupted: 'was interrupted before it finished',
  }[stop.reason]
  return stop.gaveUpAfter === undefined ? why : `${why}. ${gaveUpWords(stop.gaveUpAfter)}`
}
