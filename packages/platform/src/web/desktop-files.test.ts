import { describe, expect, it, vi } from 'vitest'
import type { Platform } from '../ports/index.js'
import { createWebPlatform, RpcClient, type WebPlatformOptions } from './index.js'

class UnconnectedSocket {
  close() {}
}

type Action = {
  name: string
  run: (p: Platform) => Promise<{ supported: boolean; reason?: string }>
  asks: [method: string, params: object] | null
  answer?: object
  does: 'trash' | 'reveal' | 'openReport'
  path: string
  refusal: string
}

const NO_TRASH = 'A browser has no trash — use the desktop app to delete files'
const NO_REVEAL = 'A browser cannot open a file manager — use the desktop app'
const NO_OPEN = 'A browser cannot open a file from this computer — use the desktop app'

const ACTIONS: Action[] = [
  { name: 'trashing a project file, asked for as the entry itself so a link is trashed and not what it points at (#838)', run: (p) => p.desktopFiles.trash('p1', 'link'), asks: ['fs.resolve', { projectId: 'p1', path: 'link', purpose: 'trash' }], does: 'trash', path: '/abs/it', refusal: NO_TRASH },
  { name: "trashing a project's folder", run: (p) => p.desktopFiles.trashProjectFolder('p1'), asks: ['fs.resolve', { projectId: 'p1', path: '.', purpose: 'project' }], does: 'trash', path: '/abs/it', refusal: NO_TRASH },
  { name: 'revealing a project file', run: (p) => p.desktopFiles.reveal('p1', 'a.txt'), asks: ['fs.resolve', { projectId: 'p1', path: 'a.txt', purpose: 'reveal' }], does: 'reveal', path: '/abs/it', refusal: NO_REVEAL },
  { name: "revealing a file of a session's worktree", run: (p) => p.desktopFiles.reveal('p1', 'a.txt', 's1'), asks: ['fs.resolve', { projectId: 'p1', path: 'a.txt', purpose: 'reveal', sessionId: 's1' }], does: 'reveal', path: '/abs/it', refusal: NO_REVEAL },
  { name: 'revealing an image of a message, whose path is known already', run: (p) => p.desktopFiles.revealMessageImage('/img/a.png'), asks: null, does: 'reveal', path: '/img/a.png', refusal: NO_REVEAL },
  { name: 'revealing a file a message names', run: (p) => p.desktopFiles.revealMessageFile('s1', 'out/a.txt'), asks: ['messages.resolveFile', { sessionId: 's1', path: 'out/a.txt' }], answer: { ok: true, file: '/abs/out/a.txt' }, does: 'reveal', path: '/abs/out/a.txt', refusal: NO_REVEAL },
  { name: 'trashing a report', run: (p) => p.desktopFiles.removeReport('r1'), asks: ['reports.folder', { id: 'r1' }], does: 'trash', path: '/abs/it', refusal: NO_TRASH },
  { name: 'opening a report in the browser', run: (p) => p.desktopFiles.openReport('r1'), asks: ['reports.folder', { id: 'r1' }], does: 'openReport', path: '/abs/it', refusal: NO_OPEN },
  { name: 'trashing a theme', run: (p) => p.desktopFiles.removeTheme('t1'), asks: ['themes.resolve', { id: 't1' }], does: 'trash', path: '/abs/it', refusal: NO_TRASH },
  { name: 'revealing a theme', run: (p) => p.desktopFiles.revealTheme('t1'), asks: ['themes.resolve', { id: 't1' }], does: 'reveal', path: '/abs/it', refusal: NO_REVEAL },
]

async function withPlatform(answer: object, nativeFiles: WebPlatformOptions['nativeFiles'], body: (p: Platform, call: ReturnType<typeof vi.fn>) => Promise<void>) {
  const call = vi.fn().mockResolvedValue(answer)
  const spy = vi.spyOn(RpcClient.prototype, 'call').mockImplementation(call)
  const platform = createWebPlatform({ token: 'test', WebSocketImpl: UnconnectedSocket as unknown as typeof WebSocket, ...(nativeFiles ? { nativeFiles } : {}) })
  try {
    await body(platform, call)
  } finally {
    await platform.dispose()
    spy.mockRestore()
  }
}

describe.each(ACTIONS)('$name', ({ run, asks, answer, does, path, refusal }) => {
  it('asks the host where it is, then has the desktop do it there', async () => {
    const native = { trash: vi.fn(async () => {}), reveal: vi.fn(async () => {}), openReport: vi.fn(async () => {}) }
    await withPlatform(answer ?? { path: '/abs/it' }, native, async (p, call) => {
      await expect(run(p)).resolves.toEqual({ supported: true })
      expect(call.mock.calls).toEqual(asks ? [asks] : [])
      expect(native[does].mock.calls).toEqual([[path]])
      expect(Object.values(native).flatMap((f) => f.mock.calls)).toHaveLength(1)
    })
  })

  it('says why a browser cannot, and asks the host nothing', async () => {
    await withPlatform({}, undefined, async (p, call) => {
      await expect(run(p)).resolves.toEqual({ supported: false, reason: refusal })
      expect(call).not.toHaveBeenCalled()
    })
  })
})

it('a file a message names that the host cannot give is refused in its words, and nothing is revealed', async () => {
  const native = { trash: vi.fn(async () => {}), reveal: vi.fn(async () => {}) }
  await withPlatform({ ok: false, message: 'There is no file at out/a.txt' }, native, async (p) => {
    await expect(p.desktopFiles.revealMessageFile('s1', 'out/a.txt')).rejects.toThrow('There is no file at out/a.txt')
    expect(native.reveal).not.toHaveBeenCalled()
  })
})
