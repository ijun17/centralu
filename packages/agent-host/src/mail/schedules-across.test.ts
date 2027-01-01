import { afterEach, expect, it } from 'vitest'
import { MailPerson } from './person.js'
import { PERSON, sessionAddress } from '../kernel/address.js'
import { MINUTE_MS } from '../kernel/time-constants.js'
import { HOST, at, hostWorld } from './host-mail.test-helpers.js'

const worlds: ReturnType<typeof hostWorld>[] = []
afterEach(() => {
  for (const w of worlds.splice(0)) w.stop()
})

const BOX = 'hub-11111111'
const asWire = (x: unknown) => JSON.parse(JSON.stringify(x ?? null))

function linked() {
  const hub = hostWorld()
  const box = hostWorld({ hostId: BOX })
  worlds.push(hub, box)
  hub.across.linkUp({
    selfName: () => 'Desk',
    machine: (id) => (id === 'm1' ? { id, name: 'Box', mail: true, reachable: true, call: async (method, p) => asWire(method === 'host.mail' ? await box.across.fromHub({ id: HOST, name: 'Desk' }, asWire(p)) : await box.across.rows(asWire(p).rows, { hub: HOST })) } : undefined),
    machineIds: () => ['m1'],
  })
  const toHub = { id: HOST, name: 'Desk', label: 'desk', you: 'm1', reachable: true, call: async (method: string, p: unknown) => asWire(method === 'hub.mail' ? await hub.across.fromMachine({ id: 'm1', name: 'Box' }, asWire(p)) : await hub.across.rows(asWire(p).rows, { machine: 'm1' })) }
  box.across.linkUp({ selfName: () => 'Box', hub: (id) => (id === HOST ? toHub : undefined), hubs: () => [toHub] })
  hub.afterReady()
  box.afterReady()
  return { hub, box }
}

const BOSS = sessionAddress(HOST, 'person')

it('brings the answer to a schedule the person made on a linked computer to their Inbox as a note that says what it answers, and settles the ask there', async () => {
  const { hub, box } = linked()
  box.schedules.save({ text: 'Check the nightly build\nAll of it', sessionId: 'b', every: '* * * * *' }, { id: HOST })
  expect(box.schedules.list()[0]!.by.kind).toBe('person')
  await box.advance(MINUTE_MS)
  const addressOfB = sessionAddress(BOX, 'b')
  const ask = box.store.mailbox.messages.feedOf(addressOfB, { limit: 5 })[0]!
  expect(ask).toMatchObject({ sender: BOSS, needsReply: true })

  const r = await box.hooks.mail!.reply('b', { mailId: ask.id, kind: 'answer', text: 'All green' })
  expect(r.ended?.id).toBe(ask.id)
  expect(box.row(ask.id, addressOfB)).toMatchObject({ settled: 'answered', answerId: r.id })
  const inbox = hub.store.mailbox.messages.feedOf(PERSON, { limit: 5 })
  expect(inbox).toMatchObject([{ body: 'About your schedule “Check the nightly build”:\n\nAll green', needsReply: false, replyTo: null }])
  await box.advance(MINUTE_MS)
  expect(box.schedules.list()[0]!.runs.map((x) => x.result)).toEqual(['sent', 'sent'])

  const person = new MailPerson(hub.mailbox, hub.store.mailbox, { session: () => undefined, across: hub.across })
  await person.answer(inbox[0]!.id, 'Thanks, and the docs?')
  await box.advance(0)
  expect(box.store.mailbox.messages.feedOf(addressOfB, { limit: 5 })).toContainEqual(expect.objectContaining({ sender: BOSS, body: 'Thanks, and the docs?', replyTo: r.id }))
})

it('asks the person of the linked computer back as an ask, and leaves the schedule’s ask open', async () => {
  const { hub, box } = linked()
  box.schedules.save({ text: 'Tidy up', sessionId: 'b', every: '* * * * *' }, { id: HOST })
  await box.advance(MINUTE_MS)
  const ask = box.store.mailbox.messages.feedOf(sessionAddress(BOX, 'b'), { limit: 5 })[0]!
  await box.hooks.mail!.reply('b', { mailId: ask.id, kind: 'ask', text: 'The branches too?', choices: ['Yes', 'No'] })
  expect(hub.store.mailbox.messages.feedOf(PERSON, { limit: 5 })).toMatchObject([{ needsReply: true, choices: ['Yes', 'No'], body: 'About your schedule “Tidy up”:\n\nThe branches too?' }])
  expect(box.row(ask.id, sessionAddress(BOX, 'b'))?.settled).toBeNull()
})

it('starts nothing for the person of a computer that is no longer linked', async () => {
  const { box } = linked()
  const started: string[] = []
  const alone = hostWorld({ hostId: BOX, store: box.store, clock: box.clock, schedules: { startAs: async () => ({ state: 'refused', text: '' }), startForPerson: async (p) => (started.push(p), { error: 'no' }), archiveIfAtRest: async () => ({}) } })
  worlds.push(alone)
  box.schedules.save({ text: 'x', projectId: 'p1', every: '* * * * *' }, { id: HOST })
  box.stop()
  alone.afterReady()
  await alone.advance(MINUTE_MS)
  expect(started).toEqual([])
  expect(alone.schedules.list()[0]!.runs[0]!.result).toBe('failed')
})

it('is unmoved by an ask the other computer sent itself: its answer names that ask there', async () => {
  const { hub, box } = linked()
  const sent = await hub.hooks.mail!.send('a', { to: { sessionId: 'm1.b' }, text: 'Which branch?', needsReply: true })
  await box.hooks.mail!.reply('b', { mailId: sent.id, kind: 'answer', text: 'main' })
  expect(hub.store.mailbox.messages.feedOf(at('a'), { limit: 5 })).toContainEqual(expect.objectContaining({ body: 'main', replyTo: sent.id }))
})
