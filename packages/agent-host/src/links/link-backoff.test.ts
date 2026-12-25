import { afterEach, describe, expect, it, vi } from 'vitest'
import { Store } from '../dev-services/store.js'
import { linksOf, withMachine } from './linked-pair.test-helpers.js'
import { storeMirror } from './stored.js'
import type { Tunnel } from './tunnel.js'
import { eventually } from '../../../../tooling/test-timing.js'

afterEach(() => {
  vi.useRealTimers()
})

function awayTunnel(at: number[]): Tunnel {
  return {
    open: async () => {
      at.push(Date.now())
      throw new Error('ssh could not reach box: ssh: connect to host box port 22: Operation timed out')
    },
    onDown: () => {},
    close: async () => {},
  }
}

it('a linked machine is listed with what it last showed before its connection is started (#3188)', async () => {
  const store = withMachine(new Store())
  storeMirror(store).replace('m1', 'projects', [{ id: 'p1', name: 'far' }])
  const at: number[] = []
  const links = linksOf(store, { tunnelFor: () => awayTunnel(at) })
  links.load()
  expect(links.list()).toMatchObject([{ id: 'm1', status: 'connecting' }])
  expect(links.get('m1')!.lastKnown('projects')).toMatchObject([{ id: 'p1', name: 'far' }])
  expect(at).toEqual([])
  const loaded = links.get('m1')
  links.start()
  await eventually(() => at.length === 1)
  expect(links.get('m1')).toBe(loaded)
  await links.stop()
  store.close()
})

describe('a linked machine that cannot be reached (#1134)', () => {
  it('is tried again from 2 s, doubling, until the attempts are 5 minutes apart', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] })
    const store = withMachine(new Store())
    const at: number[] = []
    const links = linksOf(store, { tunnelFor: () => awayTunnel(at) })
    links.start()
    await vi.advanceTimersByTimeAsync((2 + 4 + 8 + 16 + 32 + 64 + 128 + 256 + 3 * 300) * 1000)
    await links.stop()
    store.close()

    const gaps = at.slice(1).map((t, i) => Math.round((t - at[i]!) / 1000))
    expect(gaps).toEqual([2, 4, 8, 16, 32, 64, 128, 256, 300, 300, 300])
    expect(links.list()[0]).toMatchObject({ status: 'away' })
  })
})
