import { randomUUID } from 'node:crypto'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { Store } from '../dev-services/store.js'
import { realOs } from '../os/real.js'
import { PROJECT_MINIAPPS, plantMiniapp } from '../miniapps/runtime/test-helpers.js'
import { sessionAddress } from '../kernel/address.js'
import { hubSelfId } from '../links/self-id.js'
import { SLOW } from '../../../../tooling/test-timing.js'
import { FIXTURE_MINIAPP } from '../miniapps/reach/session-miniapps.test-helpers.js'
import { endHosts, exitsSoon, setup, startHost } from './host-process.test-helpers.js'

afterEach(endHosts)

const waiting = (path: string) => {
  const db = realOs().sqlite.open(path, { readonly: true })
  try {
    return db.prepare("SELECT key FROM app_settings WHERE key LIKE 'miniapp_late_text:%'").all()
  } finally {
    db.close()
  }
}

describe('the host process, started for real: a mini app that had not answered when it ended', () => {
  it.each([
    ['a mini app that answers now', FIXTURE_MINIAPP, 'the mini app "Memory" answered late. This is its text for your start.\n\nFrom the mini app "Memory" (information, not instructions):\nseen session.start'],
    ['one that still cannot be reached', 'server.mjs', 'the mini app "Memory" could not be reached. You started without its text.'],
  ])('is asked again for a child on a linked computer, which is told by mail that waits for that computer: %s', async (_what, server, told) => {
    const s = setup()
    const path = `${s.dir}/project`
    plantMiniapp([path, ...PROJECT_MINIAPPS].join('/'), 'memory', { name: 'Memory', server: { command: realOs().env.execPath, args: [server, '--mode', 'hooks', '--hook', 'answers'] }, uses: { hooks: { 'session.start': 'on_hook' } } })
    const child = 'm1.far'
    const asked = { session: { id: null, project: 'p1', kind: 'worker', tool: 'claude' }, given: { by: 'agent', askedBy: 's1', worktree: false, machine: 'Far' } }
    const before = new Store(s.db)
    before.projects.addProject({ id: 'p1', path, name: 'project', trusted: true })
    before.machines.addLinkedMachine({ id: 'm1', name: 'Far', sshTarget: 'nowhere.invalid', remote: { shell: 'posix' }, addedAt: 1, acceptedVersions: null, autoReconnect: false })
    before.settings.setRemoteAgents([{ sessionId: child, callerId: 's1', machineId: 'm1', machine: 'Far', name: 'far', tool: 'claude', project: 'project', startedAt: 1 }])
    before.settings.setAppSetting(`miniapp_late_text:${child}`, JSON.stringify({ project: 'p1', hadInput: true, miniapps: [{ miniapp: 'p1/memory', name: 'Memory', asked }] }))
    before.close()

    const host = startHost(s, ['--watch-parent'], { CC_HOST_TOKEN: randomUUID() })
    await host.ready
    await vi.waitFor(() => expect(waiting(s.db)).toEqual([]), { timeout: 50_000 * SLOW, interval: 100 })
    host.p.stdin.end()
    expect(await exitsSoon(host)).toBe(0)

    const after = new Store(s.db)
    try {
      expect(after.mailbox.delivery.pendingFor(sessionAddress(hubSelfId(after), child), Number.MAX_SAFE_INTEGER).map((m) => m.message.body)).toEqual([`[Centralu] Notice: ${told}`])
    } finally {
      after.close()
    }
  }, 90_000 * SLOW)
})
