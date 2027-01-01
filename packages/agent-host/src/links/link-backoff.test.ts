import { afterEach, describe, expect, it, vi } from 'vitest'
import { Store } from '../dev-services/store.js'
import { lineFor, linksOf, RELEASE, remoteHost, withMachine } from './linked-pair.test-helpers.js'
import { directTunnel, runCleanups } from './links-world.test-helpers.js'
import { storeMirror } from './stored.js'
import type { Tunnel } from './tunnel.js'
import { SLOW, eventually } from '../../../../tooling/test-timing.js'

afterEach(async () => {
  vi.useRealTimers()
  await runCleanups()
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
  expect(links.list()[0]!.reach).toEqual({ reachable: false })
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

it('a link withdrawn again within a minute waits longer each time, and one that stood for a minute is opened again at once (#3535)', async () => {
  const remote = await remoteHost()
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] })
  const store = withMachine(new Store())
  const opened: number[] = []
  const refused: number[] = []
  const tunnel = directTunnel(() => {
    opened.push(Date.now())
    return lineFor(remote.port)
  })
  const log = (line: string) => void (line.includes("withdrew this computer's credential") && refused.push(Date.now()))
  const links = linksOf(store, { tunnelFor: () => tunnel, log }, RELEASE)
  const connected = () => vi.waitFor(() => expect(links.list()[0]!.status).toBe('connected'), { interval: 5, timeout: 5_000 * SLOW })
  const secondsUntilOpenedAgain = async () => {
    const before = opened.length
    for (const ws of (remote.server as unknown as { clients: Set<{ close(code: number, reason: string): void }> }).clients) ws.close(4001, 'credential withdrawn')
    await vi.waitFor(() => expect(refused).toHaveLength(before), { interval: 5, timeout: 5_000 * SLOW })
    while (opened.length === before) await vi.advanceTimersByTimeAsync(500)
    await connected()
    return Math.round((opened[before]! - refused[before - 1]!) / 1000)
  }
  links.start()
  await connected()
  const pauses: number[] = []
  for (let i = 0; i < 4; i++) pauses.push(await secondsUntilOpenedAgain())
  await vi.advanceTimersByTimeAsync(60_000)
  pauses.push(await secondsUntilOpenedAgain(), await secondsUntilOpenedAgain())
  await links.stop()
  store.close()

  expect(pauses).toEqual([0, 2, 4, 8, 0, 2])
})
