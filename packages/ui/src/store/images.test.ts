import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { MockPlatform } from '@cc/platform/mock'
import { attachmentKey, ImageCache, images, rowsToChat, readRowImage, storedImageKey, type ImageAnswer } from './images.js'
import { useStore } from './store.js'
import { resetStore, sessionInfo } from './store.test-helpers.js'

const png = (bytes: number): ImageAnswer => ({ ok: true, mime: 'image/png', data: Buffer.alloc(bytes, 1).toString('base64') })
const refused = (reason: 'not_found' | 'too_large'): ImageAnswer => ({ ok: false, reason, message: reason })
const settled = () => new Promise<void>((r) => queueMicrotask(r))
const nothing = () => {}

const live = new Set<string>()
beforeEach(() => {
  live.clear()
  let n = 0
  vi.spyOn(URL, 'createObjectURL').mockImplementation(() => {
    const url = `blob:${++n}`
    live.add(url)
    return url
  })
  vi.spyOn(URL, 'revokeObjectURL').mockImplementation((url) => void live.delete(url))
})
afterEach(() => void vi.restoreAllMocks())

describe('the image cache', () => {
  it('keeps the newest images up to its limit, and lets the one unseen longest go first', async () => {
    const cache = new ImageCache(30)
    for (const key of ['a', 'b', 'c']) cache.put(key, png(10))
    cache.hold('a', nothing)()
    await settled()
    cache.put('d', png(10))
    expect([...live]).toEqual(['blob:1', 'blob:3', 'blob:4'])
    expect(['a', 'b', 'c', 'd'].map((k) => cache.shown(k)?.ok)).toEqual([true, undefined, true, true])
  })

  it('never lets go of an image on screen, even when those alone pass the limit, and does once it leaves', async () => {
    const cache = new ImageCache(30)
    const leave = ['a', 'b', 'c', 'd'].map((key) => {
      const leaves = cache.hold(key, nothing)
      cache.put(key, png(20))
      return leaves
    })
    const urls = ['b', 'c', 'd'].map((k) => cache.shown(k))
    expect(urls.map((u) => u?.ok)).toEqual([true, true, true])
    leave[0]!()
    await settled()
    expect(cache.shown('a')).toBeNull()
    expect(['b', 'c', 'd'].map((k) => cache.shown(k))).toEqual(urls)
  })

  it('has one URL for all who show an image, the same when it comes back, and gone once it is let go', async () => {
    const cache = new ImageCache(15)
    cache.put('a', png(10))
    const row = cache.hold('a', () => {})
    const lightbox = cache.hold('a', () => {})
    const first = cache.shown('a')
    row()
    lightbox()
    await settled()
    cache.hold('a', nothing)()
    await settled()
    expect(cache.shown('a')).toBe(first)
    expect(live.size).toBe(1)
    cache.put('b', png(10))
    expect(live).not.toContain((first as { url: string }).url)
    expect(cache.shown('a')).toBeNull()
  })

  it('keeps an image that one place hands to another in the same step, though past the limit', async () => {
    const cache = new ImageCache(5)
    const leave = cache.hold('a', nothing)
    cache.put('a', png(10))
    const shown = cache.shown('a')
    leave()
    cache.hold('a', nothing)
    await settled()
    expect(cache.shown('a')).toBe(shown)
    expect(live.size).toBe(1)
  })

  it('keeps an image that just arrived for the one who asked, though those on screen alone pass the limit', async () => {
    const cache = new ImageCache(15)
    cache.hold('a', nothing)
    cache.put('a', png(20))
    await cache.want('opened', async () => png(10))
    expect(cache.shown('opened')).toMatchObject({ ok: true })
  })

  it('remembers the size of an image it let go', () => {
    const cache = new ImageCache(5)
    cache.put('a', png(10))
    cache.measured('a', { width: 4, height: 3 })
    cache.put('b', png(10))
    expect(cache.shown('a')).toBeNull()
    expect(cache.sizeOf('a')).toEqual({ width: 4, height: 3 })
  })

  it('reads once for all who want an image, tells those who show it, and reads again once it was let go', async () => {
    const cache = new ImageCache(15)
    const read = vi.fn(async () => png(10))
    const told = vi.fn()
    cache.hold('a', told)()
    await settled()
    const leave = cache.hold('a', told)
    await Promise.all([cache.want('a', read), cache.want('a', read)])
    await cache.want('a', read)
    expect(read).toHaveBeenCalledTimes(1)
    expect(told).toHaveBeenCalledTimes(1)
    leave()
    await settled()
    cache.put('b', png(10))
    await cache.want('a', read)
    expect(read).toHaveBeenCalledTimes(2)
  })

  it('asks again after "not found" and after a failed read, but keeps any other refusal', async () => {
    const cache = new ImageCache()
    const answers = [refused('not_found'), new Error('host away'), refused('too_large')]
    const read = vi.fn(async () => {
      const a = answers.shift()!
      if (a instanceof Error) throw a
      return a
    })
    cache.hold('a', nothing)
    expect(await cache.want('a', read)).toMatchObject({ reason: 'not_found' })
    expect(await cache.want('a', read)).toMatchObject({ reason: 'failed', message: 'host away' })
    expect(cache.shown('a')).toMatchObject({ reason: 'failed', message: 'host away' })
    expect(await cache.want('a', read)).toMatchObject({ reason: 'too_large' })
    expect(await cache.want('a', read)).toMatchObject({ reason: 'too_large' })
    expect(read).toHaveBeenCalledTimes(3)
  })

  it('makes no link of bytes that claim to be anything but an image', () => {
    const cache = new ImageCache()
    cache.put('a', { ok: true, mime: 'text/html', data: 'aWJs' })
    expect(cache.shown('a')).toMatchObject({ ok: false, reason: 'undrawable' })
    expect(live.size).toBe(0)
  })

  it('says so of bytes that are not base64, rather than fail the page they came with', () => {
    const cache = new ImageCache()
    cache.put('a', { ok: true, mime: 'image/png', data: 'not base64!' })
    expect(cache.shown('a')).toMatchObject({ ok: false, reason: 'undrawable' })
  })
})

