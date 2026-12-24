import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { RpcMethods } from '@cc/protocol'
import type { Platform } from '@cc/platform/ports'
import { MEMORY_ASK_EVERY, MEMORY_REPORT_MS, memoryCounts, startMemoryProbe } from './memoryProbe.js'
import { messagesToChat, useStore } from '../store/store.js'
import { attachmentKey, images } from '../store/images.js'
import { resetStore } from '../store/store.test-helpers.js'

function stubPage(active: string | null = null, focused = true) {
  vi.stubGlobal('document', {
    activeElement: active === null ? null : { hasAttribute: (name: string) => name === 'data-composer-session' && active === 'prompt-input' },
    getElementsByTagName: () => ({ length: 900 }),
    querySelectorAll: (q: string) => ({ length: q.includes('[data-index]') ? 30 : 2 }),
    images: { length: 4 },
    getAnimations: () => [1, 2],
    visibilityState: 'visible',
    hasFocus: () => focused,
  })
  vi.stubGlobal('window', { innerWidth: 1280, innerHeight: 840, devicePixelRatio: 2 })
}

function fakePlatform(answers: () => boolean) {
  const calls: (Record<string, number> | undefined)[] = []
  const platform = {
    ui: { reportMemory: async ({ counts }: { counts?: Record<string, number> }) => (calls.push(counts), { on: answers() }) },
    events: { listeners: () => ({ events: 3, terminal: 0 }) },
  } as unknown as Platform
  return { platform, calls }
}

beforeEach(() => {
  vi.useFakeTimers()
  stubPage()
})
afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllGlobals()
})

describe("the window's memory counts", () => {
  it('are named whole numbers the protocol takes, and count the page', () => {
    const counts = memoryCounts(() => ({ events: 3 }))
    expect(RpcMethods['ui.reportMemory'].params.safeParse({ counts }).success).toBe(true)
    expect(counts).toMatchObject({ domElements: 900, rowsMounted: 30, chatStreams: 2, images: 4, animations: 2, 'window.scale100': 200, 'window.visible': 1, 'listeners.events': 3 })
  })
})

describe("the probe's split of what the window holds (#2792)", () => {
  const rows = (id: string, n: number) =>
    messagesToChat(Array.from({ length: n }, (_, i) => ({ sessionId: id, seq: i + 1, role: 'user' as const, kind: 'text' as const, payload: { text: 'x' }, ts: i })))

  it('counts conversation rows by whether their session is focused, on screen or off it', () => {
    resetStore()
    useStore.setState({
      view: 'grid',
      focusedSessionId: 'a',
      gridPanels: [
        { kind: 'session', sessionId: 'a' },
        { kind: 'session', sessionId: 'b' },
      ],
      chat: { a: rows('a', 3), b: rows('b', 5), c: rows('c', 7) },
    })
    expect(memoryCounts(() => ({}))).toMatchObject({ 'store.chatItems': 15, 'store.chatItems.focused': 3, 'store.chatItems.onScreen': 5, 'store.chatItems.offScreen': 7 })
  })

  it('counts the bytes of the images it keeps, those on screen, and those a row still holds because it is being sent', () => {
    resetStore()
    const shot = { kind: 'image' as const, path: '/a.png', name: 'a.png', mime: 'image/png' }
    const data = 'A'.repeat(4096)
    for (const path of [shot.path, '/b.png']) images.put(attachmentKey(path), { ok: true, mime: 'image/png', data })
    const leave = images.hold(attachmentKey(shot.path), () => {})
    useStore.setState({ chat: { a: [{ kind: 'user', seq: 1, text: '', pending: true, attachments: [{ ...shot, data }] }] } })
    expect(memoryCounts(() => ({}))).toMatchObject({ 'images.kb': 6, 'images.shownKb': 3, 'images.rowKb': 4 })
    leave()
  })

  it('says whether a composer holds the keyboard, whose caret keeps the page repainting', () => {
    expect(memoryCounts(() => ({})).composerFocused).toBe(0)
    stubPage('prompt-input')
    expect(memoryCounts(() => ({})).composerFocused).toBe(1)
    stubPage('chat-stream')
    expect(memoryCounts(() => ({})).composerFocused).toBe(0)
  })

  it('says whether the window has focus, apart from whether it is visible, so a caret on screen in a window behind another app can be told apart (#2894)', () => {
    expect(memoryCounts(() => ({}))).toMatchObject({ 'window.visible': 1, 'window.focused': 1 })
    stubPage('prompt-input', false)
    expect(memoryCounts(() => ({}))).toMatchObject({ 'window.visible': 1, 'window.focused': 0, composerFocused: 1 })
  })
})

describe("the window's side of the probe", () => {
  it('while off only asks, on the first beat and every fifth after, and counts nothing', async () => {
    const { platform, calls } = fakePlatform(() => false)
    const stop = startMemoryProbe(platform)
    await vi.advanceTimersByTimeAsync(MEMORY_REPORT_MS * (MEMORY_ASK_EVERY + 1))
    expect(calls).toEqual([undefined, undefined])
    stop()
  })

  it('once switched on sends its counts at once and then every beat, and goes back to asking when switched off', async () => {
    let on = false
    const { platform, calls } = fakePlatform(() => on)
    const stop = startMemoryProbe(platform)
    await vi.advanceTimersByTimeAsync(MEMORY_REPORT_MS)
    expect(calls).toEqual([undefined])
    on = true
    await vi.advanceTimersByTimeAsync(MEMORY_REPORT_MS * MEMORY_ASK_EVERY)
    expect(calls.slice(1)).toEqual([undefined, expect.objectContaining({ domElements: 900 })])
    await vi.advanceTimersByTimeAsync(MEMORY_REPORT_MS * 2)
    expect(calls.slice(3)).toEqual([expect.objectContaining({ domElements: 900 }), expect.objectContaining({ domElements: 900 })])
    on = false
    await vi.advanceTimersByTimeAsync(MEMORY_REPORT_MS * 3)
    expect(calls.slice(5)).toEqual([expect.objectContaining({ domElements: 900 }), undefined])
    stop()
  })

  it('reads a host that refuses the report as off, and goes on asking', async () => {
    const { platform, calls } = fakePlatform(() => {
      throw new Error('Unknown method: ui.reportMemory')
    })
    const stop = startMemoryProbe(platform)
    await vi.advanceTimersByTimeAsync(MEMORY_REPORT_MS * (MEMORY_ASK_EVERY + 1))
    expect(calls).toEqual([undefined, undefined])
    stop()
  })

  it('stops with the window', async () => {
    const { platform, calls } = fakePlatform(() => true)
    const stop = startMemoryProbe(platform)
    stop()
    await vi.advanceTimersByTimeAsync(MEMORY_REPORT_MS * 10)
    expect(calls).toEqual([])
  })
})
