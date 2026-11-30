import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { crossWorld, type CrossWorld } from './cross-project.test-helpers.js'
import type { SessionInfo } from '@cc/protocol'
import { agentRunText } from './tool-answers.js'
import { agentState, cleanUpDue, ownAgents, type OwnAgentsHost } from './own-agents.js'
import type { HostMail } from '../mail/host-mail.js'
import { addressOf, mailReader, wireHostMail } from './host-mail.test-helpers.js'

/**
 * Finished children left behind (#690): on 2026-10-14 a parent used fourteen children's answers and deleted none until
 * the person said it could. It had the delete all along and forgot the last step; nothing it read named it. What it
 * reads now names the archive where it uses the result, and how many others it left.
 */
describe('a parent is told to clean up the children whose answers it used (#690)', () => {
  let w: CrossWorld
  let m: HostMail
  beforeEach(async () => {
    w = await crossWorld()
    m = wireHostMail(w.mgr, w.store)
    m.delivery.start()
    w.store.permissions.setProjectConsent(w.caller.id, w.caller.id, 'agents')
  })
  afterEach(async () => {
    m.delivery.stop()
    await w.dispose()
  })

  const handleOf = (id: string) => w.adapters.get('claude')!.handles.get(id) ?? w.adapters.get('codex')!.handles.get(id)
  const session = async () => (await w.mgr.createSession({ projectId: w.caller.id, cwd: w.caller.path, tool: 'claude', permissionPreset: 'normal' })).id
  const startRunning = async (s: string, task: string) => {
    const r = await w.mgr.startAgent(s, { task, wait: false })
    expect(r).toMatchObject({ ok: true, state: 'working' })
    const id = r.ok ? r.sessionId : ''
    await w.until(() => !!handleOf(id)?.sent.length)
    return id
  }
  /** Centralu's reports to the parent on a child's work, as the mailbox keeps them (docs/plans/mailbox.md §10.6.3) */
  const reportOf = (parent: string, child: string) =>
    mailReader(w.store)
      .between('centralu', addressOf(parent), 'report')
      .filter((r) => r.facts.about?.session === addressOf(child))
      .map((r) => r.body)
  /** The line that names archiving `id`, as every report and answer writes it */
  const archive = (id: string) => `sessions(action="archive", args={id: "${id.slice(0, 8)}"})`

  it("a finished child's report names its archive, and how many of the parent's other children are at rest", async () => {
    const s = await session()
    const one = await startRunning(s, 'first job')
    const two = await startRunning(s, 'second job')

    handleOf(one)!.answer('first done')
    await w.until(() => reportOf(s, one).length === 1)
    const first = reportOf(s, one)[0]!
    expect(first).toContain('[Centralu] The session ended its turn.')
    expect(first).toContain(`Archive it once its answer is used: ${archive(one)}.`)
    // And when to keep it instead (#1482)
    expect(first).toContain('Keep it only if more work on the same thing is coming soon')
    // The other child still works: nothing else is at rest
    expect(first).not.toContain('other session you started')

    handleOf(two)!.answer('second done')
    await w.until(() => reportOf(s, two).length === 1)
    const second = reportOf(s, two)[0]!
    expect(second).toContain(`Archive it once its answer is used: ${archive(two)}.`)
    expect(second).toContain('1 other session you started has ended its turn and remains: sessions(action="find") shows them.')
  })

  it("names several other children at rest in the plural", async () => {
    const s = await session()
    const [a, b, c] = [await startRunning(s, 'job a'), await startRunning(s, 'job b'), await startRunning(s, 'job c')]
    for (const [child, text] of [[a, 'a done'], [b, 'b done'], [c, 'c done']] as const) {
      handleOf(child)?.answer(text)
      await w.until(() => reportOf(s, child).length === 1)
    }
    expect(reportOf(s, c)[0]).toContain('2 other sessions you started have ended their turns and remain: sessions(action="find") shows them.')
  })

  it("an Assistant's report names the archive and the list with the same tools every session has (#850)", async () => {
    const orch = (await w.mgr.createSession({ projectId: null, cwd: w.caller.path, tool: 'claude', permissionPreset: 'auto', kind: 'orchestrator' })).id
    const one = await startRunning(orch, 'first job')
    const two = await startRunning(orch, 'second job')
    handleOf(one)!.answer('first done')
    await w.until(() => reportOf(orch, one).length === 1)
    handleOf(two)!.answer('second done')
    await w.until(() => reportOf(orch, two).length === 1)
    const told = reportOf(orch, two)[0]!
    expect(told).toContain(`Archive it once its answer is used: ${archive(two)}.`)
    expect(told).toContain('remains: sessions(action="find") shows them.')
    expect(told).not.toContain('centralu(')
  })

  it('delete refuses a child at rest in its turn whose own background work runs, and takes it once that work ended (#2158)', async () => {
    const s = await session()
    const child = await startRunning(s, 'job')
    handleOf(child)!.answer('done')
    await w.until(() => reportOf(s, child).length === 1)
    const meta = (w.mgr as unknown as { meta: Map<string, { backgroundTasks: object[] }> }).meta.get(child)!
    meta.backgroundTasks = [{ id: 'dev', kind: 'shell', description: 'npm run dev', status: 'running' }]
    expect(await w.mgr.agentSession(s, { sessionId: child, action: 'delete' })).toMatchObject({ ok: false, error: expect.stringContaining('and its background work to finish') })
    meta.backgroundTasks = [{ id: 'dev', kind: 'shell', description: 'npm run dev', status: 'completed' }]
    expect(await w.mgr.agentSession(s, { sessionId: child, action: 'delete' })).toMatchObject({ ok: true, state: 'deleted' })
  })

  it("status under auto names the archive only on the caller's own child, never on the person's session or its own", async () => {
    const s = await session()
    const mine = await startRunning(s, 'my job')
    handleOf(mine)!.answer('done')
    await w.until(() => reportOf(s, mine).length === 1)
    const persons = await session()
    await w.mgr.updateSettings(s, { permissionPreset: 'auto' })
    expect(agentRunText(await w.mgr.agentSession(s, { sessionId: mine, action: 'status' })).text).toContain(archive(mine))
    const other = agentRunText(await w.mgr.agentSession(s, { sessionId: persons, action: 'status' }))
    expect(other.text).toContain('is not working on anything')
    expect(other.text).not.toContain('action="archive"')
    expect(agentRunText(await w.mgr.agentSession(s, { sessionId: s, action: 'status' })).text).not.toContain('action="archive"')
  })

})