describe('the images of a conversation', () => {
  beforeEach(resetStore)
  const bytes = 'aWJs'
  const shot = { kind: 'image' as const, path: '/data/attachments/s/1-shot.png', name: 'shot.png', mime: 'image/png' }
  const image = { sessionId: 's', seq: 1, role: 'system' as const, kind: 'image' as const, ts: 1, payload: { mime: 'image/png', data: bytes } }
  const said = { sessionId: 's', seq: 2, role: 'user' as const, kind: 'text' as const, ts: 2, payload: { text: 'look', attachments: [{ ...shot, data: bytes }] } }

  it('are in the cache and not in the rows, from a page and from an event', async () => {
    const chat = rowsToChat('page', [image, said])
    const mock = new MockPlatform()
    mock.heldSessions.set('event', sessionInfo('event'))
    await useStore.getState().attach(mock)
    mock.emit({ type: 'message_image', sessionId: 'event', mime: 'image/png', data: bytes })
    const row = useStore.getState().chat['event']!.at(-1)!
    expect(JSON.stringify([chat, row])).not.toContain(bytes)
    expect(row).toMatchObject({ kind: 'image', readable: true })
    for (const key of [storedImageKey('page', 1), attachmentKey(shot.path), storedImageKey('event', row.storedSeq!)]) {
      expect(images.shown(key)).toMatchObject({ ok: true })
    }
  })

  it('of a page larger than the cache are decoded from the newest back, only as far as they fit', () => {
    const decoded = vi.spyOn(globalThis, 'atob')
    const large = 'A'.repeat(16 * 1024 * 1024)
    const page = [1, 2, 3, 4].map((seq) => ({ ...image, sessionId: 'large', seq, payload: { mime: 'image/png', data: large } }))
    rowsToChat('large', page)
    expect(decoded).toHaveBeenCalledTimes(2)
    expect(page.map(({ seq }) => images.shown(storedImageKey('large', seq))?.ok)).toEqual([undefined, undefined, true, true])
    images.put('next', { ok: true, mime: 'image/png', data: large })
    expect([3, 4].map((seq) => images.shown(storedImageKey('large', seq))?.ok)).toEqual([undefined, true])
  })

  it('of the question pinned above the held rows stay out of the cache: it shows their names', async () => {
    const mock = new MockPlatform()
    const path = '/data/attachments/pinned.png'
    vi.spyOn(mock.messages, 'load').mockResolvedValue([{ ...said, payload: { text: '', attachments: [{ ...shot, path, data: bytes }] } }])
    await useStore.getState().attach(mock)
    await useStore.getState().loadAskBefore('pinned', 9)
    expect(useStore.getState().askBefore['pinned']!.row).toMatchObject({ attachments: [{ name: 'shot.png' }] })
    expect(images.shown(attachmentKey(path))).toBeNull()
  })

  it('of a message being sent stay with its row until the host has it', async () => {
    const mock = new MockPlatform()
    mock.heldSessions.set('send', sessionInfo('send'))
    await useStore.getState().attach(mock)
    let arrive!: () => void
    const send = vi.spyOn(mock.agents, 'send').mockImplementation(() => new Promise((r) => (arrive = () => r(undefined))))
    const sending = useStore.getState().send('send', 'look', [{ ...shot, data: bytes }])
    await vi.waitFor(() => expect(send).toHaveBeenCalled())
    expect(JSON.stringify(useStore.getState().chat['send'])).toContain(bytes)
    mock.emit({ type: 'user_message', sessionId: 'send', seq: 1, text: 'look', inputId: send.mock.calls[0]![0].id!, attachments: [shot] })
    arrive()
    await sending
    const row = useStore.getState().chat['send']!.at(-1)!
    expect(row).toMatchObject({ kind: 'user', storedSeq: 1, attachments: [{ ...shot, readable: true }] })
    expect(JSON.stringify(row)).not.toContain(bytes)
  })

  it('are read again by the number of their row, and a row whose file is gone says why', async () => {
    const mock = new MockPlatform()
    const cleared = { ...image, seq: 3, payload: { mime: 'image/png', data: '', note: 'the saved copy was cleared' } }
    mock.heldMessages.set('s', [image, said, cleared])
    const read = (seq: number, key: string) => readRowImage(mock, 's', seq, key)
    expect(await read(1, storedImageKey('s', 1))).toMatchObject({ ok: true, data: bytes })
    expect(await read(2, attachmentKey(shot.path))).toMatchObject({ ok: true, data: bytes })
    expect(await read(2, attachmentKey('/other.png'))).toMatchObject({ ok: false, reason: 'gone' })
    expect(await read(3, storedImageKey('s', 3))).toEqual({ ok: false, reason: 'gone', message: 'the saved copy was cleared' })
  })
})
