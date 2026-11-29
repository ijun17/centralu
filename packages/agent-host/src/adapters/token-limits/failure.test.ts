import { describe, expect, it } from 'vitest'
import { LimitsFailure, readWithReasons, type LimitsReasons } from './failure.js'

const REASONS: LimitsReasons = {
  'no-token': 'no token',
  expired: 'expired',
  'signed-out': 'signed out',
  refused: 'refused',
  unreachable: 'unreachable',
  unreadable: 'unreadable',
}

const NOW = Date.UTC(2026, 10, 22)

function clock() {
  const c = { now: NOW, lines: [] as string[] }
  return { c, deps: { now: () => c.now, log: (l: string) => c.lines.push(l) } }
}

describe('a limits read whose failures carry the reader’s reasons (#2459, #2462)', () => {
  it("answers what the read answers, and throws each failure as its kind with the reader's reason", async () => {
    const { c, deps } = clock()
    await expect(readWithReasons('tool', REASONS, deps, async () => 7)()).resolves.toBe(7)
    const failing = readWithReasons('tool', REASONS, deps, async () => Promise.reject(new LimitsFailure('refused', 'usage: HTTP 403')))
    await expect(failing()).rejects.toMatchObject({ kind: 'refused', detail: 'usage: HTTP 403', message: 'refused' })
    // Anything else is an answer that could not be read, by the error's name only
    const odd = readWithReasons('tool', REASONS, deps, async () => Promise.reject(new TypeError('secret text')))
    await expect(odd()).rejects.toMatchObject({ kind: 'unreadable', detail: 'TypeError', message: 'unreadable' })
    expect(c.lines.join('\n')).not.toContain('secret')
  })

  it('hands the read the time it is asked and what it is asked with', async () => {
    const { deps } = clock()
    await expect(readWithReasons('tool', REASONS, deps, async (now) => now)()).resolves.toBe(NOW)
    await expect(readWithReasons('tool', REASONS, deps, async (now, token: string) => `${now} ${token}`)('tok')).resolves.toBe(`${NOW} tok`)
  })

  it('writes one host.log line per kind', async () => {
    const { c, deps } = clock()
    let fail = new LimitsFailure('refused', 'usage: HTTP 403')
    const read = readWithReasons('tool', REASONS, deps, async () => Promise.reject(fail))
    await expect(read()).rejects.toThrow()
    c.now += 60_000
    await expect(read()).rejects.toThrow()
    expect(c.lines).toEqual(['[usage] tool: limits not read (refused: usage: HTTP 403)'])
    fail = new LimitsFailure('unreachable', 'usage: HTTP 503')
    c.now += 60_000
    await expect(read()).rejects.toThrow()
    expect(c.lines).toHaveLength(2)
  })

  it('lets a failure stand for a minute without reading again; after it, or with the clock set back, it reads again', async () => {
    const { c, deps } = clock()
    let reads = 0
    let fail: LimitsFailure | null = new LimitsFailure('unreachable', 'usage: TypeError')
    const read = readWithReasons('tool', REASONS, deps, async () => {
      reads++
      if (fail) throw fail
      return 'read'
    })
    await expect(read()).rejects.toMatchObject({ kind: 'unreachable' })
    fail = new LimitsFailure('refused', 'usage: HTTP 403')
    c.now += 59_999
    await expect(read()).rejects.toMatchObject({ kind: 'unreachable' })
    expect(reads).toBe(1)
    c.now += 1
    await expect(read()).rejects.toMatchObject({ kind: 'refused' })
    expect(reads).toBe(2)
    c.now -= 10_000
    fail = null
    await expect(read()).resolves.toBe('read')
  })
})
