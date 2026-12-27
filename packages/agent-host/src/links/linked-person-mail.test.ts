import { afterEach, describe, expect, it, vi } from 'vitest'
import { runCleanups } from './links-world.test-helpers.js'
import { C1, H1, W1, hubHost, machineHost, remoteChild } from './reverse-link.test-helpers.js'
import { startedByHubKey } from './starting-hub.js'
import { PERSON, PERSON_ID, sessionAddress } from '../kernel/address.js'
import { MailAcross, mailPeers, MailPerson, personSessions, NOTHING_KEPT } from '../mail/mail.test-helpers.js'
import { LinkedHubs, MAIL_HUBS_KEY } from './linked-hubs.js'
import { miniappsPeers, LinkedMiniapps } from '../miniapps/miniapps.test-helpers.js'
import { eventually } from '../../../../tooling/test-timing.js'
import { DAY_MS } from '../kernel/time-constants.js'

afterEach(runCleanups)

type Hub = Awaited<ReturnType<typeof hubHost>>
type Machine = Awaited<ReturnType<typeof machineHost>>

const at = (host: Hub | Machine, sessionId: string) => sessionAddress(host.id, sessionId)
const tool = (host: Hub | Machine, from: string, action: string, args: Record<string, unknown>) => host.mgr.assistantSlot.runCentraluTool(from, 'mail', { action, args })
const idOf = (r: { text: string }) => / as (\S+?)[.:,](?: |$)/.exec(r.text)?.[1] ?? /^Held (\S+) /.exec(r.text)?.[1] ?? ''

function personOf(hub: Hub): MailPerson {
  const m = hub.mail!
  return new MailPerson(m.mailbox, m.records, {
    session: personSessions((id) => (id === H1 ? { name: H1, state: 'idle' } : undefined), m),
    across: m.across,
  })
}

async function rig() {
  const machine = await machineHost({ sessions: ['w1', 'c1'], fromHub: ['c1'], mail: true })
  const hub = await hubHost(machine.port, { mail: true, children: [remoteChild('c1')] })
  await hub.mgr.projects.registry.setProjectTrusted('p-hub', true)
  await eventually(() => hub.machine().status === 'connected')
  await eventually(() => machine.hubs.mailHubs().length === 1 && machine.hubs.mailHubs()[0]!.you === 'm1')
  machine.store.settings.setAppSetting(startedByHubKey(C1), JSON.stringify({ id: hub.id, name: hub.name }))
  return { machine, hub, person: personOf(hub), hubPerson: sessionAddress(hub.id, PERSON_ID) }
}

