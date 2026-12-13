import { describe, expect, it, vi } from 'vitest'
import { createWebPlatform, RpcClient } from './index.js'

class UnconnectedSocket {
  close() {}
}

describe('moving a project file to the OS trash from the desktop shell', () => {
  it('asks the host for the entry itself under the trash purpose, so a link is trashed and not what it points at (#838)', async () => {
    const call = vi.spyOn(RpcClient.prototype, 'call').mockResolvedValue({ path: '/proj/link' })
    const trash = vi.fn(() => Promise.resolve())
    const platform = createWebPlatform({ token: 'test', WebSocketImpl: UnconnectedSocket as unknown as typeof WebSocket, nativeFiles: { trash, reveal: vi.fn() } })
    try {
      await expect(platform.fs.trash('p1', 'link')).resolves.toEqual({ supported: true })
      expect(call).toHaveBeenCalledWith('fs.resolve', { projectId: 'p1', path: 'link', purpose: 'trash' })
      expect(trash).toHaveBeenCalledWith('/proj/link')
    } finally {
      await platform.dispose()
      call.mockRestore()
    }
  })
})
