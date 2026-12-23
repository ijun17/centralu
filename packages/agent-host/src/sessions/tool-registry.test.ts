import { describe, expect, it } from 'vitest'
import type { AgentAdapter } from '../adapters/contract.js'
import { ToolRegistry } from './tool-registry.js'

function tool(name: string) {
  const t = {
    detects: 0,
    installed: true,
    loggedIn: true,
    adapter: {
      tool: name,
      detect: async () => {
        t.detects++
        return { tool: name, installed: t.installed, loggedIn: t.loggedIn, detail: '' }
      },
    } as unknown as AgentAdapter,
  }
  return t
}

describe('with no version service yet', () => {
  it('knows no installed version, and holds no start back', async () => {
    const r = new ToolRegistry({ store: {} as never, adapters: new Map(), versions: { peek: () => undefined } }, () => ({}) as never)
    expect(r.versionHint('codex')).toBeNull()
    await expect(r.readyToStart('codex')).resolves.toBeUndefined()
  })
})

describe('a switch reuses a recent detect that found the tool ready (#2786)', () => {
  const registry = (t: ReturnType<typeof tool>, clock: { now: number }, readyToStart = async () => {}) =>
    new ToolRegistry({ store: {} as never, adapters: new Map([[t.adapter.tool, t.adapter]]), versions: { peek: () => ({ installedNow: () => null, readyToStart }) } }, () => ({}) as never, () => clock.now)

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

  it('answers at once while an update runs, and asks again after it only when the tool is missing meanwhile (#2985)', async () => {
    const t = tool('codex')
    let end = () => {}
    const r = registry(t, { now: 0 }, () => new Promise((resolve) => (end = resolve)))
    expect((await r.detect(t.adapter)).installed).toBe(true)
    t.installed = false
    const found = r.detect(t.adapter)
    await Promise.resolve()
    t.installed = true
    end()
    expect((await found).installed).toBe(true)
    expect(t.detects).toBe(3)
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
