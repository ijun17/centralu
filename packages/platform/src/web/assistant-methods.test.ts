import { describe, expect, it } from 'vitest'
import { createWebPlatform } from './index.js'
import { RecordingSocket } from './recording-socket.test-helpers.js'

const methods = () => RecordingSocket.last!.sent.map((f) => f.method).filter((m) => m !== undefined)
const turn = () => new Promise((r) => setTimeout(r, 0))

describe("the window's calls to the Assistant", () => {
  it('use the new names', async () => {
    const p = createWebPlatform({ token: 't', WebSocketImpl: RecordingSocket as unknown as typeof WebSocket })
    RecordingSocket.last!.ready()
    void p.assistant.get().catch(() => {})
    void p.assistant.peek().catch(() => {})
    void p.assistant.configure({ tool: 'claude' }).catch(() => {})
    void p.agents.assistantSkills().catch(() => {})
    void p.agents.deleteAssistantSkill({ name: 'x' }).catch(() => {})
    await Promise.resolve()
    expect(methods()).toEqual(['assistant.get', 'assistant.peek', 'assistant.configure', 'agents.assistantSkills', 'agents.deleteAssistantSkill'])
    await p.dispose()
  })

  it('pass on a host that does not know a new name, without asking under the old one', async () => {
    const p = createWebPlatform({ token: 't', WebSocketImpl: RecordingSocket as unknown as typeof WebSocket })
    const socket = RecordingSocket.last!
    socket.ready()
    const asked = p.assistant.get()
    await turn()
    socket.unknown()
    await expect(asked).rejects.toThrow('Unknown method: assistant.get')
    await turn()
    expect(methods()).toEqual(['assistant.get'])
    await p.dispose()
  })
})
