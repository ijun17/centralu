import { afterEach, describe, expect, it, vi } from 'vitest'
import { setupOfDetection, type NormalizedEvent, type SessionInfo } from '@cc/protocol'
import { signInRecheckFor, START_CHECK_MS, ToolSignIns } from './tool-sign-ins.js'

const signedOut = (sessionId: string): NormalizedEvent => ({ type: 'error', sessionId, error: { code: 'not_logged_in', message: 'Claude Code is not signed in.', retryable: false } })

/** Claude signs in from a terminal and Antigravity through Centralu, as their detects said; Codex was never detected */
function signIns() {
  const told: NormalizedEvent[] = []
  const tools: Record<string, 'claude' | 'antigravity' | 'codex'> = { s1: 'claude', s2: 'claude', a1: 'antigravity', c1: 'codex' }
  const s = new ToolSignIns((e) => told.push(e), (id) => tools[id])
  s.detected('claude', setupOfDetection(true, true))
  s.detected('antigravity', { state: 'ready', install: 'centralu', signIn: 'centralu' })
  return { s, told }
}

describe('a tool a turn found signed out', () => {
  it('is told to the windows once, as signed out, and from then on every detect that finds it in another state is told', () => {
    const { s, told } = signIns()
    const out = { type: 'tool_setup', tool: 'claude', setup: setupOfDetection(true, false) }
    const ready = { type: 'tool_setup', tool: 'claude', setup: setupOfDetection(true, true) }
    s.observe(signedOut('s1'))
    s.observe(signedOut('s2'))
    s.detected('claude', setupOfDetection(true, false))
    expect(told).toEqual([out])
    s.detected('claude', setupOfDetection(true, true))
    s.detected('claude', setupOfDetection(true, true))
    expect(told).toEqual([out, ready])
    // The windows keep the ready they were told over their own detects: a sign-out a detect finds is told as well
    s.detected('claude', setupOfDetection(true, false))
    expect(told).toEqual([out, ready, out])
    s.observe(signedOut('s1'))
    expect(told).toHaveLength(3)
  })

  it('tells nothing for another error, a detect of a tool never told, or a tool its detect did not find signed in from a terminal', () => {
    const { s, told } = signIns()
    s.observe({ type: 'error', sessionId: 's1', error: { code: 'internal', message: 'boom', retryable: true } })
    s.observe(signedOut('a1'))
    s.observe(signedOut('c1'))
    s.observe(signedOut('gone'))
    s.detected('claude', setupOfDetection(true, true))
    s.detected('claude', { state: 'ready', install: 'terminal', signIn: 'none' })
    s.observe(signedOut('s1'))
    expect(told).toEqual([])
  })
})

/** Mail to a signed-out tool's sessions waits for its sign-in, and the host itself looks while some waits (#2445) */
describe('mail held for a tool a turn found signed out', () => {
  function world(opts: { held?: boolean } = {}) {
    const detects: string[] = []
    const released: string[] = []
    let next = setupOfDetection(true, false)
    const tools: Record<string, 'claude' | 'codex'> = { s1: 'claude', c1: 'codex' }
    const s = new ToolSignIns(() => {}, (id) => tools[id], {
      detect: async (tool) => (detects.push(tool), next),
      held: () => opts.held ?? true,
      released: (tool) => void released.push(tool),
      everyMs: 1000,
    })
    return { s, detects, released, signIn: () => (next = setupOfDetection(true, true)) }
  }
  afterEach(() => vi.useRealTimers())

  it('holds only a tool a turn found signed out, until a window’s detect finds it signed in, which releases it once', () => {
    const w = world()
    expect(w.s.holds('claude')).toBe(false)
    w.s.observe(signedOut('s1'))
    expect([w.s.holds('claude'), w.s.holds('codex')]).toEqual([true, false])
    w.s.detected('claude', setupOfDetection(true, false))
    expect(w.s.holds('claude')).toBe(true)
    w.s.detected('claude', setupOfDetection(true, true))
    w.s.detected('claude', setupOfDetection(true, true))
    expect(w.s.holds('claude')).toBe(false)
    expect(w.released).toEqual(['claude'])
  })

  it('detects the tool every few minutes while mail waits, with no window, and releases it once signed in', async () => {
    vi.useFakeTimers()
    const w = world()
    w.s.observe(signedOut('s1'))
    expect(w.s.holds('claude')).toBe(true)
    await vi.advanceTimersByTimeAsync(1000)
    expect(w.detects).toEqual(['claude'])
    expect(w.released).toEqual([])
    w.signIn()
    await vi.advanceTimersByTimeAsync(1000)
    expect(w.detects).toEqual(['claude', 'claude'])
    expect(w.released).toEqual(['claude'])
    // Signed in: nothing is asked any more
    await vi.advanceTimersByTimeAsync(5000)
    expect(w.detects).toHaveLength(2)
  })

  it('asks nothing while no mail waits for the tool', async () => {
    vi.useFakeTimers()
    const w = world({ held: false })
    w.s.observe(signedOut('s1'))
    w.s.holds('claude')
    await vi.advanceTimersByTimeAsync(5000)
    expect(w.detects).toEqual([])
  })
})

