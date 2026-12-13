import { describe, expect, it } from 'vitest'
import { createWebPlatform } from './index.js'
import { RecordingSocket } from './recording-socket.test-helpers.js'

const methods = () => RecordingSocket.last!.sent.map((f) => f.method).filter((m) => m !== undefined)
const turn = () => new Promise((r) => setTimeout(r, 0))

/**
 * The window calls the Assistant's methods by their new names only (docs/plans/assistant-rename.md §3.4): every host it
 * can meet from #2532 on knows them, so a host that does not is not asked again under the old name.
 */
describe("the window's calls to the Assistant", () => {
  it('use the new names', async () => {
    const p = createWebPlatform({ token: 't', WebSocketImpl: RecordingSocket as unknown as typeof WebSocket })
    RecordingSocket.last!.ready()
    void p.agents.assistant().catch(() => {})
    void p.agents.assistantPeek().catch(() => {})
    void p.agents.configureAssistant('claude').catch(() => {})
    void p.agents.assistantSkills().catch(() => {})
    void p.agents.deleteAssistantSkill('x').catch(() => {})
    await Promise.resolve()
    expect(methods()).toEqual(['assistant.get', 'assistant.peek', 'assistant.configure', 'agents.assistantSkills', 'agents.deleteAssistantSkill'])
    await p.dispose()
  })

  it('pass on a host that does not know a new name, without asking under the old one', async () => {
    const p = createWebPlatform({ token: 't', WebSocketImpl: RecordingSocket as unknown as typeof WebSocket })
    const socket = RecordingSocket.last!
    socket.ready()
    const asked = p.agents.assistant()
    await turn()
    socket.unknown()
    await expect(asked).rejects.toThrow('Unknown method: assistant.get')
    await turn()
    expect(methods()).toEqual(['assistant.get'])
    await p.dispose()
  })
})
