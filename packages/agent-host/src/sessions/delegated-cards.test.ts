import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import type { ApprovalDetail, Question, QuestionAnswer } from '@cc/protocol'
import { crossWorld, type CrossHandle, type CrossWorld } from './cross-project.test-helpers.js'
import { addressOf, mailReader, wireHostMail } from './host-mail.test-helpers.js'
import { PERSON } from '../mail/address.js'

/**
 * Cards in work another session gave (#676, docs/plans/mailbox.md §10.6.4): when a session has work open from others (start_agent,
 * mail to a child, ask_project, send_to_session with reportBack), every one of them hears of a card it raises, once, by a Centralu
 * notice that never carries the card's text, and reads that the session waits on the person. Only the person answers a card (#2633):
 * no giver's call or mail does.
 */

const QUESTION: Question = {
  question: 'Which database should the schema target?',
  header: 'Database',
  options: [{ label: 'Postgres', description: 'the server' }, { label: 'SQLite', description: 'the file' }],
  multiSelect: false,
}
const COMMAND: ApprovalDetail = { kind: 'command', command: 'rm -rf build', cwd: '/tmp' }

/** The fake handle answers cards as a CLI does: the first answer lands and closes the card, a later one does not */
function answering(h: CrossHandle) {
  const answered: { requestId: string; answers?: QuestionAnswer[]; decision?: string }[] = []
  const open = new Set<string>()
  const self = h as unknown as {
    answerQuestion(requestId: string, answers: QuestionAnswer[]): boolean
    respondApproval(requestId: string, decision: string): boolean
  }
  self.answerQuestion = (requestId, answers) => {
    if (!open.delete(requestId)) return false
    answered.push({ requestId, answers })
    h.event({ type: 'question_resolved', sessionId: h.sessionId, requestId })
    return true
  }
  self.respondApproval = (requestId, decision) => {
    if (!open.delete(requestId)) return false
    answered.push({ requestId, decision })
    h.event({ type: 'approval_resolved', sessionId: h.sessionId, requestId, decision: decision as 'allow' })
    return true
  }
  return {
    answered,
    ask(requestId: string, questions: Question[] = [QUESTION]) {
      open.add(requestId)
      h.event({ type: 'question_request', sessionId: h.sessionId, requestId, questions })
    },
    approval(requestId: string, detail: ApprovalDetail = COMMAND) {
      open.add(requestId)
      h.event({ type: 'approval_request', sessionId: h.sessionId, requestId, detail })
    },
  }
}

/**
 * The host's mail on the world's manager, its clock the test's: a card's notice is mail (docs/plans/mailbox.md §10.6.4), given when the test runs the
 * delivery for its receiver (`deliver`)
 */
function mailOn(w: CrossWorld) {
  const clock = { t: Date.now() }
  const m = wireHostMail(w.mgr, w.store, { now: () => clock.t })
  m.delivery.start()
  const read = mailReader(w.store)
  return {
    m,
    read,
    /** Centralu's notices of the cards of `session` to `giver`, oldest first */
    told: (giver: string, session: string) => read.to(addressOf(giver)).filter((x) => x.message.facts.card?.session === addressOf(session)),
    /** The mail due for `sessionId` now is given it (past the debounce), as the delivery would; its tool takes it at once, as Claude does */
    deliver: async (sessionId: string) => {
      w.adapters.get('claude')!.handles.get(sessionId)!.acceptsAtOnce = true
      clock.t += 3_000
      await m.delivery.process(addressOf(sessionId))
    },
  }
}

describe('cards in work another session gave (#676, docs/plans/mailbox.md §10.6.4)', () => {
  let w: CrossWorld
  let mail: ReturnType<typeof mailOn>
  beforeEach(async () => {
    w = await crossWorld()
    mail = mailOn(w)
  })
  afterEach(async () => {
    mail.m.delivery.stop()
    await w.dispose()
  })

  const handleOf = (id: string) => w.adapters.get('claude')!.handles.get(id)!

  it('writes the person no notice of a card in their own work: they have the card itself', async () => {
    const target = (await w.mgr.createSession({ projectId: w.target.id, cwd: w.target.path, tool: 'claude', permissionPreset: 'normal' })).id
    const asked = mail.m.mailbox.send(PERSON, { to: addressOf(target), text: 'the script asks', needsReply: true }).id
    answering(handleOf(target)).approval('a-person-work')
    expect(mail.read.to(addressOf(PERSON))).toEqual([])
    expect(w.store.mailbox.recipient(asked, addressOf(target))).toMatchObject({ settled: null })
  })
})
