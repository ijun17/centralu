import { oneLineText } from '@cc/protocol'
import { call } from '../call-shape.js'
import { shortId } from '../session-ref.js'
import type { HandedOffBy, MovedChild, MovedState, SessionTexts, StaleId } from '../sessions/session-texts.js'
import { plainQuoted } from '../tool-answers.js'

/*
 * A handoff's words (#693, #2360): what moved to the new session and what it can do with each, what the original and the
 * heir are told, and the answer to an id a handoff or the archive replaced. Worded from the facts sessions/ passes.
 */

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
export function movedWork(moved: readonly MovedChild[]): string {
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
export function originalTold({ handedOffBy, heir, moved }: { handedOffBy: HandedOffBy | null; heir: { name: string; id: string }; moved: readonly MovedChild[] }): string {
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
export function staleId({ doing, trashed, heir, named }: StaleId): string {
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

/** The heir's one line when the original it took over from is archived */
export const heirTold: SessionTexts['heirTold'] = ({ original, moved }) =>
  `“${original.name}” [${original.id}], which handed over to this session, was archived. This session follows what it still had from now on: ${moved.map(item).join('; ')}.`
