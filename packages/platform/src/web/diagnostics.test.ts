import { describe, expect, it } from 'vitest'
import { createWebPlatform } from './index.js'
import { RecordingSocket } from './recording-socket.test-helpers.js'

const turn = () => new Promise((r) => setTimeout(r, 0))

/** The memory probe's report (#2792) between a window and a host of another build */
describe("the window's memory report", () => {
  it('reads a host without the probe as off, and never rejects', async () => {
    const p = createWebPlatform({ token: 't', WebSocketImpl: RecordingSocket as unknown as typeof WebSocket })
    RecordingSocket.last!.ready()
    const answer = p.diagnostics.reportMemory()
    await turn()
    expect(RecordingSocket.last!.sent.at(-1)).toMatchObject({ method: 'ui.reportMemory', params: {} })
    RecordingSocket.last!.unknown()
    await expect(answer).resolves.toEqual({ on: false })
  })

  it("passes the host's answer on, with the counts it was given", async () => {
    const p = createWebPlatform({ token: 't', WebSocketImpl: RecordingSocket as unknown as typeof WebSocket })
    RecordingSocket.last!.ready()
    const answer = p.diagnostics.reportMemory({ domElements: 5 })
    await turn()
    const call = RecordingSocket.last!.sent.at(-1)!
    expect(call).toMatchObject({ method: 'ui.reportMemory', params: { counts: { domElements: 5 } } })
    RecordingSocket.last!.receive({ kind: 'res', id: call.id, ok: true, result: { on: true } })
    await expect(answer).resolves.toEqual({ on: true })
  })

  it('counts the handlers listening on the connection', () => {
    const p = createWebPlatform({ token: 't', WebSocketImpl: RecordingSocket as unknown as typeof WebSocket })
    const before = p.diagnostics.listeners()
    const off = p.agents.subscribe(() => {})
    expect(p.diagnostics.listeners().events).toBe(before.events! + 1)
    off()
    expect(p.diagnostics.listeners()).toEqual(before)
  })
})
