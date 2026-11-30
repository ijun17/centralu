import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { AgentAdapter } from '../adapters/contract.js'
import type { ApprovalDetail, PermissionPreset, Question, QuestionAnswer, ToolName } from '@cc/protocol'
import type { UpdateResumeFolder } from '../lifecycle/update-resume.js'
import { memoryUpdateFolder } from '../lifecycle/update-resume.test-helpers.js'
import { CrossAdapter, crossWorld, type CrossHandle, type CrossWorld } from './cross-project.test-helpers.js'
import { RoutedCards, type RoutedCardsHost } from './routed-cards.js'
import { SessionManager } from './manager.js'
import { agentRunText } from './tool-answers.js'
import { addressOf, mailReader, wireHostMail } from './host-mail.test-helpers.js'
import { PERSON } from '../mail/address.js'
import { HUB_SENDER } from './hub-sender.js'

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
  const session = async (preset: PermissionPreset = 'normal') =>
    (await w.mgr.createSession({ projectId: w.caller.id, cwd: w.caller.path, tool: 'claude', permissionPreset: preset })).id
  /** A parent with a child it started without waiting; the child is in the turn the parent's task opened */
  const parentAndChild = async (preset: PermissionPreset = 'normal') => {
    w.store.permissions.setProjectConsent(w.caller.id, w.caller.id, 'agents')
    const parent = await session(preset)
    const r = await w.mgr.startAgent(parent, { task: 'write the schema', wait: false })
    if (!r.ok) throw new Error(r.error)
    return { parent, child: r.sessionId, cards: answering(handleOf(r.sessionId)) }
  }
  /** Rows in the giver's conversation that name the session as their source */
  const shownIn = (giver: string, session: string) =>
    w.store.messages.loadMessages(giver, 50).filter((m) => m.role === 'user' && (m.payload as { from?: { sessionId: string } }).from?.sessionId === session)

  it('tells the parent of a question by mail, shown as from the child, that only the person answers', async () => {
    const { parent, child, cards } = await parentAndChild()
    cards.ask('q-1')
    const [notice] = mail.told(parent, child)
    // The notice is the host's words: never the question's text, and no call that answers it
    expect(notice!.message).toMatchObject({ sender: 'centralu', kind: 'notice', facts: { card: { requestId: 'q-1', kind: 'question', handle: expect.stringMatching(/^q-1\./) } } })
    expect(notice!.message.body).not.toContain(QUESTION.question)
    expect(notice!.message.body).toContain('asking the person a question')
    expect(notice!.message.body).toContain('Only the person answers a card')
    expect(notice!.message.body).toContain('action="read"')
    expect(notice!.message.body).not.toMatch(/answer_question|action="answer"|You may answer/)
    // Given, it wakes the parent with the frame, and its conversation shows the notice as from the child
    await mail.deliver(parent)
    expect(shownIn(parent, child)).toHaveLength(1)
    expect(shownIn(parent, child)[0]!.payload).toMatchObject({ text: notice!.message.body, mail: true })
    const frame = handleOf(parent).sent.at(-1) ?? ''
    expect(frame).toContain(notice!.message.id)
    expect(frame).not.toContain(QUESTION.question)

    // Its status says the child waits on the person, with nothing to answer it by
    const status = await w.mgr.agentSession(parent, { sessionId: child, action: 'status' })
    expect(status).toMatchObject({ ok: true, state: 'asking', cards: [{ requestId: 'q-1', card: notice!.message.facts.card?.handle, kind: 'question', questions: [QUESTION] }] })
    const shown = agentRunText(status).text
    expect(shown).toContain('waits on the person: a card in its window')
    expect(shown).not.toContain('Which database')
    expect(shown).not.toMatch(/answer_question|action="answer"/)
    // The person answers it on the card
    w.mgr.inputs.answerQuestion(child, 'q-1', [{ question: QUESTION.question, answers: ['Postgres'] }])
    expect(cards.answered).toEqual([{ requestId: 'q-1', answers: [{ question: QUESTION.question, answers: ['Postgres'] }] }])
    expect(w.mgr.listSessions().find((s) => s.id === child)!.pendingQuestions).toEqual([])
  })

  it('still tells the parent once a hub’s Assistant’s words went into the parent’s task turn (#2290)', async () => {
    const { parent, child, cards } = await parentAndChild()
    // A hub from before #2280 gives work as its Assistant's words (`LinkedHost.sendFromHub`), here into the turn the parent's task runs
    await w.mgr.inputs.send(child, 'and seed it', undefined, { sessionId: HUB_SENDER, name: 'Assistant' })
    cards.ask('q-1')
    expect(mail.told(parent, child)).toHaveLength(1)
    expect(await w.mgr.agentSession(parent, { sessionId: child, action: 'status' })).toMatchObject({ ok: true, state: 'asking', cards: [{ requestId: 'q-1' }] })
  })

  it("returns the question from a parent's wait, and writes its notice as read", async () => {
    const { parent, child, cards } = await parentAndChild()
    const [task] = mail.read.tasks(addressOf(parent), child)
    const waiting = w.mgr.agentSession(parent, { sessionId: child, action: 'wait' })
    await new Promise((r) => setTimeout(r, 20))
    cards.ask('q-1')
    expect(await waiting).toMatchObject({ ok: true, state: 'asking', cards: [{ requestId: 'q-1' }] })
    // Told once, by the call itself: nothing waits to wake the parent
    expect(mail.told(parent, child)).toHaveLength(1)
    expect(mail.told(parent, child)[0]!.row).toMatchObject({ deliveredAt: expect.any(Number), readAt: expect.any(Number) })
    expect(mail.m.service.wakingFor(addressOf(parent))).toBe(false)
    // The person answers, the turn goes on, and its last response still answers the parent's task when it ends
    w.mgr.inputs.answerQuestion(child, 'q-1', [{ question: QUESTION.question, answers: ['Postgres'] }])
    handleOf(child).answer('schema written')
    await w.until(() => mail.read.reportsOn(task!.id).length === 1)
    expect(mail.read.reportsOn(task!.id)[0]!.facts.answer).toBe('schema written')
  })

  it("tells the parent of an approval without its detail, whatever the parent's preset", async () => {
    const { parent, child, cards } = await parentAndChild('auto')
    cards.approval('a-1')
    const [notice] = mail.told(parent, child)
    expect(notice!.message.body).toContain("waiting on the person's approval")
    expect(notice!.message.body).toContain('Only the person answers a card')
    expect(notice!.message.body).not.toContain('rm -rf')
    expect(await w.mgr.agentSession(parent, { sessionId: child, action: 'status' })).toMatchObject({ state: 'asking', cards: [{ requestId: 'a-1', kind: 'approval' }] })
    expect(cards.answered).toEqual([])
  })

  it('tells every sender with work open in the turn once, and no message of theirs answers it', async () => {
    // Two sessions of the caller's project ask one session of another, the second while the first's task runs: its task joins that turn
    const [a, b] = [await w.callerSession(), await w.callerSession()]
    for (const s of [a, b]) await w.mgr.updateSettings(s, { permissionPreset: 'auto' })
    const target = (await w.mgr.createSession({ projectId: w.target.id, cwd: w.target.path, tool: 'claude', permissionPreset: 'normal' })).id
    w.store.permissions.setProjectConsent(w.caller.id, w.target.id, 'delegate')
    const cards = answering(handleOf(target))
    const asking = w.mgr.askProject(a, { project: w.target.name, session: target, task: 'migrate it' })
    await w.until(() => handleOf(target).sent.length === 1)
    expect(await w.mgr.askProject(b, { project: w.target.name, session: target, task: 'and seed it' })).toMatchObject({ ok: true, state: 'mailed' })
    handleOf(target).acceptsAtOnce = true
    await mail.deliver(target)
    expect(handleOf(target).sent).toHaveLength(2)

    cards.approval('a-1')
    await asking
    // A kept CLI raises a standing card again under the next host: still once each
    handleOf(target).event({ type: 'approval_request', sessionId: target, requestId: 'a-1', detail: COMMAND })
    for (const giver of [a, b]) {
      expect(mail.told(giver, target)).toHaveLength(1)
      expect(await w.mgr.agentSession(giver, { sessionId: target, action: 'status' })).toMatchObject({ state: 'asking', cards: [{ requestId: 'a-1' }] })
      // A message answers nothing: the card's answer is its buttons
      try {
        mail.m.service.send(addressOf(giver), { to: [addressOf(target)], text: 'allow', replyTo: mail.told(giver, target)[0]!.message.id })
      } catch {
        // A reply to Centralu's notice may be refused: either way it answers nothing
      }
    }
    expect(cards.answered).toEqual([])
    expect(w.mgr.sessionInfo(target)?.pendingApproval?.requestId).toBe('a-1')
    // The person answers it on the card
    w.mgr.inputs.respondApproval(target, 'a-1', 'allow')
    expect(cards.answered).toEqual([{ requestId: 'a-1', decision: 'allow' }])
  })

  it('tells each sender on its own: one that cannot be told leaves the others told', async () => {
    const [a, b] = [await w.callerSession(), await w.callerSession()]
    const target = (await w.mgr.createSession({ projectId: w.target.id, cwd: w.target.path, tool: 'claude', permissionPreset: 'normal' })).id
    w.store.permissions.setProjectConsent(w.caller.id, w.target.id, 'delegate')
    const cards = answering(handleOf(target))
    void w.mgr.askProject(a, { project: w.target.name, session: target, task: 'migrate it' })
    await w.until(() => handleOf(target).sent.length === 1)
    expect(await w.mgr.askProject(b, { project: w.target.name, session: target, task: 'and seed it' })).toMatchObject({ ok: true, state: 'mailed' })
    await mail.deliver(target)
    const tell = w.mgr.mail.cards.tell.bind(w.mgr.mail.cards)
    vi.spyOn(w.mgr.mail.cards, 'tell').mockImplementation((giver, ...rest) => {
      if (giver === a) throw new Error('disk full')
      return tell(giver, ...rest)
    })
    cards.approval('a-1')
    expect(mail.told(a, target)).toEqual([])
    expect(mail.told(b, target)).toHaveLength(1)
  })

  it('takes back a notice not given yet once its card is void: the turn ended, or the person stopped it', async () => {
    for (const end of ['turn ends', 'stopped'] as const) {
      const { parent, child, cards } = await parentAndChild()
      cards.approval('a-1')
      expect(mail.told(parent, child)).toHaveLength(1)
      expect(mail.m.service.wakingFor(addressOf(parent))).toBe(true)
      if (end === 'turn ends') handleOf(child).answer('done without it')
      else handleOf(child).event({ type: 'state_change', sessionId: child, state: 'waiting_input', reason: 'interrupted' })
      await w.until(() => mail.told(parent, child).length === 0)
      // The parent hears what the turn's end says (its last response, or the stop notice), and nothing of the card
      await mail.deliver(parent)
      expect(shownIn(parent, child)).toEqual([])
    }
  })

  it('tells no one of a card in a later turn the person started, once the work it gave was answered', async () => {
    const { parent, child, cards } = await parentAndChild()
    handleOf(child).answer('schema written')
    await w.until(() => w.mgr.sessionInfo(child)?.state !== 'working')
    await w.mgr.inputs.send(child, 'now also add an index')
    cards.ask('q-person')
    await new Promise((r) => setTimeout(r, 30))
    expect(mail.told(parent, child)).toEqual([])
    expect(await w.mgr.agentSession(parent, { sessionId: child, action: 'status' })).not.toMatchObject({ state: 'asking' })
  })

  it("tells an ask_project caller of its target's question while its work is open; nothing else of that session is the caller's", async () => {
    const caller = await w.callerSession()
    const target = (await w.mgr.createSession({ projectId: w.target.id, cwd: w.target.path, tool: 'claude', permissionPreset: 'normal' })).id
    w.store.permissions.setProjectConsent(w.caller.id, w.target.id, 'delegate')
    const cards = answering(handleOf(target))
    const asking = w.mgr.askProject(caller, { project: w.target.name, session: target, task: 'migrate it' })
    await w.until(() => handleOf(target).sent.length === 1)
    cards.ask('q-x')
    expect(await asking).toMatchObject({ ok: true, state: 'asking', sessionId: target, cards: [{ requestId: 'q-x' }] })
    expect(await w.mgr.agentSession(caller, { sessionId: target, action: 'stop' })).toMatchObject({ ok: false })
    w.mgr.inputs.answerQuestion(target, 'q-x', [{ question: QUESTION.question, answers: ['Postgres'] }])
    handleOf(target).answer('migrated')
    expect(await w.mgr.askProject(caller, { project: w.target.name, session: target })).toMatchObject({ ok: true, state: 'done', answer: 'migrated' })
    // Its work was answered: nothing of that session is the caller's any more
    expect(await w.mgr.agentSession(caller, { sessionId: target, action: 'status' })).toMatchObject({ ok: false })
  })

  it('tells the Assistant of a card in work it sent with reportBack, which its read shows; a send without it asks for nothing back', async () => {
    const orch = await w.mgr.assistant()
    const tools = (w.mgr as unknown as { centraluToolsFor(id: string): import('../adapters/contract.js').CentraluTools }).centraluToolsFor(orch.id)
    const silent = await session()
    const quiet = answering(handleOf(silent))
    expect(await tools.sendToSession(silent, 'build it', false)).toEqual({ ok: true })
    quiet.ask('q-s')
    expect(mail.told(orch.id, silent)).toEqual([])
    expect((await tools.readSession(silent)).cards).toBeUndefined()

    const worker = await session()
    const cards = answering(handleOf(worker))
    expect(await tools.sendToSession(worker, 'build it', true)).toEqual({ ok: true })
    cards.ask('q-o')
    expect(mail.told(orch.id, worker)).toHaveLength(1)
    expect(mail.told(orch.id, worker)[0]!.message.body).toContain('Only the person answers a card')
    expect((await tools.readSession(worker)).cards).toMatchObject([{ requestId: 'q-o', kind: 'question' }])
    expect(cards.answered).toEqual([])
  })

  it('writes the person no notice of a card in their own work: they have the card itself', async () => {
    const target = (await w.mgr.createSession({ projectId: w.target.id, cwd: w.target.path, tool: 'claude', permissionPreset: 'normal' })).id
    mail.m.service.task(PERSON, addressOf(target), { text: 'the script asks', origin: 'mail', delivered: true })
    answering(handleOf(target)).approval('a-person-work')
    expect(mail.read.to(addressOf(PERSON))).toEqual([])
    expect(w.store.mailbox.watchedTo(addressOf(target))).toHaveLength(1)
  })
})

