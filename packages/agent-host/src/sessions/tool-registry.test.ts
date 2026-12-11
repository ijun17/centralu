import { describe, expect, it } from 'vitest'
import type { AgentAdapter } from '../adapters/contract.js'
import { ToolRegistry } from './tool-registry.js'

/** A tool whose detect is counted and answers what the test sets */
function tool(name: string) {
  const t = {
    detects: 0,
    loggedIn: true,
    adapter: {
      tool: name,
      detect: async () => {
        t.detects++
        return { tool: name, installed: true, loggedIn: t.loggedIn, detail: '' }
      },
    } as unknown as AgentAdapter,
  }
  return t
}

describe('a switch reuses a recent detect that found the tool ready (#2786)', () => {
  const registry = (t: ReturnType<typeof tool>, clock: { now: number }) =>
    new ToolRegistry({ store: {} as never, adapters: new Map([[t.adapter.tool, t.adapter]]) }, () => ({}) as never, () => clock.now)

  it('answers from the window\'s detect within a minute, and asks again after it', async () => {
    const t = tool('codex')
    const clock = { now: 0 }
    const r = registry(t, clock)
    await r.detect(t.adapter)
    clock.now = 59_999
    expect((await r.usable(t.adapter)).loggedIn).toBe(true)
    expect(t.detects).toBe(1)
    // Signed out since: an old answer would switch to a tool that cannot come up
    t.loggedIn = false
    clock.now = 60_000
    expect((await r.usable(t.adapter)).loggedIn).toBe(false)
    expect(t.detects).toBe(2)
  })

  it('asks again a tool last found signed out, however recent the answer', async () => {
    const t = tool('codex')
    const r = registry(t, { now: 0 })
    t.loggedIn = false
    await r.detect(t.adapter)
    t.loggedIn = true
    expect((await r.usable(t.adapter)).loggedIn).toBe(true)
    expect(t.detects).toBe(2)
  })
})
