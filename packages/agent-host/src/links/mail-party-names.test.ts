import type { MailItem } from '@cc/protocol'
import { afterEach, expect, it, vi } from 'vitest'
import { eventually } from '../../../../tooling/test-timing.js'
import { DAY_MS } from '../kernel/time-constants.js'
import { MailPerson, personSessions } from '../mail/mail.test-helpers.js'
import { runCleanups } from './links-world.test-helpers.js'
import { H1, W1, W2, hubHost, machineHost } from './reverse-link.test-helpers.js'

afterEach(async () => {
  vi.useRealTimers()
  await runCleanups()
})

type Hub = Awaited<ReturnType<typeof hubHost>>
type Machine = Awaited<ReturnType<typeof machineHost>>

const tool = (host: Hub | Machine, from: string, action: string, args: Record<string, unknown>) => host.mgr.assistantSlot.runCentraluTool(from, 'mail', { action, args })
const idOf = (r: { text: string }) => / as (\S+?)[.:,](?: |$)/.exec(r.text)?.[1] ?? ''

const personAt = (host: Hub | Machine) =>
  new MailPerson(host.mail!.mailbox, host.mail!.records, { session: personSessions((id) => host.mgr.table.sessionInfo(id), host.mail!), across: host.mail!.across })
const parties = ({ sender, to }: MailItem) => [sender, to].map((p) => (p.kind === 'person' ? 'You' : p.name))
const at = (host: Hub | Machine, id: string) => parties(personAt(host).peek(id).mail)
const openedOnHub = async (hub: Hub, id: string) => parties(((await hub.router.handle('mail.peek', { id })) as { mail: MailItem }).mail)

async function three() {
  const studio = await machineHost({ sessions: ['w1'], mail: true })
  const garden = await machineHost({ sessions: ['w2'], mail: true })
  const hub = await hubHost(studio.port, { mail: true, second: garden.port })
  await eventually(() => ['m1', 'm2'].every((m) => hub.links.get(m)?.takesMail === true && (hub.links.get(m)?.lastKnown('sessions') ?? []).length > 0))
  await eventually(() => [studio, garden].every((m) => m.hubs.mailHubs().length === 1))
  const label = studio.hubs.mailHubs()[0]!.label
  const down = idOf(await tool(hub, H1, 'send', { to: `m1.${W1}`, kind: 'ask', text: 'Which port?' }))
  const up = idOf(await tool(studio, W1, 'send', { to: `${label}.${H1}`, kind: 'ask', text: 'Which branch?' }))
  const asked = idOf(await tool(studio, W1, 'send', { to: 'person', kind: 'ask', text: 'Ship it?' }))
  const answered = (await personAt(hub).answer(asked, 'Yes')).id
  const over = idOf(await tool(studio, W1, 'send', { to: `${label}.m2.${W2}`, kind: 'ask', text: 'Who owns it?' }))
  return { studio, garden, hub, down, up, asked, answered, over }
}

it('names both parties of a mail in the window of either computer, whichever of them each party is on (#3021)', async () => {
  const { studio, garden, hub, down, up, asked, answered, over } = await three()
  const seen = async (id: string) => [at(hub, id), await openedOnHub(hub, `m1.${id}`), at(studio, id)]
  expect(await seen(down)).toEqual([['h1', 'w1 on Remote box'], ['h1 on Hub mac', 'w1 on Remote box'], ['h1 on Hub mac', 'w1']])
  expect(personAt(hub).peek(down).mail.sender.state).toBe(hub.mgr.table.sessionInfo(H1)!.state)
  expect(await seen(up)).toEqual([['w1 on Remote box', 'h1'], ['w1 on Remote box', 'h1 on Hub mac'], ['w1', 'h1 on Hub mac']])
  expect(await seen(asked)).toEqual([['w1 on Remote box', 'You'], ['w1 on Remote box', 'You'], ['w1', 'The person on Hub mac']])
  expect(await seen(answered)).toEqual([['You', 'w1 on Remote box'], ['You', 'w1 on Remote box'], ['The person on Hub mac', 'w1']])
  expect([at(studio, over), await openedOnHub(hub, `m2.${over}`), at(garden, over)]).toEqual([['w1', 'w2 on Second box on Hub mac'], ['w1 on Remote box', 'w2 on Second box'], ['w1 on Remote box', 'w2']])
})

it('says the computer of a party it heard no name of since it started, and that a session of its own is gone (#3021)', async () => {
  const { studio, garden, hub, down, asked } = await three()
  await studio.swapForUpdate()
  expect([at(studio, down), at(studio, asked)]).toEqual([['A session on Hub mac', 'w1'], ['w1', 'The person on Hub mac']])
  await studio.mgr.archive.trash.trashSession(W1)
  expect(at(studio, down)).toEqual(['A session on Hub mac', null])
  await hub.mgr.archive.trash.trashSession(H1)
  await eventually(() => (hub.links.get('m1')?.lastKnown('sessions') ?? []).length === 0)
  await hub.stop()
  const again = await hubHost(studio.port, { mail: true, second: garden.port, store: hub.store })
  expect(at(again, down)).toEqual([null, 'A session on Remote box'])
})

it('a session on a computer that was removed is gone after the next start, not its address (#3021)', async () => {
  const { studio, garden, hub, down } = await three()
  await hub.router.handle('machines.remove', { machineId: 'm1' })
  await hub.stop()
  const again = await hubHost(studio.port, { mail: true, second: garden.port, store: hub.store })
  expect(at(again, down)).toEqual(['h1', null])
})

it('a hub away for more than 30 days is another computer: its session is gone, its person is still a person (#3021)', async () => {
  const { studio, hub, down, asked } = await three()
  await hub.stop()
  await eventually(() => studio.hubs.mailHubs().every((h) => !h.reachable))
  await studio.swapForUpdate()
  vi.useFakeTimers({ toFake: ['Date'], now: Date.now() + 29 * DAY_MS })
  expect([at(studio, down)[0], at(studio, asked)[1]]).toEqual(['A session on Hub mac', 'The person on Hub mac'])
  vi.setSystemTime(Date.now() + 2 * DAY_MS)
  expect([at(studio, down)[0], at(studio, asked)[1]]).toEqual([null, 'The person on another computer'])
})