describe("the host's re-check over its sessions and mailbox (#2445)", () => {
  it('asks the tool’s detect, sees mail waiting for any session of the tool, and pokes each of them once signed in', async () => {
    const poked: string[] = []
    const waiting = new Set(['s2'])
    const sessions = [{ id: 's1', tool: 'claude' }, { id: 's2', tool: 'claude' }, { id: 'c1', tool: 'codex' }] as SessionInfo[]
    const r = signInRecheckFor({
      sessions: () => sessions,
      adapters: new Map([['claude', { detect: async () => ({ tool: 'claude' as const, installed: true, loggedIn: true, detail: '' }) }]]),
      mail: () => ({ undelivered: (id) => waiting.has(id), sessionChanged: (id) => void poked.push(id) }),
    })
    expect([r.held('claude'), r.held('codex')]).toEqual([true, false])
    expect(await r.detect('claude')).toEqual(setupOfDetection(true, true))
    await expect(r.detect('codex')).rejects.toThrow('no adapter for codex')
    r.released('claude')
    expect(poked).toEqual(['s1', 's2'])
  })

  it('keeps mail held on a detect that cannot tell, and goes on after a re-check that throws', async () => {
    vi.useFakeTimers()
    const said = vi.spyOn(console, 'error').mockImplementation(() => {})
    let calls = 0
    const released: string[] = []
    const s = new ToolSignIns(() => {}, () => 'claude', {
      detect: async () => {
        if (++calls === 1) throw new Error('timed out')
        return calls === 2 ? setupOfDetection(false, false) : setupOfDetection(true, true)
      },
      held: () => true,
      released: (tool) => void released.push(tool),
      everyMs: 1000,
    })
    s.observe(signedOut('s1'))
    s.holds('claude')
    await vi.advanceTimersByTimeAsync(1000)
    await vi.advanceTimersByTimeAsync(1000)
    expect([calls, released]).toEqual([2, []])
    await vi.advanceTimersByTimeAsync(1000)
    expect(released).toEqual(['claude'])
    expect(said).toHaveBeenCalledTimes(1)
    said.mockRestore()
  })
})

/** A host's start, while mail waits for a tool the host before it held (#2614): the hold was in memory, so the start asks the tool */
describe('the start of a host while mail waits for a tool', () => {
  function start(answer: () => Promise<ReturnType<typeof setupOfDetection>>, held = true) {
    const detects: string[] = []
    const released: string[] = []
    const s = new ToolSignIns(() => {}, () => 'claude', {
      detect: (tool) => (detects.push(tool), answer()),
      held: (tool) => held && tool === 'claude',
      released: (tool) => void released.push(tool),
      everyMs: 1000,
    })
    return { s, detects, released }
  }
  afterEach(() => vi.useRealTimers())

  it('holds a tool with mail waiting until its detect answers; signed out, it stays held', async () => {
    const w = start(async () => setupOfDetection(true, false))
    const checked = w.s.checkAtStart(['claude', 'codex'])
    expect([w.s.holds('claude'), w.s.holds('codex')]).toEqual([true, false])
    await checked
    expect(w.detects).toEqual(['claude'])
    expect(w.s.holds('claude')).toBe(true)
    expect(w.released).toEqual([])
  })

  it.each([
    ['signed in', async () => setupOfDetection(true, true)],
    ['not able to tell', async () => setupOfDetection(true, null)],
    ['a detect that fails', () => Promise.reject(new Error('spawn ENOENT'))],
  ] as const)('lets the mail go once the detect answers %s', async (_, answer) => {
    const w = start(answer)
    const checked = w.s.checkAtStart(['claude'])
    expect(w.s.holds('claude')).toBe(true)
    await checked
    expect(w.s.holds('claude')).toBe(false)
    expect(w.released).toEqual(['claude'])
  })

  it('lets the mail go when the detect does not answer in time', async () => {
    vi.useFakeTimers()
    const w = start(() => new Promise(() => {}))
    const checked = w.s.checkAtStart(['claude'])
    await vi.advanceTimersByTimeAsync(START_CHECK_MS)
    await checked
    expect([w.s.holds('claude'), w.released]).toEqual([false, ['claude']])
  })

  it('asks nothing of a tool no mail waits for', async () => {
    const w = start(async () => setupOfDetection(true, false), false)
    await w.s.checkAtStart(['claude'])
    expect([w.detects, w.s.holds('claude')]).toEqual([[], false])
  })
})
