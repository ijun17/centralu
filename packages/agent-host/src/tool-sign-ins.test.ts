import { describe, expect, it } from 'vitest'
import { setupOfDetection, type NormalizedEvent, type ToolSetup } from '@cc/protocol'
import { ToolSignIns } from './tool-sign-ins.js'

const signedOut = (sessionId: string): NormalizedEvent => ({ type: 'error', sessionId, error: { code: 'not_logged_in', message: 'Claude Code is not signed in.', retryable: false } })

function signIns() {
  const told: NormalizedEvent[] = []
  const tools: Record<string, 'claude' | 'antigravity' | 'codex'> = { s1: 'claude', s2: 'claude', a1: 'antigravity', c1: 'codex' }
  const s = new ToolSignIns((e) => told.push(e), (id) => tools[id], async () => null)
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

describe('whether a session can read mail now (owner, #2813)', () => {
  it('asks a detect again only for a tool found signed out, by a turn of any tool or a detect, and goes by what it finds', async () => {
    const asked: string[] = []
    const found = { loggedIn: false }
    const s = new ToolSignIns(() => {}, (id) => (id === 'c1' ? 'codex' : 'claude'), async (tool) => (asked.push(tool), { label: tool, setup: setupOfDetection(true, found.loggedIn) }))
    expect(await s.signedOut('s1')).toBeNull()
    s.observe(signedOut('c1'))
    expect(await s.signedOut('c1')).toBe('codex')
    s.detected('claude', setupOfDetection(true, false))
    expect(await s.signedOut('s1')).toBe('claude')
    found.loggedIn = true
    expect(await s.signedOut('s1')).toBeNull()
    expect(await s.signedOut('s1')).toBeNull()
    expect(asked).toEqual(['codex', 'codex', 'claude', 'claude'])
  })

  it('lets the mail go when the detect asked again fails: it says nothing of the sign-in', async () => {
    const s = new ToolSignIns(() => {}, () => 'claude', async () => {
      throw new Error('spawn claude ENOENT')
    })
    s.observe(signedOut('s1'))
    expect(await s.signedOut('s1')).toBeNull()
  })
})

describe('a sign-in that stops working (#2903)', () => {
  const settle = () => new Promise((r) => setImmediate(r))
  function codex() {
    const told: NormalizedEvent[] = []
    const lost: unknown[][] = []
    const disk: { setup: ToolSetup; signInStamp?: string } = { setup: setupOfDetection(true, true), signInStamp: 'stamp-1' }
    let now = 100
    const s = new ToolSignIns((e) => told.push(e), (id) => (id === 'c1' ? 'codex' : undefined), async () => ({ label: 'Codex', ...disk }), (...a) => lost.push(a), () => now++)
    return { s, told, lost, disk }
  }
  const out = { type: 'tool_setup', tool: 'codex', setup: setupOfDetection(true, false) }
  const ready = { type: 'tool_setup', tool: 'codex', setup: setupOfDetection(true, true) }

  it('a refused usage read of a tool found signed in raises one notice, and its detect says signed out until the sign-in file changes', async () => {
    const { s, told, lost, disk } = codex()
    expect(s.detected('codex', setupOfDetection(true, true), 'stamp-1').state).toBe('ready')
    s.usageRead('codex', 'refused')
    s.observe(signedOut('c1'))
    s.usageRead('codex', 'refused')
    await settle()
    expect(lost).toEqual([['codex', 'usage', 100]])
    expect(told).toEqual([out])
    expect(s.detected('codex', setupOfDetection(true, true), 'stamp-1').state).toBe('signed_out')
    expect(told).toEqual([out])

    disk.signInStamp = 'stamp-2'
    expect(s.detected('codex', setupOfDetection(true, true), 'stamp-2').state).toBe('ready')
    expect(told).toEqual([out, ready])
    s.observe(signedOut('c1'))
    await settle()
    expect(lost).toEqual([['codex', 'usage', 100], ['codex', 'turn', 101]])
  })

  it('a refusal before any detect, or after the sign-in file changed, is held against the file as it is then: one notice per break', async () => {
    const { s, lost } = codex()
    s.usageRead('codex', 'refused')
    await settle()
    expect(s.detected('codex', setupOfDetection(true, true), 'stamp-1').state).toBe('signed_out')
    s.usageRead('codex', 'refused')
    await settle()
    expect(lost).toEqual([['codex', 'usage', 100]])

    const later = codex()
    later.s.detected('codex', setupOfDetection(true, true), 'stamp-1')
    later.disk.signInStamp = 'stamp-2'
    later.s.observe(signedOut('c1'))
    await settle()
    expect(later.s.detected('codex', setupOfDetection(true, true), 'stamp-2').state).toBe('signed_out')
    later.s.observe(signedOut('c1'))
    await settle()
    expect(later.lost).toEqual([['codex', 'turn', 100]])
  })

  it('a usage read that works, or a turn that ends, ends the refusal', async () => {
    const { s, told, lost } = codex()
    s.detected('codex', setupOfDetection(true, true), 'stamp-1')
    s.usageRead('codex', 'refused')
    await settle()
    s.usageRead('codex', 'read')
    expect(told).toEqual([out, ready])
    expect(s.detected('codex', setupOfDetection(true, true), 'stamp-1').state).toBe('ready')
    s.observe(signedOut('c1'))
    await settle()
    s.observe({ type: 'turn_complete', sessionId: 'c1' })
    expect(s.detected('codex', setupOfDetection(true, true), 'stamp-1').state).toBe('ready')
    expect(lost).toHaveLength(2)
  })

  it('raises no notice for a tool a detect already found signed out, one never signed in, nor a read that failed for another reason', async () => {
    const { s, lost, disk } = codex()
    s.detected('codex', setupOfDetection(true, false))
    s.usageRead('codex', 'refused')
    s.observe(signedOut('c1'))
    await settle()
    expect(lost).toEqual([])

    const never = codex()
    never.disk.setup = setupOfDetection(true, false)
    delete never.disk.signInStamp
    never.s.usageRead('codex', 'refused')
    await settle()
    expect(never.lost).toEqual([])

    disk.signInStamp = 'stamp-1'
    s.detected('codex', setupOfDetection(true, true), 'stamp-1')
    s.usageRead('codex', 'failed')
    await settle()
    expect(lost).toEqual([])
  })

  it('a tool whose detect gives no sign-in stamp goes by its detect, and its break still raises one notice', async () => {
    const { s, lost, disk } = codex()
    delete disk.signInStamp
    s.detected('codex', setupOfDetection(true, true))
    s.usageRead('codex', 'refused')
    await settle()
    expect(s.detected('codex', setupOfDetection(true, true)).state).toBe('ready')
    s.usageRead('codex', 'refused')
    await settle()
    expect(lost).toEqual([['codex', 'usage', 100]])
  })
})
