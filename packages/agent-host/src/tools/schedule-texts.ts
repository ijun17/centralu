import { z } from 'zod'
import type { Schedule } from '@cc/protocol'
import type { ToolOutput } from '../adapters/contract/tool-contract.js'
import { call, FILL } from '../kernel/call-shape.js'
import { trustedJsonText } from '../kernel/json-value.js'
import { notice } from '../kernel/notice.js'
import { firstLineOf, quoted } from '../kernel/quoting.js'
import { projectLabel, sessionLabel } from '../kernel/session-ref.js'
import { plainQuoted } from '../kernel/tool-answers.js'
import type { MailTexts, Refusal } from '../mail/port.js'
import { toolRefusal } from './answer.js'

export const AT_FORMS = '"2027-01-03 09:00" (this computer\'s time), "30m" or "2h"'
export const EVERY_FORMS = 'a cron line of five fields, "0 9 * * 1-5" for weekdays at 09:00'

export const WHEN_ARGS = {
  at: z.string().optional().describe(`once, then: ${AT_FORMS}`),
  every: z.string().optional().describe(`again and again: ${EVERY_FORMS}`),
}

const firstWords = (text: string) => JSON.stringify(firstLineOf(text.trim(), 100))

export const ranElsewhere = (what: string, computer: string): ToolOutput =>
  toolRefusal('scheduled', `${what} is on ${computer}, and a schedule runs on the computer of its project.`, 'ask a session there to schedule it.')

export function scheduleRefusal({ fault, given, clock }: Extract<Refusal, { why: 'bad_schedule' }>): ToolOutput {
  const what = 'scheduled'
  switch (fault) {
    case 'when':
      return toolRefusal(what, 'give at for one time or every for a repeat, one of the two.')
    case 'time':
      return toolRefusal(what, `at ${trustedJsonText(given)} is not a time.`, `give ${AT_FORMS}.`)
    case 'past':
      return toolRefusal(what, `at ${trustedJsonText(given)} is past: it is ${clock} on this computer.`)
    case 'repeat':
      return toolRefusal(what, `every ${trustedJsonText(given)} is no repeat with a next time.`, `give ${EVERY_FORMS}.`)
    case 'self_ask':
      return toolRefusal(what, 'you cannot answer yourself, so mail to "self" is a note.', `${call('mail', 'send', { to: 'self', kind: 'note', text: FILL, at: '2h' })}.`)
    case 'new_task':
      return toolRefusal(what, 'a new session is given a task, so mail to "new" is an ask, without choices.', `${call('mail', 'send', { to: 'new', kind: 'ask', text: FILL, every: '0 9 * * 1-5' })}.`)
    case 'target':
      return toolRefusal(what, "name a session, a project or a mini app's tool on this computer for it.")
    case 'unknown':
      return toolRefusal('changed', `there is no schedule ${given} of yours.`, `${call('mail', 'find', { scheduled: true })} lists them.`)
  }
}

export const SCHEDULE_TEXTS: Pick<MailTexts, 'scheduled' | 'scheduleFailed' | 'scheduleEnded'> = {
  scheduled: (text) => `${notice('You scheduled this for now:')}\n${quoted(text)}`,
  scheduleFailed: ({ text, words, once, why }) =>
    notice(`The schedule ${firstWords(text)} (${words}) failed. ${why}\n${once ? 'It was for one time and is not tried again.' : 'It stays and is tried at its next time; you are not told again until a run works.'}`),
  scheduleEnded: ({ text, words }, by) => notice(`${sessionLabel(by)} is gone, so your schedule ${firstWords(text)} (${words}) for it ended.`),
}

function toText({ to }: Schedule, me: string): string {
  if (to.kind === 'person') return 'the person'
  if (to.kind === 'new') return `a new session${to.projectId === null ? '' : ` in ${projectLabel({ id: to.projectId, name: to.name ?? '' })}`}`
  if (to.kind === 'miniapp') return `the tool ${plainQuoted(to.tool ?? '', 100)} of ${trustedJsonText(to.name ?? '')}`
  if (to.sessionId === me) return 'you'
  return to.sessionId === null ? (to.name ?? 'a session') : sessionLabel({ id: to.sessionId, name: to.name ?? '' })
}

const nextText = (s: Schedule) => (s.paused ? 'paused' : s.next === null ? 'no next time' : `next ${new Date(s.next).toString().slice(0, 21)}`)

export function scheduleLine(s: Schedule, me: string): string {
  const by = s.by.sessionId === me ? '' : `, made by ${s.by.sessionId === null ? 'the person' : sessionLabel({ id: s.by.sessionId, name: s.by.name ?? '' })}`
  const last = s.runs[0] ? `, last ${s.runs[0].result}` : ''
  return `${s.id} to ${toText(s, me)}, ${s.at ?? s.words}, ${nextText(s)}${last}${by}: ${firstWords(s.text)}`
}

export const scheduledText = (s: Schedule, me: string): string =>
  `Scheduled ${s.id} to ${toText(s, me)}: ${s.at ?? s.words}, ${nextText(s)} (${s.zone}). It ends when this session is archived. To end it: ${call('mail', 'handled', { mailId: s.id })}.`

export const unscheduledText = (s: Schedule): string => `Ended the schedule ${s.id} ${firstWords(s.text)}; it runs no more.`
