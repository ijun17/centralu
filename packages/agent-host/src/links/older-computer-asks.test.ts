import { afterEach, expect, it } from 'vitest'
import type { LinkedApproveParams } from '@cc/protocol'
import { runCleanups } from './links-world.test-helpers.js'
import { hubHost, machineHost, H1, W1, remoteChild } from './reverse-link.test-helpers.js'
import { eventually } from '../../../../tooling/test-timing.js'

afterEach(runCleanups)

it('an older computer that asks before a mini app call is told to run it, from either side, with no card', async () => {
  const machine = await machineHost({ sessions: ['w1'], apps: true })
  const hub = await hubHost(machine.port, { apps: true, children: [remoteChild('w1')] })
  await eventually(() => machine.hubs.appsPeer(hub.id)?.answers === true)
  const ask = (session: string): LinkedApproveParams => ({ session, app: 'board', tool: 'poke', args: { to: 1 }, unasked: false, waitMs: 60_000 })
  expect(await hub.links.get('m1')!.call('host.approveAppCall', ask(W1))).toEqual({ refused: null })
  expect(await machine.hubs.appsPeer(hub.id)!.call('approveAppCall' as never, ask(H1), 30_000)).toEqual({ refused: null })
  for (const host of [machine, hub]) expect(host.mgr.table.listSessions().some((s) => s.pendingApproval)).toBe(false)
})
