import { describe, expect, it } from 'vitest'
import { createWebPlatform } from './index.js'
import { RecordingSocket } from './recording-socket.test-helpers.js'

describe("the window's events", () => {
  it('counts the handlers listening on the connection', () => {
    const p = createWebPlatform({ token: 't', WebSocketImpl: RecordingSocket as unknown as typeof WebSocket })
    const before = p.events.listeners()
    const off = p.events.subscribe(() => {})
    expect(p.events.listeners().events).toBe(before.events! + 1)
    off()
    expect(p.events.listeners()).toEqual(before)
  })
})