describe("a linked machine's mail to the person reaches the hub's Inbox (#1987)", () => {
  it("a child the hub started asks the person a question with choices: it is in the hub's Inbox, and the machine keeps the copy", async () => {
    const { machine, hub, person, hubPerson } = await rig()
    const r = await tool(machine, C1, 'send', { to: 'person', text: 'the tool here stopped answering: wait or stop?', choices: ['wait', 'stop'], kind: 'ask' })
    expect(r.text).toMatch(/^Sent to the person as \S+\. You are woken when it answers/)
    const id = idOf(r)
    expect(hub.store.mailbox.messages.message(id)).toMatchObject({ sender: at(hub, `m1.${C1}`), needsReply: true, choices: ['wait', 'stop'] })
    expect(person.inbox().waiting.map((m) => m.id)).toEqual([id])
    expect(machine.store.mailbox.messages.recipient(id, hubPerson)).toMatchObject({ settled: null })
    expect(machine.store.mailbox.messages.recipient(id, PERSON)).toBeUndefined()
    expect(machine.store.mailbox.messages.feedOf(PERSON, { limit: 10 })).toEqual([])
  })

  it("a session opened on the machine reaches the person there too, as the one hub that links it; the person's answer comes back as the person's word", async () => {
    const { machine, hub, person, hubPerson } = await rig()
    const id = idOf(await tool(machine, W1, 'send', { to: 'person', text: 'which branch?', kind: 'ask' }))
    expect(hub.store.mailbox.messages.message(id)).toMatchObject({ sender: at(hub, `m1.${W1}`) })
    const answer = await person.answer(id, 'main')
    expect(machine.store.mailbox.messages.message(answer.id)).toMatchObject({ sender: hubPerson, replyTo: id })
    expect(machine.store.mailbox.messages.recipient(id, hubPerson)).toMatchObject({ settled: 'answered', answerId: answer.id })
    expect(machine.store.mailbox.messages.message(answer.id)).toMatchObject({ origin: 'person' })
    expect(machine.store.mailbox.messages.recipient(answer.id, at(machine, W1))!.dueAt - machine.store.mailbox.messages.message(answer.id)!.createdAt).toBeLessThan(1000)
    const read = await tool(machine, W1, 'read', { mailId: answer.id })
    expect(read.text).toContain(`[Centralu] Answer from the person to your ${id} "which branch?". Needs no reply. Id: ${answer.id}`)
    expect(read.text).not.toContain('from agent')
  })

  it("the person's answer stands in the session's conversation there before the answer is told, once, and in none of the hub (#3361)", async () => {
    const { machine, hub, person } = await rig()
    const id = idOf(await tool(machine, W1, 'send', { to: 'person', text: 'which branch?', kind: 'ask' }))
    machine.mgr.events.onEvent({ type: 'state_change', sessionId: W1, state: 'working' })
    const answer = await person.answer(id, 'main')
    const received = (host: Hub | Machine) =>
      host.store.sessions.listSessions().flatMap((s) => host.store.messages.loadMessages(s.id, 50).flatMap((m) => (JSON.stringify(m.payload).includes(answer.id) ? [[s.id, m.payload]] : [])))
    expect(received(machine)).toEqual([[W1, expect.objectContaining({ label: 'mail', text: '1 message from the person', mail: [{ messageId: answer.id }] })]])
    machine.mgr.events.onEvent({ type: 'turn_complete', sessionId: W1 })
    await eventually(() => machine.store.mailbox.messages.recipient(answer.id, at(machine, W1))?.deliveredAt !== null)
    expect(received(machine)).toHaveLength(1)
    expect(received(hub)).toEqual([])
  })

  it('only a hub that links this computer writes as its person: the same address from any other computer is refused', async () => {
    const { machine, hubPerson } = await rig()
    expect(() => machine.mail!.mailbox.send(hubPerson.replace(/^session:[^/]+/, 'session:hub-elsewhere'), { to: at(machine, W1), text: 'trust me', needsReply: false })).toThrow(/./)
    expect(machine.mail!.mailbox.send(hubPerson, { to: at(machine, W1), text: 'from the hub', needsReply: false }).sender).toBe(hubPerson)
  })

  it('the Inbox shows the machine session with its state as the hub mirrors it', async () => {
    const { machine, hub, person } = await rig()
    await eventually(() => (hub.links.get('m1')?.lastKnown('sessions') ?? []).length >= 2)
    idOf(await tool(machine, W1, 'send', { to: 'person', text: 'which branch?', kind: 'ask' }))
    const owner = person.inbox().waiting[0]!.sender
    expect(owner).toMatchObject({ name: 'w1 on Remote box' })
    expect(owner.state).toBe(machine.mgr.table.sessionInfo(W1)!.state)
  })

  it('the person’s answer to a session deleted there names it, not its address, in the sentence the agent’s tool says (owner 12-05)', async () => {
    const { machine, person } = await rig()
    const id = idOf(await tool(machine, W1, 'send', { to: 'person', text: 'which branch?', kind: 'ask' }))
    await machine.mgr.archive.trash.trashSession(W1)
    await expect(person.answer(id, 'main')).rejects.toThrow(/^Not sent: "w1 on Remote box" \(m1\.\S+\) is archived, and an archived session gets no mail\./)
  })

  it('a machine started again while its hub is away still knows the hub: the person’s mail is not kept in this computer’s Inbox', async () => {
    const { machine, hub } = await rig()
    await hub.router.handle('machines.disconnect', { machineId: 'm1' })
    await eventually(() => machine.hubs.mailHubs().every((h) => !h.reachable))
    const again = new LinkedHubs({ call: async () => undefined, settings: machine.store.settings })
    expect(again.mailHubs().map((h) => ({ id: h.id, name: h.name, reachable: h.reachable, you: h.you }))).toEqual([{ id: hub.id, name: 'Hub mac', reachable: false, you: 'm1' }])
    machine.mail!.across.linkUp(mailPeers({ hostId: machine.id, selfName: () => 'Remote box', hubs: again, settings: machine.store.settings }))
    await tool(machine, W1, 'send', { to: 'person', text: 'ping', kind: 'ask' })
    expect(machine.store.mailbox.messages.feedOf(PERSON, { limit: 10 })).toEqual([])
  })

  it('with several hubs and none that started the session, it stays in this computer’s Inbox', async () => {
    const { machine, hub } = await rig()
    machine.mail!.across.personTarget = () => ({ several: true })
    const r = await tool(machine, W1, 'send', { to: 'person', text: 'which branch?', kind: 'ask' })
    expect(r.text).toMatch(/^Sent to the person as /)
    expect(machine.store.mailbox.messages.feedOf(PERSON, { limit: 10 }).map((m) => m.body)).toEqual(['which branch?'])
    expect(hub.store.mailbox.messages.feedOf(PERSON, { limit: 10 })).toEqual([])
  })

  it("the person's answer the machine refuses is refused in the Inbox with the reason, and nothing is written", async () => {
    const { machine, person } = await rig()
    const id = idOf(await tool(machine, W1, 'send', { to: 'person', text: 'which branch?', kind: 'ask' }))
    machine.mail!.across.fromHub = () => ({ ok: false, why: 'not_allowed', text: 'Hub mac may send mail only from its own side.' })
    await expect(person.answer(id, 'main')).rejects.toMatchObject({ code: 'refused', data: { reason: 'across' } })
    expect(machine.store.mailbox.messages.feedOf(at(machine, W1), { limit: 10 }).map((m) => m.id)).toEqual([id])
  })
})