describe('the answers that hand a child back (#690)', () => {
  const base = { ok: true as const, sessionId: 'c1', sessionName: 'job', tool: 'claude' }
  it('done and at_rest end with the archive only when it is due; working, stopped and deleted never', () => {
    const del = 'sessions(action="archive", args={id: "c1"})'
    expect(agentRunText({ ...base, state: 'done', answer: 'x', readable: [], outside: [], cleanUp: true }).text).toContain(del)
    // The wait and status answer says when to keep the child instead (#1482)
    expect(agentRunText({ ...base, state: 'done', answer: 'x', readable: [], outside: [], cleanUp: true }).text).toContain('Keep it only if more work on the same thing is coming soon')
    expect(agentRunText({ ...base, state: 'done', answer: 'x', readable: [], outside: [] }).text).not.toContain('Keep it only if')
    expect(agentRunText({ ...base, state: 'at_rest', answer: 'x', sessionState: 'idle', cleanUp: true }).text).toContain(del)
    expect(agentRunText({ ...base, state: 'done', answer: 'x', readable: [], outside: [] }).text).not.toContain(del)
    expect(agentRunText({ ...base, state: 'at_rest', answer: 'x', sessionState: 'idle' }).text).not.toContain(del)
    expect(agentRunText({ ...base, state: 'working', reported: true }).text).not.toContain(del)
    expect(agentRunText({ ...base, state: 'stopped' }).text).not.toContain(del)
    expect(agentRunText({ ...base, state: 'deleted' }).text).not.toContain(del)
  })

  it('is due only for its own child whose work is over: not cut short, limited, failed, or owing a report', () => {
    const child = (over: Partial<SessionInfo> = {}) => ({ id: 'c', askedBy: 'p', state: 'idle', interruption: null, ...over }) as unknown as SessionInfo
    expect(cleanUpDue(child(), 'p')).toBe(true)
    expect(cleanUpDue(child(), 'someone else')).toBe(false)
    expect(cleanUpDue(child({ askedBy: null }), 'p')).toBe(false)
    expect(cleanUpDue(child({ interruption: { reason: 'network' } as SessionInfo['interruption'] }), 'p')).toBe(false)
    expect(cleanUpDue(child({ state: 'error' }), 'p')).toBe(false)
    expect(cleanUpDue(child({ state: 'limited' }), 'p')).toBe(false)
    expect(cleanUpDue(child(), 'p', 'Its own background work is still running')).toBe(false)
  })

})