describe('a card handle is bound to the turn the mailbox recorded (#1948 review)', () => {
  it('differs across two turns with no stored row between them, for the same request id and question', () => {
    let turn = 4
    const meta = new Map([['s', { id: 's', pendingQuestions: [{ requestId: 'req-1', questions: [QUESTION] }] }]])
    const host = {
      meta,
      children: { latestTurnRows: () => ({ after: 7 }) },
      mail: { cards: { givers: () => ['g'], turn: () => turn } },
    } as unknown as RoutedCardsHost
    const cards = new RoutedCards(host)
    const first = cards.routedCards('s', 'g')[0]!.card
    turn = 5
    expect(cards.routedCards('s', 'g')[0]!.card).not.toBe(first)
  })
})

describe('cards across a host restart (#676, docs/plans/mailbox.md §10.6.4)', () => {
  let w: CrossWorld
  const hosts: SessionManager[] = []
  beforeEach(async () => {
    w = await crossWorld()
  })
  afterEach(async () => {
    for (const h of hosts.splice(0)) await h.tenure.disposeAll()
    await w.dispose()
  })

  /** A host on the world's store, its mail wired; `updateResume` is the data folder's lists of the turns an update cut (#1618) */
  const host = (updateResume?: UpdateResumeFolder) => {
    const claude = new CrossAdapter('claude')
    const mgr = new SessionManager(w.store, new Map<ToolName, AgentAdapter>([['claude', claude], ['codex', new CrossAdapter('codex')]]), () => {}, undefined, updateResume ? { updateResume } : {})
    hosts.push(mgr)
    const m = wireHostMail(mgr, w.store)
    return { mgr, claude, m }
  }
  /** A parent and the child it started on `h`, the child asking q-1 in the turn the parent's task opened; its notice is written and not given */
  const askedOn = async (h: ReturnType<typeof host>) => {
    w.store.permissions.setProjectConsent(w.caller.id, w.caller.id, 'agents')
    const parent = (await h.mgr.createSession({ projectId: w.caller.id, cwd: w.caller.path, tool: 'claude', permissionPreset: 'normal' })).id
    const r = await h.mgr.startAgent(parent, { task: 'write the schema', wait: false })
    if (!r.ok) throw new Error(r.error)
    h.claude.handles.get(parent)!.externalId = 'ext-parent'
    h.claude.handles.get(r.sessionId)!.externalId = 'ext-child'
    answering(h.claude.handles.get(r.sessionId)!).ask('q-1')
    return { parent, child: r.sessionId }
  }
  const told = (giver: string, session: string) => mailReader(w.store).to(addressOf(giver)).filter((x) => x.message.facts.card?.session === addressOf(session))

  it('tells the parent of a card in the turn the next host continues after an update cut it, once per card', async () => {
    const f = memoryUpdateFolder()
    const first = host(f)
    w.store.permissions.setProjectConsent(w.caller.id, w.caller.id, 'agents')
    const parent = (await first.mgr.createSession({ projectId: w.caller.id, cwd: w.caller.path, tool: 'claude', permissionPreset: 'normal' })).id
    const r = await first.mgr.startAgent(parent, { task: 'write the schema', wait: false })
    if (!r.ok) throw new Error(r.error)
    const child = r.sessionId
    first.claude.handles.get(parent)!.externalId = 'ext-parent'
    first.claude.handles.get(child)!.externalId = 'ext-child'
    answering(first.claude.handles.get(child)!).ask('q-1')
    expect(told(parent, child)).toHaveLength(1)
    // A linked hub's update stops the host while the parent's work runs
    first.mgr.tenure.stopForUpdate()
    await first.mgr.tenure.disposeAll()
    expect(f.turns()?.map((t) => t.id)).toContain(child)

    const next = host(f)
    await w.until(() => (next.claude.handles.get(child)?.sent.length ?? 0) === 1)
    // The parent's task is still open: a card in the continued turn is told, and the parent reads that it waits on the person
    answering(next.claude.handles.get(child)!).ask('q-2')
    expect(told(parent, child)).toHaveLength(2)
    expect(await next.mgr.agentSession(parent, { sessionId: child, action: 'status' })).toMatchObject({ state: 'asking', cards: [{ requestId: 'q-2' }] })
  })

  it('takes back a notice not given yet when the turn the next host continues after an update ends without its card', async () => {
    const f = memoryUpdateFolder()
    const first = host(f)
    const { parent, child } = await askedOn(first)
    expect(told(parent, child).map((x) => x.row.deliveredAt)).toEqual([null])
    first.mgr.tenure.stopForUpdate()
    await first.mgr.tenure.disposeAll()

    const next = host(f)
    await w.until(() => (next.claude.handles.get(child)?.sent.length ?? 0) === 1)
    next.claude.handles.get(child)!.answer('schema written')
    await w.until(() => told(parent, child).length === 0)
  })

  it('takes back at the next start a notice not given yet whose card a quit took with it', async () => {
    const first = host()
    const { parent, child } = await askedOn(first)
    expect(told(parent, child)).toHaveLength(1)
    await first.mgr.tenure.disposeAll()

    const next = host()
    next.m.afterReady()
    next.m.delivery.stop()
    expect(told(parent, child)).toEqual([])
  })
})