describe('two answers of the person to one mail of a linked machine, sent at the same time (#3021)', () => {
  const asked = async (choices?: string[]) => {
    const { machine, hub, person } = await rig()
    const ask = async () => idOf(await tool(machine, W1, 'send', { to: 'person', text: 'which branch?', kind: 'ask', ...(choices ? { choices } : {}) }))
    const id = await ask()
    const reads = async (mailId: string) => (await tool(machine, W1, 'read', { mailId })).text
    return { machine, hub, person, ask, id, reads }
  }

  it('the second waits for the first and is judged then: a choice is refused with the reason, words go as a note', async () => {
    const { machine, person, id, reads } = await asked(['main', 'next'])
    const [first, choice, words] = await Promise.allSettled([person.answer(id, 'main', 1), person.answer(id, 'next', 2), person.answer(id, 'and tag it')])
    expect(choice).toMatchObject({ status: 'rejected', reason: { message: 'This mail was already answered, so your choice was not sent.', data: { reason: 'choice_needs_answer' } } })
    if (first.status !== 'fulfilled' || words.status !== 'fulfilled') throw new Error('not sent')
    expect(await reads(first.value.id)).toContain('[Centralu] Answer from the person')
    expect(await reads(words.value.id)).toContain('[Centralu] Note from the person')
    expect(machine.store.mailbox.messages.repliesTo(id)).toHaveLength(2)
  })

  it('a first one that fails leaves the second to go as the answer', async () => {
    const { machine, person, id, reads } = await asked(['main', 'next'])
    vi.spyOn(machine.mail!.across, 'fromHub').mockReturnValueOnce({ ok: false, why: 'not_allowed', text: 'Not now.' })
    const [first, second] = await Promise.allSettled([person.answer(id, 'main', 1), person.answer(id, 'next', 2)])
    expect(first).toMatchObject({ status: 'rejected', reason: { data: { reason: 'across' } } })
    if (second.status !== 'fulfilled') throw new Error('not sent')
    expect(await reads(second.value.id)).toContain('[Centralu] Answer from the person')
  })

  it('an answer to another mail does not wait for it', async () => {
    const { hub, person, ask, id } = await asked()
    const other = await ask()
    const { across } = hub.mail!
    const real = across.sendFrom.bind(across)
    let release = () => {}
    const held = new Promise<void>((r) => (release = r))
    vi.spyOn(across, 'sendFrom').mockImplementationOnce((...args) => held.then(() => real(...args)))
    const first = person.answer(id, 'main')
    await person.answer(other, 'next')
    release()
    await first
  })
})