describe("whose agents list shows, and where each stands (#690 review)", () => {
  const info = (id: string, over: Partial<SessionInfo> = {}) =>
    ({ id, projectId: 'p1', askedBy: 'parent', parentSessionId: null, state: 'idle', interruption: null, pendingApproval: null, pendingQuestions: [], createdAt: 1, ...over }) as unknown as SessionInfo
  const hostWith = (sessions: SessionInfo[], opts: { trashing?: string[]; running?: string[] } = {}): OwnAgentsHost =>
    ({
      meta: new Map(sessions.map((s) => [s.id, s])),
      trashing: new Map((opts.trashing ?? []).map((id) => [id, Promise.resolve()])),
      children: { delegations: new Map((opts.running ?? []).map((id) => [`parent>${id}`, { sessionId: id, settled: false }])) },
    }) as unknown as OwnAgentsHost

  it("takes the caller's own children in its project, oldest first; not another project's, one being trashed, or a parentSessionId-only link", () => {
    const host = hostWith(
      [
        info('parent', { askedBy: null }),
        info('late', { createdAt: 3 }),
        info('early', { createdAt: 2 }),
        info('elsewhere', { projectId: 'p2' }),
        info('leaving'),
        info('legacy', { askedBy: null, parentSessionId: 'parent' }),
        info('theirs', { askedBy: 'sibling' }),
      ],
      { trashing: ['leaving'] },
    )
    expect(ownAgents(host, 'parent').map((s) => s.id)).toEqual(['early', 'late'])
  })

  it('a delegation still running reads as working, a stopped turn as stopped, a card as waiting', () => {
    const host = hostWith([info('parent', { askedBy: null })], { running: ['busy'] })
    expect(agentState(host, info('busy'))).toBe('working')
    expect(agentState(host, info('idle'))).toBe('finished')
    expect(agentState(host, info('cut', { interruption: { reason: 'network' } as SessionInfo['interruption'] }))).toBe('stopped')
    expect(agentState(host, info('limited', { state: 'limited' }))).toBe('stopped')
    expect(agentState(host, info('asks', { pendingQuestions: [{}] as unknown as SessionInfo['pendingQuestions'] }))).toBe('waiting')
    // The state says a card stands even where the card is not carried (#2158): waiting, as a card is
    expect(agentState(host, info('approves', { state: 'waiting_approval' }))).toBe('waiting')
  })

  // #2146 (owner decision 2026-11-09): a turn that ended while its own background work runs is not finished
  it('a turn ended while its own background commands or background subagents run reads as paused', () => {
    const host = hostWith([info('parent', { askedBy: null })])
    const task = (kind: 'agent' | 'shell', over = {}) => ({ id: `t-${kind}`, kind, description: kind, status: 'running' as const, ...over })
    const at = (state: string, tasks: object[]) => agentState(host, info('c', { state, backgroundTasks: tasks } as unknown as Partial<SessionInfo>))
    expect(at('waiting_input', [task('agent')])).toBe('paused')
    expect(at('idle', [task('shell')])).toBe('paused')
    // A timer a tool holds (`/loop`) or an ambient task is not work; ended work is not running
    expect(at('waiting_input', [task('shell', { timer: true }), task('agent', { ambient: true })])).toBe('finished')
    expect(at('waiting_input', [task('agent', { status: 'completed' })])).toBe('finished')
    // A turn that hit a limit or was cut short says so
    expect(at('limited', [task('agent')])).toBe('stopped')
    expect(agentState(host, info('cut', { backgroundTasks: [task('agent')], interruption: { reason: 'network' } } as unknown as Partial<SessionInfo>))).toBe('stopped')
  })
})
