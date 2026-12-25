import { describe, expect, it, vi } from 'vitest'
import { createWebPlatform, RpcClient } from './index.js'

class UnconnectedSocket {
  close() {}
}

const key = 'aabbccdd-1234-4567-8123-aabbccddeeff'

describe('the result of opening a view', () => {
  const opened = { instanceId: 'i1', tool: 'home', resourceUri: 'ui://home', toolInput: {}, runId: 'r1' }

  it('is carried through as the app gave it, and a result that is no MCP result becomes a failed one', async () => {
    const good = { content: [{ type: 'text', text: 'hi' }], structuredContent: { n: 1 } }
    const call = vi.spyOn(RpcClient.prototype, 'call')
    const platform = createWebPlatform({ token: 'test', WebSocketImpl: UnconnectedSocket as unknown as typeof WebSocket })
    try {
      call.mockResolvedValueOnce({ ...opened, toolResult: good })
      expect((await platform.appViews.openView('notes', null)).toolResult).toBe(good)
      call.mockResolvedValueOnce({ ...opened, toolResult: { content: ['not an object'] } })
      const bad = await platform.appViews.openView('notes', null)
      expect(bad.toolResult).toEqual({ content: [{ type: 'text', text: 'The mini app answered with a result this window cannot read' }], isError: true })
      expect(bad.instanceId).toBe('i1')
      call.mockResolvedValueOnce({ ...opened, toolResult: { content: [null] } })
      const recovered = await platform.appViews.openView('notes', null, key, true)
      expect(recovered.toolResult).toEqual({ content: [{ type: 'text', text: 'The mini app answered with a result this window cannot read' }], isError: true })
    } finally {
      await platform.dispose()
      call.mockRestore()
    }
  })
})

describe('the result of a tool a view calls', () => {
  it('is read from the result alone; one that cannot be read says so, and a call without one gives its reason', async () => {
    const good = { content: [{ type: 'text', text: 'hi' }] }
    const failed = (text: string) => ({ content: [{ type: 'text', text }], isError: true })
    const call = vi.spyOn(RpcClient.prototype, 'call')
    const platform = createWebPlatform({ token: 'test', WebSocketImpl: UnconnectedSocket as unknown as typeof WebSocket })
    try {
      call.mockResolvedValueOnce({ text: '', result: good })
      expect(await platform.appViews.callTool('notes', 'read', {})).toBe(good)
      call.mockResolvedValueOnce({ text: '', result: { content: [null] } })
      expect(await platform.appViews.callTool('notes', 'read', {})).toEqual(failed('The mini app answered with a result this window cannot read'))
      call.mockResolvedValueOnce({ text: 'read is not open to views', isError: true })
      expect(await platform.appViews.callTool('notes', 'read', {})).toEqual(failed('read is not open to views'))
    } finally {
      await platform.dispose()
      call.mockRestore()
    }
  })
})