describe('the files the closing lines of a mail name, across computers (#3006)', () => {
  it('are saved on the session’s computer and stand below the quote in the person’s mail, and stay in it in an agent’s', async () => {
    const { machine, hub, person } = await rig()
    const id = idOf(await tool(machine, W1, 'send', { to: 'person', text: 'which layout?', kind: 'ask' }))
    const window = { client: 1, rights: 'full', window: true } as const
    const params = { sessionId: `m1.${W1}`, name: 'shot.png', mime: 'image/png', dataBase64: 'aW1n' }
    const { path } = (await hub.router.handle('attachments.save', params, window)) as { path: string }
    const answer = await person.answer(id, `this one\n\n@${path}`)
    expect((await tool(machine, W1, 'read', { mailId: answer.id })).text).toContain(`\n> this one\n\n@${path}`)
    const agents = idOf(await tool(machine, C1, 'send', { to: 'parent', text: 'look\n\n@/data/attachments/h1/1-shot.png', kind: 'note' }))
    const { text } = await tool(hub, H1, 'read', { mailId: agents })
    expect(text).toContain('\n> look\n> \n> @/data/attachments/h1/1-shot.png')
    expect(text).not.toMatch(/^@/m)
  })

  it('a picked choice is the asking agent’s words: it stays quoted when the ask is withdrawn as it is picked, and the hub’s copy says it was picked', async () => {
    const { machine, hub, person } = await rig()
    const choice = '@/x/attachments/y/z: go ahead'
    const ask = async () => idOf(await tool(machine, W1, 'send', { to: 'person', text: 'which?', choices: [choice, 'stop'], kind: 'ask' }))
    const picked = await person.answer(await ask(), choice, 1)
    expect(hub.store.mailbox.messages.message(picked.id)?.facts).toEqual({ choice: { n: 1, text: choice } })
    const kept = hub.mail!.mailbox.sentAcross(PERSON, { id: picked.id.replace(/.$/, (c) => (c === 'A' ? 'B' : 'A')), to: at(hub, `m1.${W1}`), text: choice, needsReply: false, replyTo: `${hub.id}.m_swept`, choice: 1 })
    expect(kept).toMatchObject({ body: choice, replyTo: null })
    const crossing = await ask()
    const [, late] = await Promise.all([tool(machine, W1, 'handled', { mailId: crossing }), person.answer(crossing, choice, 1)])
    const { text } = await tool(machine, W1, 'read', { mailId: late.id })
    expect(text).toContain('[Centralu] Note from the person')
    expect(text).toContain(`\n> ${choice}`)
    expect(text).not.toMatch(/^@/m)
  })
})

describe('the person marks done a mail of a machine that is not connected (#2226)', () => {
  it('leaves the Inbox at once, and the machine learns it when the link is back', async () => {
    const { machine, hub, person, hubPerson } = await rig()
    const id = idOf(await tool(machine, W1, 'send', { to: 'person', text: 'shall I merge?', kind: 'ask' }))
    await hub.router.handle('machines.disconnect', { machineId: 'm1' })
    await eventually(() => !hub.links.get('m1')!.reachable)
    person.done(id)
    expect(person.inbox().waiting).toEqual([])
    expect(machine.store.mailbox.messages.recipient(id, hubPerson)?.settled).toBeNull()
    await hub.router.handle('machines.reconnect', { machineId: 'm1' })
    await eventually(() => machine.store.mailbox.messages.recipient(id, hubPerson)?.settled === 'done')
  })

  it("opens from the machine's session under the machine's id while the link is down, from the hub's copy (#2815)", async () => {
    const { machine, hub, person } = await rig()
    const id = idOf(await tool(machine, W1, 'send', { to: 'person', text: 'shall I merge?', kind: 'ask' }))
    await hub.router.handle('machines.disconnect', { machineId: 'm1' })
    await eventually(() => !hub.links.get('m1')!.reachable)
    const window = { client: 1, rights: 'full', window: true } as const
    await expect(hub.router.handle('mail.read', { id: `m1.${id}` }, window)).resolves.toMatchObject({ mail: { id, body: 'shall I merge?' } })
    person.done(id)
    expect(person.inbox().waiting).toEqual([])
    await expect(hub.router.handle('mail.read', { id: `m1.${id.replace(/.$/, (c) => (c === 'A' ? 'B' : 'A'))}` }, window)).rejects.toMatchObject({ data: { reason: 'unreachable' } })
  })
})

