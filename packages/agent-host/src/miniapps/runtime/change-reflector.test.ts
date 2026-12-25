import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { MiniappProcess } from '../process/miniapp-process.js'
import { folderFingerprint } from '../found/fingerprint.js'
import { ChangeReflector, type ReflectHost } from './change-reflector.js'
import { newEntry } from './miniapp-entry.js'
import { DEFAULT_TIMING } from './runtime-types.js'

vi.mock('../found/fingerprint.js', () => ({ folderFingerprint: vi.fn(() => 'loaded') }))

const reads = vi.mocked(folderFingerprint)

function runningMiniapp() {
  const e = newEntry(
    { key: 'p1', projectId: 'p1', root: 'proj', trusted: true },
    { folder: 'notes', dir: 'notes', hash: null, manifest: null, error: null, warnings: [] },
    [],
  )
  e.life.proc = { alive: true } as MiniappProcess
  e.life.stamp = 'loaded'
  const host: ReflectHost = {
    timing: DEFAULT_TIMING,
    disposed: () => false,
    lifecycle: {} as ReflectHost['lifecycle'],
    find: () => e,
    label: () => 'notes',
    blocker: () => null,
    appsChanged: () => {},
    emitChanged: () => {},
  }
  return { reflector: new ChangeReflector(host), e }
}

beforeEach(() => {
  vi.useFakeTimers()
  reads.mockClear()
})

afterEach(() => {
  vi.useRealTimers()
})

describe('when a changed folder is compared', () => {
  it('waits until the folder was quiet for 2 s', async () => {
    const { reflector, e } = runningMiniapp()
    reflector.folderChanged(e)
    await vi.advanceTimersByTimeAsync(1_500)
    reflector.folderChanged(e)
    await vi.advanceTimersByTimeAsync(1_999)
    expect(reads).not.toHaveBeenCalled()
    await vi.advanceTimersByTimeAsync(1)
    expect(reads).toHaveBeenCalledTimes(1)
  })

  it('waits no longer than 10 s from the first change while writes go on, and the next change waits anew', async () => {
    const { reflector, e } = runningMiniapp()
    reflector.folderChanged(e)
    for (let second = 1; second < 10; second++) {
      await vi.advanceTimersByTimeAsync(1_000)
      reflector.folderChanged(e)
    }
    await vi.advanceTimersByTimeAsync(999)
    expect(reads).not.toHaveBeenCalled()
    await vi.advanceTimersByTimeAsync(1)
    expect(reads).toHaveBeenCalledTimes(1)
    reflector.folderChanged(e)
    await vi.advanceTimersByTimeAsync(1_999)
    expect(reads).toHaveBeenCalledTimes(1)
    await vi.advanceTimersByTimeAsync(1)
    expect(reads).toHaveBeenCalledTimes(2)
  })
})
