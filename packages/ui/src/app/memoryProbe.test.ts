import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { RpcMethods } from '@cc/protocol'
import type { Platform } from '@cc/platform/ports'
import { MEMORY_ASK_EVERY, MEMORY_REPORT_MS, memoryCounts, startMemoryProbe } from './memoryProbe.js'

/** The little of a page the counts read: a DOM of 900 elements with two conversations of 30 mounted rows */
function stubPage() {
  vi.stubGlobal('document', {
    getElementsByTagName: () => ({ length: 900 }),
    querySelectorAll: (q: string) => ({ length: q.includes('[data-index]') ? 30 : 2 }),
    images: { length: 4 },
    getAnimations: () => [1, 2],
    visibilityState: 'visible',
  })
  vi.stubGlobal('window', { innerWidth: 1280, innerHeight: 840, devicePixelRatio: 2 })
}

/** The diagnostics port, answering with the host's switch; `null`: a host without the probe */
function fakeDiagnostics(answers: () => boolean) {
  const calls: (Record<string, number> | undefined)[] = []
  const diagnostics = {
    reportMemory: async (counts?: Record<string, number>) => (calls.push(counts), { on: answers() }),
    listeners: () => ({ events: 3, terminal: 0 }),
  } as unknown as Platform['diagnostics']
  return { diagnostics, calls }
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

describe("the window's side of the probe", () => {
  it('while off only asks, on the first beat and every fifth after, and counts nothing', async () => {
    const { diagnostics, calls } = fakeDiagnostics(() => false)
    const stop = startMemoryProbe(diagnostics)
    await vi.advanceTimersByTimeAsync(MEMORY_REPORT_MS * (MEMORY_ASK_EVERY + 1))
    expect(calls).toEqual([undefined, undefined])
    stop()
  })

  it('once switched on sends its counts at once and then every beat, and goes back to asking when switched off', async () => {
    let on = false
    const { diagnostics, calls } = fakeDiagnostics(() => on)
    const stop = startMemoryProbe(diagnostics)
    await vi.advanceTimersByTimeAsync(MEMORY_REPORT_MS)
    expect(calls).toEqual([undefined])
    on = true
    await vi.advanceTimersByTimeAsync(MEMORY_REPORT_MS * MEMORY_ASK_EVERY)
    // The ask on the sixth beat finds it on, and the first counts go with it
    expect(calls.slice(1)).toEqual([undefined, expect.objectContaining({ domElements: 900 })])
    await vi.advanceTimersByTimeAsync(MEMORY_REPORT_MS * 2)
    expect(calls.slice(3)).toEqual([expect.objectContaining({ domElements: 900 }), expect.objectContaining({ domElements: 900 })])
    on = false
    await vi.advanceTimersByTimeAsync(MEMORY_REPORT_MS * 3)
    // The beat that heard off counted; the next counts nothing, and the one after is an ask again
    expect(calls.slice(5)).toEqual([expect.objectContaining({ domElements: 900 }), undefined])
    stop()
  })

  it('stops with the window', async () => {
    const { diagnostics, calls } = fakeDiagnostics(() => true)
    const stop = startMemoryProbe(diagnostics)
    stop()
    await vi.advanceTimersByTimeAsync(MEMORY_REPORT_MS * 10)
    expect(calls).toEqual([])
  })
})
