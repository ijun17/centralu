import { displayName } from '@cc/protocol'
import { call } from '../kernel/call-shape.js'
import { shortId } from '../kernel/session-ref.js'
import type { HandedOffBy, MovedChild, MovedState, SessionTexts, StaleId } from '../sessions/port.js'
import { cardDenied, cardWithdrawn, plainQuoted } from '../kernel/tool-answers.js'
import { trustedJsonText } from '../kernel/json-value.js'
import type { HandoffRefused } from '../sessions/handoff/port.js'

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
    case 'callApp':
      return `Its tools are yours: ${call('app', 'find', { app: c.name })} lists them.`
    case 'reachApp':
      return `It does not carry over (a one-time "Allow once" answer, or a consent that does not apply to you). If you need it, ${call('app', 'find', { app: c.name })} reaches it again.`
    case 'answer':
      return 'It was addressed to the previous session and is yours to read and answer now. Read it with the mail tool.'
  }
}

const STATES: Record<MovedState, string> = {
  question: 'waiting on a question',
  approval: 'waiting for an approval',
  working: 'working',
  finished: 'finished',
  attached: 'attached to you too',
  notAttached: 'not attached to you',
  unread: 'unread, now waiting for you',
  awaiting: 'waiting for an answer',
}

function movedLabel(c: MovedChild): string {
  if (c.app) return `app "${displayName(c.name, 120)}"`
  if (c.message) return `mail message "${displayName(c.name, 120)}"`
  return `"${displayName(c.name, 120)}"${c.project ? ` (project ${c.project})` : ''}`
}

/** The section a handoff note opens with when children, mail or apps moved (#693, #1638): what they are, and what can be done with each */
export function movedWork(moved: readonly MovedChild[]): string {
  const work = moved.some((c) => !c.app)
  const folded = moved.filter((c) => c.folded).length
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
    ...moved.filter((c) => !c.folded).map((c) => `- ${movedLabel(c)} — ${STATES[c.state]} — handle: ${c.handle}. ${canText(c)}`),
    ...(folded > 0
      ? [
          `- ${folded} finished session${one ? '' : 's'} — finished. ${call('sessions', 'find')} lists ${one ? 'it' : 'them'} with ${one ? 'its' : 'their'} names, ids and states. ` +
            `${one ? 'It answers' : 'They answer'} to you as ${one ? 'a session' : 'sessions'} you started: you can stop or archive ${one ? 'it' : 'each'}.`,
        ]
      : []),
    '',
    '---',
    '',
    '',
  ].join('\n')
}

const item = (c: MovedChild) => `${movedLabel(c)} (${STATES[c.state]})`

/** The original's one line (#2360): the Assistant's handoff when there was one, and where what moved went */
export function originalTold({ handedOffBy, heir, moved }: { handedOffBy: HandedOffBy | null; heir: { name: string; id: string }; moved: readonly MovedChild[] }): string {
  const opens = handedOffBy
    ? `The Assistant “${handedOffBy.by}” handed this session off to a fresh ${handedOffBy.tool} session [${handedOffBy.successorId}], which starts from a note built from the record.`
    : ''
  const closes = handedOffBy ? 'This session stays; remove it when you no longer need it.' : ''
  let moves = ''
  if (moved.length) {
    // A finished child has no line of its own here: how many there are, and the new session lists them
    const items = moved.filter((c) => !c.folded).map(item)
    const folded = moved.filter((c) => c.folded).length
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

/**
 * The Assistant's handoff card's one question: what is handed off, to what, from which note, and what stays. Every name in
 * it is someone else's text (the target's name, the tool the model asked for, its words), so each is JSON-quoted on one
 * line and cannot read as the card's own sentence; the words are cut at 400 characters and say so.
 */
export const handoffCard: SessionTexts['handoffCard'] = ({ name: raw, tool, preset, instructions }) => {
  const name = trustedJsonText(raw)
  const words = instructions
    ? ` The Assistant adds, as JSON: ${trustedJsonText(instructions.slice(0, 400))}` +
      (instructions.length > 400 ? ` (cut here; ${instructions.length} characters in all, given whole to the new session).` : '')
    : ''
  return (
    `Allow the Assistant to hand off the session ${name} to a fresh session of the tool ${trustedJsonText(tool)}? ` +
    'The note is built from its stored conversation; the session is not asked. ' +
    `${name} stays, the sessions it started move to the new session, the apps it attached are copied to it (one it was allowed only once is not), and the new session runs under the ${preset} preset.` +
    words
  )
}

/** The new Assistant's one line when the person reset the one before (#2784) and what it had moved */
export const resetTold: SessionTexts['resetTold'] = ({ original }) =>
  // The owner's sentence (#2784); it is said only when something moved
  `The person reset the Assistant. The sessions it started and the mail it had open are now yours; its conversation is archived and can be read with ${call('sessions', 'read', { sessionId: shortId(original.id) })}.`

/** Why a handoff was refused, as the Assistant's handoff_session answers it and the window's handoff shows it */
export function handoffRefused(r: HandoffRefused): string {
  switch (r.why) {
    case 'self':
      return 'An Assistant does not hand itself off; the person does that.'
    case 'remote':
      return 'That session runs on a linked machine; hand it off there.'
    case 'unknown':
      return `No such session: ${r.id}${r.hint ? `.${r.hint}` : ''}`
    case 'withdrawn':
      return cardWithdrawn('nothing was handed off')
    case 'running':
      return `${trustedJsonText(r.name)} is already being handed off.`
    case 'notOrdinary':
      return `${trustedJsonText(r.name)} is not a project's ordinary session (an app's agents are not), so it cannot be handed off.`
    case 'worktree':
      return `${trustedJsonText(r.name)} works in a worktree, and worktree sessions cannot hand off yet: merge or delete it first.`
    case 'background':
      return `${trustedJsonText(r.name)} has background work still running, so nothing was handed off. Wait for it to end, or ask the person to stop it.`
    case 'midTurn':
      return `${trustedJsonText(r.name)} is mid-turn (${r.busy === 'question' ? 'waiting on a question' : r.busy === 'approval' ? 'waiting for an approval' : r.busy}), so nothing was handed off. Wait for the turn to end (${call('sessions', 'read', { sessionId: shortId(r.sessionId) })} shows it), or ask the person.`
    case 'denied':
      return cardDenied(`${trustedJsonText(r.name)} was not handed off`)
    case 'gone':
      return `${trustedJsonText(r.name)} is gone.`
    case 'presetChanged':
      return `The preset of ${trustedJsonText(r.name)} or of the Assistant changed before the successor started; nothing was handed off. Call again to be asked.`
    case 'failed':
      return `Nothing was handed off: ${r.error}`
  }
}
