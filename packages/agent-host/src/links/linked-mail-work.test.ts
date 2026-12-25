import { afterEach, expect, it } from 'vitest'
import { eventually } from '../../../../tooling/test-timing.js'
import { messageReads, recordReads } from '../dev-services/stored-rows.test-helpers.js'
import { sessionAddress } from '../kernel/address.js'
import { cleanups, runCleanups } from './links-world.test-helpers.js'
import { H1, W1, W2, rig } from './reverse-link.test-helpers.js'

afterEach(runCleanups)

type Host = Awaited<ReturnType<typeof rig>>['machine' | 'hub']

const tool = (host: Host, from: string, action: string, args: Record<string, unknown>) => host.mgr.assistantSlot.runCentraluTool(from, 'mail', { action, args })
const at = (host: Host, sessionId: string) => sessionAddress(host.id, sessionId)
const mailTo = (host: Host, sessionId: string) => host.store.mailbox.messages.feedOf(at(host, sessionId), { limit: 10 }).find((m) => m.sender !== at(host, sessionId))
const delivered = (host: Host, sessionId: string) => {
  const mail = mailTo(host, sessionId)
  return mail !== undefined && host.store.mailbox.messages.recipient(mail.id, at(host, sessionId))?.deliveredAt != null
}
const recorded = (host: Host) => {
  const r = recordReads(host.store)
  cleanups.push(async () => r.stop())
  return r.reads
}

async function linked(sessions: readonly string[]) {
  const hosts = await rig({ sessions })
  await eventually(() => hosts.hub.links.get('m1')?.takesMail === true)
  return hosts
}

it('mail over a link, its answer and a reminder each wake a resting session without a read over all messages, on both computers', async () => {
  const { machine, hub } = await linked(['w1'])
  Object.assign(machine.agent().capabilities, { backgroundTasks: true })
  const [there, here] = [recorded(machine), recorded(hub)]
  await tool(hub, H1, 'send', { to: `m1.${W1}`, text: 'are you free for a review?', kind: 'ask' })
  await eventually(() => delivered(machine, W1))
  expect(machine.agent().created).toEqual([W1])
  await tool(machine, W1, 'reply', { mailId: mailTo(machine, W1)!.id, kind: 'answer', text: 'yes, send it' })
  await eventually(() => delivered(hub, H1))
  machine.agent().finish(W1, 'done')
  await eventually(() => machine.mgr.table.sessionInfo(W1)?.state === 'waiting_input')
  expect(await machine.mgr.processes.sleepSession(W1)).toBe(true)
  expect(await machine.mail!.delivery.remind(W1, 'an ask waits on you')).toBe(true)
  expect(machine.agent().created).toEqual([W1, W1])
  await machine.mail!.delivery.sweep()
  for (const reads of [there, here]) {
    const { all, overEverySession } = messageReads(reads)
    expect(all).toBeGreaterThan(0)
    expect(overEverySession).toEqual([])
  }
})

it('mail over a link to an archived session is refused without a read over all messages', async () => {
  const { machine, hub } = await linked(['w1', 'w2'])
  await machine.mgr.archive.archive(W2)
  await eventually(() => machine.store.trash.trashedSession(W2) !== undefined)
  const there = recorded(machine)
  const r = await hub.mail!.across.send(H1, { to: at(hub, `m1.${W2}`), text: 'still there?', needsReply: true })
  expect(r).toMatchObject({ ok: false, why: 'gone' })
  expect(messageReads(there).overEverySession).toEqual([])
})