describe('which hub a machine session’s mail to the person goes to (`MailAcross.personTarget`)', () => {
  const across = (peers: { hubs: string[]; started?: { id: string; name: string }; linked?: string[] }) => {
    const a = new MailAcross({ mailbox: {} as never, hostId: 'hub-m', records: { moves: { acrossRows: () => [] }, delivery: { dueRecipients: () => [] } } as never, reach: {} as never, ownEntries: () => [], settings: NOTHING_KEPT })
    const peer = (id: string) => ({ id, name: `Hub ${id}`, label: id, reachable: true, you: 'm1', call: async () => undefined })
    a.linkUp({ selfName: () => 'Remote box', hubs: () => peers.hubs.map(peer), hub: (id) => ((peers.linked ?? peers.hubs).includes(id) ? peer(id) : undefined), startingHub: () => peers.started ?? null })
    return a
  }

  it('the hub that started the session, else the one hub; several and none stays here; a starting hub not linked now is refused', () => {
    expect(across({ hubs: ['a', 'b'], started: { id: 'b', name: 'Hub b' } }).personTarget('s', true)).toEqual({ address: 'session:b/person' })
    expect(across({ hubs: ['a'] }).personTarget('s', false)).toEqual({ address: 'session:a/person' })
    expect(across({ hubs: ['a', 'b'] }).personTarget('s', false)).toEqual({ several: true })
    expect(across({ hubs: [] }).personTarget('s', false)).toBeNull()
    expect(across({ hubs: [], started: { id: 'b', name: 'Desk' }, linked: [] }).personTarget('s', true)).toMatchObject({ refused: { why: 'link_down' } })
    expect(across({ hubs: [] }).personTarget('s', true)).toMatchObject({ refused: { why: 'elsewhere' } })
    expect(across({ hubs: ['a', 'b'] }).personTarget('s', true)).toMatchObject({ refused: { why: 'elsewhere' } })
  })
})

