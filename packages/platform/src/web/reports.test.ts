import { describe, expect, it, vi } from 'vitest'
import { createWebPlatform, RpcClient } from './index.js'

class UnconnectedSocket {
  close() {}
}

describe("a linked machine's report", () => {
  it('is asked for with its machine, and one of this computer without one (#2919)', async () => {
    const call = vi.spyOn(RpcClient.prototype, 'call').mockResolvedValue({ url: null, refused: 'gone', png: null, saved: true })
    const platform = createWebPlatform({ token: 'test', WebSocketImpl: UnconnectedSocket as unknown as typeof WebSocket })
    try {
      await platform.reports.frame({ id: '2026-12-15-gpu', hostOrigin: 'tauri://localhost', capture: true, machine: 'box', modifiedAt: 1 })
      await platform.reports.preview({ id: '2026-12-15-gpu', machine: 'box' })
      await platform.reports.savePreview({ id: '2026-12-15-gpu', modifiedAt: 1, png: 'AAAA', machine: 'box' })
      await platform.reports.frame({ id: '2026-12-15-gpu', hostOrigin: 'tauri://localhost', machine: null })
      await platform.reports.preview({ id: '2026-12-15-gpu', machine: null })
      expect(call.mock.calls).toEqual([
        ['reports.frame', { id: '2026-12-15-gpu', hostOrigin: 'tauri://localhost', capture: true, machine: 'box', modifiedAt: 1 }],
        ['reports.preview', { id: '2026-12-15-gpu', machine: 'box' }],
        ['reports.savePreview', { id: '2026-12-15-gpu', modifiedAt: 1, png: 'AAAA', machine: 'box' }],
        ['reports.frame', { id: '2026-12-15-gpu', hostOrigin: 'tauri://localhost' }],
        ['reports.preview', { id: '2026-12-15-gpu' }],
      ])
    } finally {
      await platform.dispose()
      call.mockRestore()
    }
  })
})
