import { EventEmitter } from 'node:events'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { durationText, raceTimeout, sleep, sleepSync, waitForExit, withTimeout } from './timing.js'

afterEach(() => {
  vi.useRealTimers()
})

describe('withTimeout', () => {
  it('answers the value and leaves no timer behind', async () => {
    vi.useFakeTimers()
    await expect(withTimeout(Promise.resolve(7), 60_000)).resolves.toBe(7)
    expect(vi.getTimerCount()).toBe(0)
  })

  it('rejects with the stage named and the bound said', async () => {
    vi.useFakeTimers()
    const p = withTimeout(new Promise(() => {}), 150, 'Starting claude')
    vi.advanceTimersByTime(150)
    await expect(p).rejects.toThrow('Starting claude did not finish within 150 milliseconds')
  })

  it('words the whole message itself when given a function of the bound', async () => {
    vi.useFakeTimers()
    const p = withTimeout(new Promise(() => {}), 4000, (ms) => `no answer within ${durationText(ms)}`)
    vi.advanceTimersByTime(4000)
    await expect(p).rejects.toThrow('no answer within 4 seconds')
    expect(vi.getTimerCount()).toBe(0)
  })
})

describe('durationText', () => {
  it('says a bound or a measured time in full words, in one rule: whole minutes as minutes, other seconds up to three minutes, minutes up to three hours', () => {
    expect([0, 1, 30, 999, 1000, 1500, 59_000, 60_000, 90_000, 120_000, 150_000, 180_000, 181_000, 300_000, 600_000, 3 * 3_600_000, 3 * 3_600_000 + 60_000, 5 * 3_600_000].map(durationText)).toEqual([
      '0 seconds', '1 millisecond', '30 milliseconds', '999 milliseconds', '1 second', '2 seconds', '59 seconds', '1 minute', '90 seconds', '2 minutes', '150 seconds', '3 minutes', '3 minutes', '5 minutes', '10 minutes', '180 minutes', '3 hours', '5 hours',
    ])
  })
})

describe('raceTimeout', () => {
  it('answers the value, or the fallback once the bound has passed, and leaves no timer behind', async () => {
    vi.useFakeTimers()
    await expect(raceTimeout(Promise.resolve('ready'), 3000, 'pending')).resolves.toBe('ready')
    expect(vi.getTimerCount()).toBe(0)
    const late = raceTimeout(new Promise(() => {}), 3000, 'pending')
    vi.advanceTimersByTime(3000)
    await expect(late).resolves.toBe('pending')
  })

  it('passes a rejection on', async () => {
    await expect(raceTimeout(Promise.reject(new Error('boom')), 3000, null)).rejects.toThrow('boom')
  })
})

describe('an answer that arrived in time while the host stood still (#3543)', () => {
  it.each([
    ['withTimeout', (answer: Promise<string>) => withTimeout(answer, 20)],
    ['raceTimeout', (answer: Promise<string>) => raceTimeout(answer, 20, 'none')],
  ])('is taken, not called late, by %s', async (_name, bounded) => {
    const { port1, port2 } = new MessageChannel()
    try {
      const heard = bounded(new Promise<string>((resolve) => (port1.onmessage = (e) => resolve(String(e.data)))))
      setImmediate(() => {
        port2.postMessage('ready')
        sleepSync(60)
      })
      await expect(heard).resolves.toBe('ready')
    } finally {
      port1.close()
    }
  })

  it('is the one outcome: what a limit does when it ends is not done as well', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    const ended = vi.fn(() => 'late')
    let answer!: (said: string) => void
    const heard = withTimeout(new Promise<string>((resolve) => (answer = resolve)), 20, ended)
    vi.advanceTimersByTime(20)
    answer('ready')
    await expect(heard).resolves.toBe('ready')
    await new Promise(setImmediate)
    expect(ended).not.toHaveBeenCalled()
  })
})

describe('waitForExit', () => {
  it('takes an end that waits to be read when the limit passes, says no when none came, and leaves no listener or timer (#3553)', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    const proc = Object.assign(new EventEmitter(), { exitCode: null })
    const ended = waitForExit(proc, 1000)
    vi.advanceTimersByTime(1000)
    proc.emit('exit')
    await expect(ended).resolves.toBe(true)
    expect(proc.listenerCount('exit')).toBe(0)
    const said = vi.fn()
    const stays = waitForExit(proc, 1000).then(said)
    vi.advanceTimersByTime(999)
    await new Promise(setImmediate)
    expect(said).not.toHaveBeenCalled()
    vi.advanceTimersByTime(1)
    await stays
    expect(said).toHaveBeenCalledWith(false)
    expect(proc.listenerCount('exit')).toBe(0)
    expect(vi.getTimerCount()).toBe(0)
  })

  it('a process ended by a signal has ended, though it has no exit code', async () => {
    const p = Object.assign(new EventEmitter(), { exitCode: null, signalCode: 'SIGTERM' as const })
    await expect(waitForExit(p, 60_000)).resolves.toBe(true)
  })
})

describe('sleep', () => {
  it('waits its time', async () => {
    vi.useFakeTimers()
    try {
      let done = false
      const p = sleep(500).then(() => void (done = true))
      await vi.advanceTimersByTimeAsync(499)
      expect(done).toBe(false)
      await vi.advanceTimersByTimeAsync(1)
      await p
      expect(done).toBe(true)
    } finally {
      vi.useRealTimers()
    }
  })

  it('rejects with the signal reason, as an Error, and leaves no timer behind', async () => {
    vi.useFakeTimers()
    try {
      const ctl = new AbortController()
      const p = sleep(60_000, ctl.signal)
      ctl.abort('stop')
      await expect(p).rejects.toThrow('stop')
      expect(vi.getTimerCount()).toBe(0)
      const own = new Error('mine')
      await expect(sleep(5, AbortSignal.abort(own))).rejects.toBe(own)
    } finally {
      vi.useRealTimers()
    }
  })

  it('unrefs its timer only on request', () => {
    const unref = vi.fn()
    const spy = vi.spyOn(globalThis, 'setTimeout').mockImplementation((() => ({ unref })) as never)
    try {
      void sleep(10)
      expect(unref).not.toHaveBeenCalled()
      void sleep(10, undefined, { unref: true })
      expect(unref).toHaveBeenCalledTimes(1)
    } finally {
      spy.mockRestore()
    }
  })
})
