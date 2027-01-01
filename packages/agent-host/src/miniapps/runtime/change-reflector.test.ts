import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { MiniappProcess } from '../process/miniapp-process.js'
import { folderFingerprint } from '../found/fingerprint.js'
import { ChangeReflector, type ReflectHost } from './change-reflector.js'
import { newEntry } from './miniapp-entry.js'
import { DEFAULT_TIMING } from './runtime-types.js'

let onDisk = ''
let reloads = 0
let startedFrom: string | undefined

vi.mock('../found/fingerprint.js', () => ({ folderFingerprint: vi.fn(() => onDisk) }))

const reads = vi.mocked(folderFingerprint)

function runningMiniapp(): { write(code?: string): void; beginCall(): () => void } {
  const e = newEntry(
    { key: 'p1', projectId: 'p1', root: 'proj', trusted: true },
    { folder: 'notes', dir: 'notes', hash: null, manifest: null, error: null, warnings: [] },
    [],
  )
  e.life.proc = { alive: true, child: { pid: 1 }, log: { note: () => {} } } as unknown as MiniappProcess
  e.life.stamp = onDisk
  let callEnded = Promise.resolve()
  const reflector = new ChangeReflector({
    timing: DEFAULT_TIMING,
    disposed: () => false,
    lifecycle: {
      halt: () => Promise.resolve(),
      drain: () => callEnded,
      use: (_e: unknown, _fn: unknown, stamp?: string) => {
        reloads++
        startedFrom = stamp
        return Promise.resolve()
      },
    } as unknown as ReflectHost['lifecycle'],
    find: () => e,
    label: () => 'notes',
    blocker: () => null,
    shown: () => false,
    appsChanged: () => {},
    emitChanged: () => {},
  })
  return {
    write: (code) => {
      onDisk = code ?? onDisk
      reflector.folderChanged(e)
    },
    beginCall: () => {
      let end = () => {}
      callEnded = new Promise((resolve) => (end = resolve))
      e.life.inflight = 1
      return () => {
        e.life.inflight = 0
        end()
      }
    },
  }
}

const pass = (ms: number) => vi.advanceTimersByTimeAsync(ms)

beforeEach(() => {
  vi.useFakeTimers()
  vi.spyOn(console, 'error').mockImplementation(() => {})
  onDisk = 'loaded'
  reloads = 0
  reads.mockClear()
})

afterEach(() => {
  vi.useRealTimers()
  vi.restoreAllMocks()
})

describe('when a changed folder is loaded', () => {
  it('after it was quiet for 2 s', async () => {
    const miniapp = runningMiniapp()
    miniapp.write('one')
    await pass(1_500)
    miniapp.write('two')
    await pass(1_999)
    expect(reads).not.toHaveBeenCalled()
    await pass(1)
    expect(reads).toHaveBeenCalledTimes(1)
    expect(reloads).toBe(1)
  })

  it('at the latest after 20 s while writes that change no code go on, which read it once every 10 s', async () => {
    const miniapp = runningMiniapp()
    for (let second = 0; second < 30; second++) {
      miniapp.write()
      await pass(1_000)
    }
    expect(reads).toHaveBeenCalledTimes(3)
    expect(reloads).toBe(0)

    miniapp.write('saved')
    for (let second = 0; second < 19; second++) {
      await pass(1_000)
      miniapp.write()
    }
    await pass(999)
    expect(reads).toHaveBeenCalledTimes(4)
    expect(reloads).toBe(0)
    await pass(1)
    expect(reloads).toBe(1)
  })

  it('not while its code keeps changing, but once it stops', async () => {
    const miniapp = runningMiniapp()
    for (let second = 0; second < 60; second++) {
      miniapp.write(`line ${second}`)
      await pass(1_000)
    }
    expect(reads).toHaveBeenCalledTimes(6)
    expect(reloads).toBe(0)
    await pass(2_000)
    expect(reloads).toBe(1)
  })

  it('with the stamp of the comparison, unless calls ran on after it', async () => {
    const miniapp = runningMiniapp()
    miniapp.write('one')
    await pass(2_000)
    expect(reloads).toBe(1)
    expect(startedFrom).toBe('one')
    const endCall = miniapp.beginCall()
    miniapp.write('two')
    await pass(2_000)
    expect(reloads).toBe(1)
    endCall()
    await pass(0)
    expect(reloads).toBe(2)
    expect(startedFrom).toBeUndefined()
  })
})
