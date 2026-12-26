import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { OsFiles, OsWatcher, WatchListener } from './port.js'
import { LOOK_AGAIN_MS, watchAgain } from './watch-again.js'

function silentSystem() {
  const modified = new Map<string, bigint>([['a', 1n], ['b', 1n]])
  const system = { looks: 0, modified, change: (folder: string) => modified.set(folder, (modified.get(folder) ?? 0n) + 1n), told: [] as string[], report: {} as Record<string, WatchListener> }
  const deaf: OsFiles['watch'] = (folder, _options, listener) => {
    system.report[folder] = listener
    const watcher: OsWatcher = { close: () => {}, on: () => watcher }
    return watcher
  }
  const watch = watchAgain(deaf, (folder) => {
    system.looks++
    return modified.get(folder) ?? null
  })
  return { ...system, looksSoFar: () => system.looks, watch, hear: (folder: string) => watch(folder, {}, (_event, name) => system.told.push(`${folder} ${name}`)) }
}

describe('watching folders on a system that loses changes while a watch starts or closes (#3292)', () => {
  beforeEach(() => void vi.useFakeTimers())
  afterEach(() => void vi.useRealTimers())

  it('tells a new watch, and one that was there before, of a change the system never reported', () => {
    const s = silentSystem()
    s.hear('a')
    s.change('a')
    vi.advanceTimersByTime(LOOK_AGAIN_MS)
    expect(s.told).toEqual(['a null'])
    s.change('a')
    s.hear('b')
    vi.advanceTimersByTime(LOOK_AGAIN_MS)
    expect(s.told).toEqual(['a null', 'a null'])
  })

  it('looks after a watch closed, and tells the closed one nothing', () => {
    const s = silentSystem()
    s.hear('a')
    const b = s.hear('b')
    vi.advanceTimersByTime(LOOK_AGAIN_MS)
    s.change('a')
    s.change('b')
    b.close()
    vi.advanceTimersByTime(LOOK_AGAIN_MS)
    expect(s.told).toEqual(['a null'])
  })

  it('tells nothing to a watch that another one closes during the look', () => {
    const s = silentSystem()
    s.watch('a', {}, () => b.close())
    const b = s.hear('b')
    s.change('a')
    s.change('b')
    vi.advanceTimersByTime(LOOK_AGAIN_MS)
    expect(s.told).toEqual([])
  })

  it('says once that a folder is gone, and once that it is back', () => {
    const s = silentSystem()
    s.hear('a')
    s.modified.delete('a')
    vi.advanceTimersByTime(LOOK_AGAIN_MS)
    const b = s.hear('b')
    vi.advanceTimersByTime(LOOK_AGAIN_MS)
    expect(s.told).toEqual(['a null'])
    s.modified.set('a', 9n)
    b.close()
    vi.advanceTimersByTime(LOOK_AGAIN_MS)
    expect(s.told).toEqual(['a null', 'a null'])
  })

  it('looks once for many watches, and not again when no watch starts or closes', () => {
    const s = silentSystem()
    for (let i = 0; i < 256; i++) s.hear(`folder ${i}`)
    const beforeLook = s.looksSoFar()
    for (let i = 0; i < 256; i++) s.change(`folder ${i}`)
    vi.advanceTimersByTime(60_000)
    expect(s.looksSoFar() - beforeLook).toBe(256)
    expect(s.told).toHaveLength(256)
  })

  it('comes to rest when a listener closes its watch and starts one in answer', () => {
    const s = silentSystem()
    let started = 0
    const start = (): void => {
      started++
      const w = s.watch('a', {}, () => {
        w.close()
        start()
      })
    }
    start()
    s.change('a')
    vi.advanceTimersByTime(60_000)
    expect(started).toBe(2)
    expect(vi.getTimerCount()).toBe(0)
  })

  it('leaves no look due once every watch is closed', () => {
    const s = silentSystem()
    const [a, b] = [s.hear('a'), s.hear('b')]
    a.close()
    b.close()
    b.close()
    expect(vi.getTimerCount()).toBe(0)
  })

  it('repeats a change the system did report at most once', () => {
    const s = silentSystem()
    s.hear('a')
    vi.advanceTimersByTime(LOOK_AGAIN_MS)
    s.change('a')
    s.report.a!('rename', 'new.txt')
    for (let i = 0; i < 3; i++) {
      s.hear('b').close()
      vi.advanceTimersByTime(LOOK_AGAIN_MS)
    }
    expect(s.told).toEqual(['a new.txt', 'a null'])
  })
})