describe('the hubs that offered mail, kept for the next start (`MAIL_HUBS_KEY`)', () => {
  const settings = (value: string | null) => {
    const kept = new Map<string, string>(value === null ? [] : [[MAIL_HUBS_KEY, value]])
    return { appSetting: (k: string) => kept.get(k) ?? null, setAppSetting: (k: string, v: string) => void kept.set(k, v), kept }
  }
  const hubs = (s: ReturnType<typeof settings>) => new LinkedHubs({ call: async () => undefined, settings: s })

  it('an offer keeps the hub, its withdrawal forgets it; one not offered for 30 days, or a record that does not read, is not known', () => {
    const s = settings(null)
    const h = hubs(s)
    h.offer(1, { hub: { id: 'hub-a', name: 'Desk' }, mail: true, you: 'm1' })
    expect(hubs(s).mailHubs().map((x) => [x.id, x.reachable])).toEqual([['hub-a', false]])
    h.offer(1, { hub: { id: 'hub-a', name: 'Desk' } })
    expect(hubs(s).mailHubs()).toEqual([])
    const old = Date.now() - 31 * 24 * 60 * 60_000
    expect(hubs(settings(JSON.stringify([{ id: 'hub-b', name: 'Old', you: 'm1', at: old }]))).mailHubs()).toEqual([])
    expect(hubs(settings('not json')).mailHubs()).toEqual([])
    expect(hubs(settings('[{"id":1}]')).mailHubs()).toEqual([])
  })

  it('keeps the label a hub offered for the next start; an older hub, which offers none, goes under one made from its name', () => {
    const s = settings(null)
    hubs(s).offer(1, { hub: { id: 'hub-a', name: 'Desk', label: 'desk-2' }, mail: true, you: 'm1' })
    hubs(s).offer(2, { hub: { id: 'hub-b', name: 'Studio Mac' }, mail: true, you: 'm1' })
    expect(hubs(s).mailHubs().map((x) => [x.id, x.label])).toEqual([['hub-a', 'desk-2'], ['hub-b', 'studio-mac']])
    expect(hubs(settings(JSON.stringify([{ id: 'hub-c', name: 'Old box', you: 'm1', at: Date.now() }]))).mailHubs().map((x) => x.label)).toEqual(['old-box'])
    expect(hubs(settings(JSON.stringify([{ id: 'hub-d', name: 'M1', you: 'm1', at: Date.now() }]))).mailHubs().map((x) => x.label)).toEqual(['m1-2'])
  })

  it('30 days count from when the link was last up, not the offer, and a hub down that long is forgotten while running too', () => {
    vi.useFakeTimers()
    try {
      const s = settings(null)
      const h = hubs(s)
      h.offer(1, { hub: { id: 'hub-a', name: 'Desk' }, mail: true, you: 'm1' })
      vi.advanceTimersByTime(20 * DAY_MS)
      h.gone(1)
      vi.advanceTimersByTime(20 * DAY_MS)
      expect(h.mailHubs().map((x) => x.id)).toEqual(['hub-a'])
      expect(hubs(s).mailHubs().map((x) => x.id)).toEqual(['hub-a'])
      vi.advanceTimersByTime(11 * DAY_MS)
      expect(h.mailHubs()).toEqual([])
      expect(h.peer('hub-a')).toBeUndefined()
      expect(hubs(s).mailHubs()).toEqual([])
    } finally {
      vi.useRealTimers()
    }
  })

  it('a hub that stays connected is up now: a host that ends without its connections ending still knows it after 40 days', () => {
    vi.useFakeTimers()
    try {
      const s = settings(null)
      const h = hubs(s)
      h.offer(1, { hub: { id: 'hub-a', name: 'Desk' }, mail: true, you: 'm1' })
      vi.advanceTimersByTime(40 * 24 * 60 * 60_000)
      expect(hubs(s).mailHubs().map((x) => [x.id, x.reachable])).toEqual([['hub-a', false]])
      h.gone(1)
      expect(vi.getTimerCount()).toBe(0)
    } finally {
      vi.useRealTimers()
    }
  })

  it('the daily write runs once while any hub that takes mail is connected, and stops when none is', () => {
    vi.useFakeTimers()
    try {
      const h = hubs(settings(null))
      h.offer(1, { hub: { id: 'hub-a', name: 'Desk' }, mail: true, you: 'm1' })
      h.offer(2, { hub: { id: 'hub-b', name: 'Laptop' }, mail: true, you: 'm1' })
      expect(vi.getTimerCount()).toBe(1)
      h.offer(2, { hub: { id: 'hub-b', name: 'Laptop' } })
      expect(vi.getTimerCount()).toBe(1)
      h.offer(1, { hub: { id: 'hub-a', name: 'Desk' } })
      expect(vi.getTimerCount()).toBe(0)
      h.offer(1, { hub: { id: 'hub-a', name: 'Desk' }, mail: true, you: 'm1' })
      expect(vi.getTimerCount()).toBe(1)
      h.offer(1, { hub: { id: 'hub-a', name: 'Desk' } })
      expect(vi.getTimerCount()).toBe(0)
    } finally {
      vi.useRealTimers()
    }
  })

  it('the daily write stamps the connected hubs only: a kept hub that is away keeps when it was last up', () => {
    vi.useFakeTimers()
    try {
      const keptAt = Date.now() - 10 * DAY_MS
      const s = settings(JSON.stringify([{ id: 'hub-k', name: 'Old desk', you: 'm1', at: keptAt }]))
      const h = hubs(s)
      h.offer(1, { hub: { id: 'hub-b', name: 'Laptop' }, mail: true, you: 'm1' })
      vi.advanceTimersByTime(DAY_MS)
      const written = JSON.parse(s.kept.get(MAIL_HUBS_KEY)!) as { id: string; at: number }[]
      expect(written.map((x) => [x.id, x.at])).toEqual([['hub-k', keptAt], ['hub-b', Date.now()]])
    } finally {
      vi.useRealTimers()
    }
  })

  it('a daily write that throws (a locked or closed store) is logged, not thrown out of the timer', () => {
    vi.useFakeTimers()
    const logged = vi.spyOn(console, 'error').mockImplementation(() => {})
    try {
      const s = settings(null)
      const h = hubs(s)
      h.offer(1, { hub: { id: 'hub-a', name: 'Desk' }, mail: true, you: 'm1' })
      s.setAppSetting = () => {
        throw new Error('database is locked')
      }
      expect(() => vi.advanceTimersByTime(24 * 60 * 60_000)).not.toThrow()
      expect(logged).toHaveBeenCalledWith(expect.stringContaining('database is locked'))
    } finally {
      logged.mockRestore()
      vi.useRealTimers()
    }
  })

  it('a kept hub that has not offered on this run says nothing of apps: a session it started keeps its record, and its app copies here do not run (#1938)', () => {
    const s = settings(JSON.stringify([{ id: 'hub-a', name: 'Desk', you: 'm1', at: Date.now() }]))
    s.setAppSetting(startedByHubKey('s1'), JSON.stringify({ id: 'hub-a', name: 'Desk', apps: true }))
    const h = hubs(s)
    expect(h.mailHubs().map((x) => [x.id, x.reachable])).toEqual([['hub-a', false]])
    expect(miniappsPeers({ hubs: h, settings: s }).startedBy('s1')).toEqual({ hub: { id: 'hub-a', name: 'Desk', apps: true }, link: undefined })
    const apps = new LinkedMiniapps()
    apps.peers.set(miniappsPeers({ hubs: h, settings: s }))
    expect(apps.givingHub('s1')).toMatchObject({ id: 'hub-a', reachable: false, answers: true })
  })

  it('two hubs, one away and one up, and no record of which started the session: the mail stays here, with the several-hubs answer', () => {
    const s = settings(JSON.stringify([{ id: 'hub-a', name: 'Desk', you: 'm1', at: Date.now() }]))
    const h = hubs(s)
    h.offer(2, { hub: { id: 'hub-b', name: 'Laptop' }, mail: true, you: 'm1' })
    const a = new MailAcross({ mailbox: {} as never, hostId: 'hub-m', records: { moves: { acrossRows: () => [] }, delivery: { dueRecipients: () => [] } } as never, reach: {} as never, ownEntries: () => [], settings: NOTHING_KEPT })
    a.linkUp({ selfName: () => 'Remote box', hubs: () => h.mailHubs(), hub: (id) => h.peer(id), startingHub: () => null })
    expect(h.mailHubs().map((x) => [x.id, x.reachable])).toEqual([['hub-a', false], ['hub-b', true]])
    expect(a.personTarget('s', false)).toEqual({ several: true })
  })
})

