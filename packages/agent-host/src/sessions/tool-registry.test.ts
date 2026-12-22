import { describe, expect, it } from 'vitest'
import type { AgentAdapter } from '../adapters/contract.js'
import { ToolRegistry } from './tool-registry.js'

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
  const registry = (t: ReturnType<typeof tool>, clock: { now: number }, readyToStart = async () => {}) =>
    new ToolRegistry({ store: {} as never, adapters: new Map([[t.adapter.tool, t.adapter]]), readyToStart }, () => ({}) as never, () => clock.now)

  it('answers from the window\'s detect within a minute, and asks again after it', async () => {
    const t = tool('codex')
    const clock = { now: 0 }
    const r = registry(t, clock)
    await r.detect(t.adapter)
    clock.now = 59_999
    expect((await r.usable(t.adapter)).loggedIn).toBe(true)
    expect(t.detects).toBe(1)
    t.loggedIn = false
    clock.now = 60_000
    expect((await r.usable(t.adapter)).loggedIn).toBe(false)
    expect(t.detects).toBe(2)
  })

  it('asks only once a running update of the tool has ended, as the tool can be missing until then (#2985)', async () => {
    const t = tool('codex')
    let end = () => {}
    const found = registry(t, { now: 0 }, () => new Promise((resolve) => (end = resolve))).detect(t.adapter)
    await Promise.resolve()
    expect(t.detects).toBe(0)
    end()
    expect((await found).installed).toBe(true)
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
