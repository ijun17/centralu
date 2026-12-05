import { gitRemoteKey } from '@cc/protocol'
import { NOT_CONNECTED, NOT_CONNECTED_PHRASE, NOT_REACHABLE } from '../adapters/contract.js'
import { call, FILL } from '../call-shape.js'
import type { AcrossFact } from '../mail/across-core.js'
import { shortId } from '../session-ref.js'
import { durationText } from '../timing.js'
import type { RemoteStartTexts } from '../sessions/remote-agents.js'
import { ASK_THE_PERSON } from './start-texts.js'
import { machineWhy } from './centralu/machine-why.js'
import type { ConnectAttempt } from '../links/machine-refusals.js'

/** A machine's sentence to go inside another, without its own full stop */
const bare = (error: string): string => error.trim().replace(/\.+$/, '')

/** How this computer's attempt to connect a machine that is away stands, as a clause after "not reachable; " */
const attemptClause = (a: ConnectAttempt): string =>
  'underWay' in a
    ? 'an attempt to connect it is still under way'
    : `the attempt to connect it just now failed: ${bare(a.failed.reason === 'failed' ? a.failed.cause : machineWhy(null, a.failed))}`

/**
 * A remote address as an answer may show it (#1038): the repository it names, never the address as written, which can carry a user and a
 * token (`https://user:ghp_…@github.com/…`). A local path is said to be one
 */
const shownRemote = (url: string | null | undefined): string => (url === undefined ? 'not read' : url === null ? 'no origin' : (gitRemoteKey(url) ?? 'a local path'))

/** What a start on a linked machine says (design §10: the MCP module words the sessions module's facts) */
export const REMOTE_START_TEXTS: RemoteStartTexts = {
  legacy: (lost) =>
    lost
      .flatMap((c) => [
        c.owed ? `Centralu was updated while "${c.name}" on ${c.machine} was working on a task from this session, so its report will not arrive. ${call('sessions', 'read', { sessionId: shortId(c.sessionId) })} shows where it stands.` : '',
        c.held ? `Centralu was updated while ${c.held === 1 ? 'a message' : `${c.held} messages`} from this session waited for "${c.name}" on ${c.machine} to be free. ${c.held === 1 ? 'It was' : 'They were'} not sent; send again what still matters.` : '',
      ])
      .filter(Boolean)
      .join('\n'),
  machineNeedsProject: `A session on another computer starts in a project there, so name one: ${call('sessions', 'start', { project: FILL, machine: FILL, task: FILL })}.`,
  noLinks: 'No machine is linked to this computer, so no session can be started on one. Start it here, without machine.',
  noMachineNamed: (machine) => `No linked machine is called "${machine}". ${call('sessions', 'find')} lists the linked machines' sessions, each with its machine.`,
  noMail: (machine) => `Nothing was made on ${machine}: this computer gives work to another machine only by mail, and its mail is not running.`,
  stillConnecting: (machine) => `${machine} is still connecting to this computer, so nothing was made there. Try again in a moment.`,
  olderThere: (machine) => `${machine} runs an older Centralu, which takes no work from this computer. Update Centralu on ${machine}, or start the session here.`,
  autoUnknown: (machine, said) => `Could not tell whether ${machine} takes auto from this computer: ${bare(acrossRefused(said))}. Nothing was started there.`,
  denied: (machine) => `The person did not allow this session to start an agent on ${machine}. Do not start one again unless they tell you to. ${ASK_THE_PERSON}`,
  withdrawn: `No session was created: the question to the person was withdrawn. ${ASK_THE_PERSON}`,
  lowered: (now, preset, machine) => `This session now runs under ${now}, below the ${preset} the child would have run under, so nothing was started on ${machine}. Start it again if it is still wanted. ${ASK_THE_PERSON}`,
  notMade: (tool, machine, said) => `Could not start ${tool} on ${machine}: ${bare(acrossRefused(said))}. ${ASK_THE_PERSON}`,
  notStarted: (machine, said) => `Nothing was started on ${machine}: ${acrossRefused(said)}`,
  madeAbove: ({ machine, name, now, preset, kept }) => {
    const why = now
      ? `this session now runs under ${now}, below the ${preset} the session made there runs under`
      : `${machine} no longer takes auto from this computer (its "Allow auto from a linked computer" setting was turned off)`
    const gone = kept === undefined ? '' : `, or would have: it could not be archived (${bare(acrossRefused(kept, `"${name}"`))}), so "${name}" stays there with no task`
    return `${why}, so the session made there was given no task and went to ${machine}'s session archive${gone}. Start it again to ask the person. ${ASK_THE_PERSON}`
  },
  modelUnchecked: (machine, model, effort) => `${[model && `model "${model}"`, effort && `effort "${effort}"`].filter(Boolean).join(' and ')} not checked against ${machine}'s list`,
  lspNotPassed: (machine) => `lsp is not passed to another machine: it starts as ${machine} starts a session`,
  autoNote: (machine, there) =>
    there.auto
      ? `it runs under auto on ${machine}, as this session does`
      : `it runs under normal on ${machine}: that computer does not take auto from another computer (its "Allow auto from a linked computer" setting is off)`,
  machinePicks: (machine) => `the model ${machine} picks for it`,
  noOrigin: (machine, local) => `This project has ${local ? 'a local folder as its origin remote' : 'no origin remote'}, so no checkout of it on ${machine} can be told apart. Start the agent here, without machine.`,
  severalCheckouts: (machine, key, names) => `${machine} has more than one checkout of ${key}: ${names.map((n) => `"${n}"`).join(', ')}, none named as this project is. Choosing among them is not available yet: the person can remove the extra one there.`,
  noCheckout: (machine, key, projects) => {
    const listed = projects.map((p) => `"${p.name}" (${shownRemote(p.origin)})`).join(', ')
    return `${machine} has no checkout of ${key}, so nothing was started there.${listed ? ` Its projects: ${listed}.` : ' It has no projects.'} The person can clone it there first.`
  },
  away: (machine, said) => awayRefusal(machine, said, 'nothing was started there'),
  taskRefused: (said) => `its task did not go: ${acrossRefused(said)}`,
}

