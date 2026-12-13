import { describe, expect, it } from 'vitest'
import { callWindow } from './window-rpc.js'

describe("the Assistant's calls through the window's RPC", () => {
  it('reads an answer through its result schema, so a field an older host never sent has its default', async () => {
    const old = async () => ({ restarted: ['s1'] })
    expect(await callWindow(old, 'agents.applyVersions', {})).toEqual({ restarted: ['s1'], busy: [] })
  })

  it('refuses a method outside the list the Assistant calls, before anything is asked', async () => {
    let asked = false
    await expect(callWindow(async () => void (asked = true), 'sessions.delete' as never, {} as never)).rejects.toThrow('is not one of the methods the Assistant calls')
    expect(asked).toBe(false)
  })
})
