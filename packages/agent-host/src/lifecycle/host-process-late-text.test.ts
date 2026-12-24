import { randomUUID } from 'node:crypto'
import { afterEach, describe, expect, it } from 'vitest'
import { Store } from '../dev-services/store.js'
import { PROJECT_MINIAPPS, plantMiniapp } from '../miniapps/runtime/test-helpers.js'
import { sessionAddress } from '../kernel/address.js'
import { hubSelfId } from '../links/self-id.js'
import { SLOW } from '../../../../tooling/test-timing.js'
import { endHosts, exitsSoon, setup, startHost } from './host-process.test-helpers.js'

afterEach(endHosts)

describe('the host process, started for real: a mini app that had not answered when it ended', () => {
  it('is told of to a child on a linked computer, by mail that waits for that computer', async () => {
    const s = setup()
    const path = `${s.dir}/project`
    plantMiniapp([path, ...PROJECT_MINIAPPS].join('/'), 'memory', { uses: { hooks: { 'session.start': 'on_hook' } } })
    const child = 'm1.far'
    const before = new Store(s.db)
    before.projects.addProject({ id: 'p1', path, name: 'project', trusted: true })
    before.machines.addLinkedMachine({ id: 'm1', name: 'Far', sshTarget: 'nowhere.invalid', remote: { shell: 'posix' }, addedAt: 1, acceptedVersions: null, autoReconnect: false })
    before.settings.setRemoteAgents([{ sessionId: child, callerId: 's1', machineId: 'm1', machine: 'Far', name: 'far', tool: 'claude', project: 'project', startedAt: 1 }])
    before.settings.setAppSetting(`miniapp_late_text:${child}`, JSON.stringify({ project: 'p1', hadInput: true, miniapps: [{ miniapp: 'p1/memory', name: 'Memory' }] }))
    before.close()

    const host = startHost(s, ['--watch-parent'], { CC_HOST_TOKEN: randomUUID() })
    await host.ready
    host.p.stdin.end()
    expect(await exitsSoon(host)).toBe(0)

    const after = new Store(s.db)
    try {
      expect(after.settings.settingKeys('miniapp_late_text:')).toEqual([])
      expect(after.mailbox.delivery.pendingFor(sessionAddress(hubSelfId(after), child), Number.MAX_SAFE_INTEGER).map((m) => m.message.body)).toEqual(['[Centralu] Notice: the mini app "Memory" could not be reached. You started without its text.'])
    } finally {
      after.close()
    }
  }, 60_000 * SLOW)
})