/** Why the other side refused a call, by its word (`HubMailResult.why`, or its error's code); a word not listed is named as it is */
const REFUSED_WHY: Record<string, (computer: string, to: string) => string> = {
  gone: (c, to) => `${to} is archived or deleted on ${c}.`,
  untrusted_project: (c, to) => `${to} is in a project the person does not trust on ${c}.`,
  session_not_found: (c, to) => `${to} is not a session ${c} shares with this computer: it was archived or deleted there, or ${c} keeps it to itself.`,
  starred: (c, to) => `the person starred ${to} on ${c}, which keeps it out of the archive.`,
  unknown_message: (c) => `${c} has no record of the mail you answer (it arrived while the link failed). Send your answer as new mail, saying what it answers.`,
  quitting: (c) => `Centralu on ${c} is restarting or quitting; try again once it is back.`,
  not_on_remote: (c) => `that is not available for a project on ${c} yet: only for one on this computer.`,
}

/** Why a machine could not be asked just now (`AcrossFact`: away, or a failure), as a noun phrase: this computer's attempt to connect it, a failure's cause */
export const notAskedWhy = (said: AcrossFact): string => {
  if (said.fact === 'away') return said.waitsForPerson ? NOT_CONNECTED : `${NOT_REACHABLE}${said.attempt ? `; ${attemptClause(said.attempt)}` : ''}`
  if (said.fact === 'no_answer') return `did not answer ${noAnswerWithin(said.within)}`
  if (said.fact === 'dropped') return 'its link dropped before it answered'
  return said.fact === 'failed' ? said.cause : said.fact === 'refused' ? `refused: ${said.why}` : said.fact
}

const noAnswerWithin = (within: number | null) => (within === null ? 'in time' : `within ${durationText(within)}`)

/** The same as the verb phrase after the machine's name: one not connected names the person, who is the one who can */
export function awayPhrase(said: AcrossFact): string {
  if (said.fact === 'away') return said.waitsForPerson ? NOT_CONNECTED_PHRASE : `is ${notAskedWhy(said)}`
  return `could not be asked just now (${notAskedWhy(said)})`
}

/** How a refusal about a machine that could not be asked ends: one that waits for the person is not waited for */
export const tryAgainAfter = (said: AcrossFact): string => (said.fact === 'away' && said.waitsForPerson ? 'Try again once the person has connected it.' : 'Try again once its link is back.')

/** A call an agent made, refused because `machine` could not be asked: what did not happen (`so`), and when to try again (#1143) */
export const awayRefusal = (machine: string, said: AcrossFact, so: string): string => `${machine} ${awayPhrase(said)}, so ${so}. ${tryAgainAfter(said)}`

/** Machines that could not be asked, each by name with why (a lookup's `away`, a search's `notSearched`) */
export const notAsked = (all: readonly AcrossFact[]): string => all.map((said) => `${'computer' in said ? said.computer : 'a machine'} (${notAskedWhy(said)})`).join(', ')

/**
 * A call to another computer that did not go (`AcrossFact`), as the reason in a refusal (§0B); the mail tool, the sessions and projects tools, the
 * person's window and a remote start.
 * `to`: the recipient's name, where the reason is about it
 */
export function acrossRefused(said: AcrossFact, to = 'that session'): string {
  switch (said.fact) {
    case 'away':
      return said.waitsForPerson
        ? `${said.computer} ${NOT_CONNECTED_PHRASE}.`
        : `${said.computer} is ${NOT_REACHABLE}${said.attempt ? `; ${attemptClause(said.attempt)}` : ''}. Try again once its link is back.`
    case 'unlinked':
      return `${said.computer} is not linked to this computer now.`
    case 'connecting':
      return `${said.computer} is still connecting to this computer. Try again in a moment.`
    case 'older':
      return `${said.computer} runs an older Centralu, which cannot do this. Update it there.`
    case 'unsure':
      return `the send to ${said.computer} did not finish${said.error ? ` (${said.error})` : ''}, so it may have arrived. Send it again with the same words: it is never written there twice.`
    case 'refused':
      return REFUSED_WHY[said.why]?.(said.computer, to) ?? `${said.computer} refused it (${said.why}).`
    case 'failed':
      return `${said.computer} could not do it: ${said.cause.replace(/\.$/, '')}.`
    case 'no_answer':
      return `${said.computer} did not answer ${noAnswerWithin(said.within)}, so whether it was done there is not known.`
    case 'dropped':
      return `the link to ${said.computer} dropped before it answered, so whether it was done there is not known.`
    case 'parent_gone':
      return `${said.computer} no longer has the session that started you, so no one there waits for your answer.`
    case 'parent_unknown':
      return 'your parent is on another computer that this one did not record. End your turn with the answer: that is how your parent hears from you.'
    case 'no_session':
      return 'that is not a session on another computer.'
    case 'no_project':
      return 'that is not a project on another computer.'
    case 'unreadable':
      return `${said.computer} answered in a shape this Centralu does not read. Update Centralu on both computers.`
    case 'no_tool':
      return `no agent tool is installed on ${said.computer}. The person can install one there.`
    case 'not_kept':
      return `this computer could not keep its copy: ${said.error}`
    case 'empty':
      return 'it says nothing.'
  }
}