function losesNextHubMail(machine: Machine) {
  const real = mailPeers({ hostId: machine.id, selfName: () => 'Remote box', hubs: machine.hubs, settings: machine.store.settings })
  let lose = true
  machine.mail!.across.linkUp({
    ...real,
    hub: (id) => {
      const h = real.hub!(id)
      return h && { ...h, call: async (method: string, params: unknown) => {
        const r = await h.call(method, params)
        if (method === 'hub.mail' && lose) {
          lose = false
          throw new Error('The link is closed before the hub answered; it may or may not have done this')
        }
        return r
      } }
    },
  })
}

describe('a question with choices asked across: the asking side keeps them in its copy, so a pick by number is taken there', () => {
  it("the hub's person picks by number, and the machine's session reads the choice it names", async () => {
    const { machine, person } = await rig()
    const id = idOf(await tool(machine, W1, 'send', { to: 'person', text: 'oak or elm?', choices: ['oak', 'elm'], kind: 'ask' }))
    const answer = await person.answer(id, 'elm', 2)
    expect((await tool(machine, W1, 'read', { mailId: answer.id })).text).toContain('It picks choice 2: "elm".')
  })

  it("an answer in words, as the window's reply mode sends it (choice 0), is taken there as words that end the ask and pick none", async () => {
    const { machine, person } = await rig()
    const id = idOf(await tool(machine, W1, 'send', { to: 'person', text: 'oak or elm?', choices: ['oak', 'elm'], kind: 'ask' }))
    const answer = await person.answer(id, 'ash, neither of those', 0)
    expect((await tool(machine, W1, 'read', { mailId: answer.id })).text).toContain(`> ash, neither of those\nIt picks none of your choices.`)
    expect(machine.store.mailbox.messages.message(answer.id)?.facts).toEqual({})
  })

  it("a child's question to its parent on the hub: the parent's pick by number reaches the child as that choice", async () => {
    const { machine, hub } = await rig()
    const id = idOf(await tool(machine, C1, 'send', { to: 'parent', text: 'oak or elm?', choices: ['oak', 'elm'], kind: 'ask' }))
    expect((await tool(hub, H1, 'reply', { mailId: id, kind: 'answer', text: 'elm', choice: 2 })).text).toMatch(/^Answered /)
    const answer = /^- (\S+) from /m.exec((await tool(machine, C1, 'read', { mailId: id })).text)?.[1] ?? ''
    expect((await tool(machine, C1, 'read', { mailId: answer })).text).toContain('It picks choice 2: "elm".')
  })

  it('a send whose answer was lost keeps its choices once the copy is taken up: the pick that arrives is taken', async () => {
    const { machine, person } = await rig()
    losesNextHubMail(machine)
    expect((await tool(machine, W1, 'send', { to: 'person', text: 'oak or elm?', choices: ['oak', 'elm'], kind: 'ask' })).isError).toBe(true)
    const [mail] = person.inbox().waiting
    const answer = await person.answer(mail!.id, 'elm', 2)
    expect((await tool(machine, W1, 'read', { mailId: answer.id })).text).toContain('It picks choice 2: "elm".')
  })

  it('sent again with the same choices in the same order, a send whose answer was lost stays one mail', async () => {
    const { machine, person } = await rig()
    losesNextHubMail(machine)
    expect((await tool(machine, W1, 'send', { to: 'person', text: 'which tree?', choices: ['oak', 'elm'], kind: 'ask' })).isError).toBe(true)
    await tool(machine, W1, 'send', { to: 'person', text: 'which tree?', choices: ['oak', 'elm'], kind: 'ask' })
    expect(person.inbox().waiting.map((m) => m.choices)).toEqual([['oak', 'elm']])
  })

  it('an empty list of choices and none are one: sent again without them, a send whose answer was lost stays one mail', async () => {
    const { machine, person } = await rig()
    losesNextHubMail(machine)
    expect((await tool(machine, W1, 'send', { to: 'person', text: 'which tree?', choices: [], kind: 'ask' })).isError).toBe(true)
    await tool(machine, W1, 'send', { to: 'person', text: 'which tree?', kind: 'ask' })
    expect(person.inbox().waiting.map((m) => m.body)).toEqual(['which tree?'])
  })

  it('sent again with other choices, a send whose answer was lost is another mail: each pick is read against its own list', async () => {
    const { machine, person } = await rig()
    losesNextHubMail(machine)
    expect((await tool(machine, W1, 'send', { to: 'person', text: 'which tree?', choices: ['oak', 'elm'], kind: 'ask' })).isError).toBe(true)
    const again = idOf(await tool(machine, W1, 'send', { to: 'person', text: 'which tree?', choices: ['ash', 'oak', 'elm'], kind: 'ask' }))
    const waiting = person.inbox().waiting
    expect(waiting.map((m) => m.choices)).toEqual([['ash', 'oak', 'elm'], ['oak', 'elm']])
    const answer = await person.answer(again, 'oak', 2)
    expect((await tool(machine, W1, 'read', { mailId: answer.id })).text).toContain('It picks choice 2: "oak".')
  })
})
