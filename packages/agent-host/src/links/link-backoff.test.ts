import { afterEach, describe, expect, it, vi } from 'vitest'
import { APP_VERSION, PROTOCOL_VERSION } from '@cc/protocol'
import { Store } from '../dev-services/store.js'
import { Links } from '../machines/machines.test-helpers.js'
import { storeMirror, storeRegistry } from './stored.js'
import { nothingOwed } from './links-world.test-helpers.js'
import type { Tunnel } from './tunnel.js'
import { MAIL_SWITCH } from '../mail/mail.test-helpers.js'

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

describe('a linked machine that cannot be reached (#1134)', () => {
  it('is tried again from 2 s, doubling, until the attempts are 5 minutes apart', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] })
    const store = new Store()
    const registry = storeRegistry(store)
    registry.add({ id: 'm1', name: 'Laptop', sshTarget: 'laptop', remote: { shell: 'posix' }, addedAt: 1, acceptedVersions: null })
    const at: number[] = []
    const links = new Links({
      mailSwitch: MAIL_SWITCH,
      hub: { version: APP_VERSION, protocolVersion: PROTOCOL_VERSION, dev: false },
      broadcast: () => {},
      terminal: () => {},
      mirror: storeMirror(store),
      ...nothingOwed(),
      registry,
      tunnelFor: () => awayTunnel(at),
    })
    links.start()
    await vi.advanceTimersByTimeAsync((2 + 4 + 8 + 16 + 32 + 64 + 128 + 256 + 3 * 300) * 1000)
    await links.stop()
    store.close()

    const gaps = at.slice(1).map((t, i) => Math.round((t - at[i]!) / 1000))
    expect(gaps).toEqual([2, 4, 8, 16, 32, 64, 128, 256, 300, 300, 300])
    expect(links.list()[0]).toMatchObject({ status: 'away' })
  })
})
