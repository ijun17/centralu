import { afterEach, expect, it, vi } from 'vitest'
import { Store } from '../dev-services/store.js'
import { MINUTE_MS } from '../kernel/time-constants.js'
import { parseAddress, sessionAddress } from '../kernel/address.js'
import { settle } from './delivery.test-helpers.js'
import { HOST, NOW, hostWorld } from './host-mail.test-helpers.js'

const SEEDS = [3, 5, 14, 45, 130, 141, 171]
const ROUNDS = 4
const STEPS = 14
const SESSIONS = ['s1', 's2', 's3', 's4', 's5', 's6']
const EXTRA = Object.fromEntries(SESSIONS.map((s) => [s, { name: s, projectId: 'p1' }]))
const HOST_IDS = { hub: HOST, m1: 'hub-11111111', m2: 'hub-22222222' }
const NEWS = new Set(['host.mailRows', 'host.mailMove', 'hub.mailRows'])

type Name = keyof typeof HOST_IDS
type Machine = Exclude<Name, 'hub'>
type Host = { name: Name; id: string; store: Store; world: ReturnType<typeof hostWorld>; runs: boolean }
type Link = { up: boolean; held: { go: () => void; cut: (e: Error) => void }[] }
type Ask = { n: number; id: string; from: Name; to: Name }

const NAMES: readonly Name[] = ['hub', 'm1', 'm2']
const MACHINES: readonly Machine[] = ['m1', 'm2']

const hosts = new Set<Host>()
afterEach(() => {
  for (const h of hosts) h.world.stop()
  hosts.clear()
  vi.restoreAllMocks()
})

function randomOf(seed: number) {
  let s = seed
  const next = () => {
    s = (s + 0x6d2b79f5) | 0
    let t = Math.imul(s ^ (s >>> 15), 1 | s)
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
  return { chance: (p: number) => next() < p, pick: <T>(from: readonly T[]): T => from[Math.floor(next() * from.length)]! }
}

const asWire = (x: unknown) => JSON.parse(JSON.stringify(x ?? null))
const addressed = (from: Name, to: Name, session: string) => (from === to ? sessionAddress(HOST_IDS[to], session) : sessionAddress(HOST, to === 'hub' ? session : `${to}.${session}`))

function shown(host: Name, address: string): string {
  const p = parseAddress(address)
  if (p?.kind !== 'session') return address
  if (p.host === HOST) return p.sessionId.includes('.') ? p.sessionId : `hub.${p.sessionId}`
  return `${host}.${p.sessionId}`
}

function threeHosts(seed: number) {
  const { chance, pick } = randomOf(seed)
  const clock = { t: NOW }
  const links: Record<Machine, Link> = { m1: { up: true, held: [] }, m2: { up: true, held: [] } }
  const at = {} as Record<Name, Host>
  const asks: Ask[] = []
  let rough = false
  let calls = 0

  const over = async (from: Host, machine: Machine, method: string, params: unknown, run: (params: never) => unknown) => {
    const link = links[machine]
    calls++
    const how = rough && NEWS.has(method) ? pick(['goes', 'goes', 'fails', 'its answer is lost', 'hangs']) : 'goes'
    if (how === 'fails') throw new Error('The call failed')
    if (how === 'hangs') await new Promise<void>((go, cut) => link.held.push({ go, cut }))
    if (!link.up || !from.runs) throw new Error('The link is closed')
    const answer = asWire(await run(asWire(params) as never))
    if (how === 'its answer is lost') throw new Error('The call was not answered in time')
    return answer
  }

  const hubPeers = (hub: Host) => {
    const machine = (id: string) => {
      const name = MACHINES.find((m) => m === id)
      if (!name) return undefined
      const across = () => at[name].world.across
      const self = { id: HOST, name: 'Hub' }
      return {
        id, name: id, mail: true, reachable: hub.runs && links[name].up,
        call: (method: string, params: unknown) =>
          over(hub, name, method, params, (p) => (method === 'host.mail' ? across().fromHub(self, p) : method === 'host.mailMove' ? across().moveFromHub(self, p) : across().rows((p as { rows: [] }).rows, { hub: HOST }))),
      }
    }
    return { selfName: () => 'Hub', machine, machineIds: () => [...MACHINES], machineSessionIds: () => MACHINES.flatMap((m) => SESSIONS.map((s) => `${m}.${s}`)) }
  }
  const machinePeers = (host: Host, name: Machine) => {
    const across = () => at.hub.world.across
    const hub = () => ({
      id: HOST, name: 'Hub', label: 'hub', you: name, reachable: host.runs && links[name].up,
      call: (method: string, params: unknown) =>
        over(host, name, method, params, (p) => (method === 'hub.mail' ? across().fromMachine({ id: name, name }, p) : across().rows((p as { rows: [] }).rows, { machine: name }))),
    })
    return { selfName: () => name, hub: (id: string) => (id === HOST ? hub() : undefined), hubs: () => [hub()] }
  }

  const cut = (link: Link) => link.held.splice(0).forEach((h) => h.cut(new Error('The link is closed')))
  const meet = () => NAMES.forEach((n) => at[n].world.across.changed())
  const start = (name: Name, store: Store) => {
    const host: Host = { name, id: HOST_IDS[name], store, world: hostWorld({ hostId: HOST_IDS[name], store, clock, extra: EXTRA }), runs: true }
    at[name] = host
    hosts.add(host)
    host.world.across.linkUp(name === 'hub' ? hubPeers(host) : machinePeers(host, name))
    host.world.afterReady()
  }
  const restart = (name: Name) => {
    at[name].runs = false
    at[name].world.stop()
    MACHINES.filter((m) => name === 'hub' || m === name).forEach((m) => cut(links[m]))
    start(name, at[name].store)
    meet()
  }
  const turnLink = (machine: Machine, up: boolean) => {
    links[machine].up = up
    if (up) meet()
    else cut(links[machine])
  }
  const quiet = async () => {
    for (let same = 0, seen = calls; same < 3; same = seen === calls ? same + 1 : 0) {
      seen = calls
      await settle()
    }
  }
  const sweep = async (name: Name) => {
    await at[name].world.advance(MINUTE_MS)
    await quiet()
  }

  const copy = (host: Name, id: string) => {
    const { messages } = at[host].store.mailbox
    const [row] = messages.recipients(id)
    return { sender: messages.message(id)?.sender ?? '', recipient: row?.recipient ?? '', open: row?.settled === null }
  }
  const saidBy = (host: Name, a: Ask) => {
    const c = copy(host, a.id)
    return c.open ? `open, from ${shown(host, c.sender)} to ${shown(host, c.recipient)}` : 'settled'
  }
  const openAsks = () => asks.filter((a) => copy(a.from, a.id).open && copy(a.to, a.id).open)
  const answer = async (a: Ask) => {
    const { sender, recipient } = copy(a.to, a.id)
    return at[a.to].world.across.sendFrom(recipient, { to: sender, text: `answer ${a.n}`, needsReply: false, replyTo: a.id, ends: true })
  }

  const acts: [number, () => string | Promise<string>][] = [
    [6, async () => {
      const from = pick(NAMES)
      const to = pick(NAMES.filter((n) => n !== from))
      const [sender, recipient] = [pick(SESSIONS.slice(0, 3)), pick(SESSIONS.slice(0, 3))]
      const n = asks.length + 1
      const sent = await at[from].world.across.send(sender, { to: addressed(from, to, recipient), text: `ask ${n}`, needsReply: true })
      if (sent.ok) asks.push({ n, id: sent.messageId, from, to })
      return `${from}.${sender} asks ${to}.${recipient}: ${sent.ok ? `ask ${n}` : sent.why}`
    }],
    [8, () => {
      const host = pick(['hub', 'hub', ...MACHINES] as const)
      const busy = openAsks().flatMap((a) => [copy(host, a.id).sender, copy(host, a.id).recipient]).flatMap((address) => SESSIONS.slice(0, -1).filter((s) => shown(host, address) === `${host}.${s}`))
      if (busy.length === 0) return `nobody on ${host} has work to hand over`
      const from = pick(busy)
      const to = pick(SESSIONS.slice(SESSIONS.indexOf(from) + 1))
      at[host].world.hooks.handOver?.(from, to, 'all', host === 'hub' ? MACHINES.flatMap((m) => SESSIONS.map((s) => `${m}.${s}`)) : [])
      return `${host}.${from} hands over to ${host}.${to}`
    }],
    [3, async () => {
      const open = openAsks()
      if (open.length === 0) return 'nothing to settle'
      const a = pick(open)
      const how = pick(['answers', 'marks handled', 'withdraws'])
      if (how === 'answers') await answer(a)
      else {
        const host = how === 'withdraws' ? a.from : a.to
        const c = copy(host, a.id)
        at[host].world.mailbox.handled(how === 'withdraws' ? c.sender : c.recipient, a.id)
      }
      return `ask ${a.n}: ${how}`
    }],
    [1, () => {
      const m = pick(MACHINES)
      turnLink(m, !links[m].up)
      return `the link to ${m} goes ${links[m].up ? 'up' : 'down'}`
    }],
    [2, () => {
      const name = pick(['hub', 'hub', ...MACHINES] as const)
      restart(name)
      return `${name} starts again`
    }],
    [2, async () => {
      const name = pick(NAMES)
      await sweep(name)
      return `a minute on ${name}`
    }],
    [2, () => {
      const name = pick(NAMES)
      const { behaviour } = at[name].world
      behaviour.fail = behaviour.fail ? null : new Error('The tool refused it')
      return `the tools on ${name} ${behaviour.fail ? 'refuse what they are given' : 'take it again'}`
    }],
    [1, () => {
      MACHINES.forEach((m) => links[m].held.splice(0).forEach((h) => h.go()))
      return 'what hangs goes on'
    }],
  ]
  const act = acts.flatMap(([times, fn]) => Array<typeof fn>(times).fill(fn))

  const step = async () => {
    clock.t++
    rough = chance(0.8)
    const did = await pick(act)()
    if (chance(0.7)) await quiet()
    return `${did}${rough ? ' (calls may fail)' : ''}`
  }
  const mend = async () => {
    rough = false
    for (const name of NAMES) at[name].world.behaviour.fail = null
    MACHINES.forEach((m) => links[m].held.splice(0).forEach((h) => h.go()))
    MACHINES.filter((m) => !links[m].up).forEach((m) => turnLink(m, true))
    await quiet()
    for (const name of NAMES) await sweep(name)
  }
  const undelivered = (n: Name) => at[n].store.mailbox.delivery.dueRecipients().filter((address) => shown(n, address).startsWith(`${n}.`))
  const wrong = () => [
    ...NAMES.flatMap((n) => undelivered(n).map((address) => `${shown(n, address)} was not given its mail`)),
    ...asks.flatMap((a) => {
      const [there, here] = [saidBy(a.from, a), saidBy(a.to, a)]
      return there === here ? [] : [`ask ${a.n}: ${a.from} says ${there}; ${a.to} says ${here}`]
    }),
    ...NAMES.flatMap((n) => (at[n].store.settings.appSetting('mail.onwardRows') === null ? [] : [`${n} still keeps news to tell`])),
  ]
  const restless = async () => {
    const before = calls
    const reads = NAMES.map((n) => vi.spyOn(at[n].store.mailbox.moves, 'acrossRows'))
    for (const name of NAMES) await sweep(name)
    return calls === before && reads.every((r) => r.mock.calls.length === 0) ? [] : ['a quiet minute still tells or compares something']
  }
  const refusedAnswers = async () => {
    const refused: string[] = []
    for (const a of openAsks()) {
      const r = await answer(a)
      if (!r.ok) refused.push(`ask ${a.n}: the answer of its holder is refused (${r.why})`)
    }
    await quiet()
    return refused
  }

  for (const name of NAMES) start(name, new Store())
  return { step, mend, wrong, restless, refusedAnswers }
}

it.each(SEEDS)('three linked hosts agree on every ask once all calls go through again, whatever happened before: seed %i', async (seed) => {
  vi.spyOn(console, 'error').mockImplementation(() => {})
  const w = threeHosts(seed)
  const done: string[] = []
  const agree = async (when: string, faults: readonly string[]) => expect(faults, `seed ${seed}, ${when}, after:\n${done.join('\n')}`).toEqual([])
  for (let round = 1; round <= ROUNDS; round++) {
    for (let i = 0; i < STEPS; i++) done.push(`${done.length + 1}. ${await w.step()}`)
    await w.mend()
    await agree(`step ${done.length}`, w.wrong())
    await agree(`a quiet minute after step ${done.length}`, await w.restless())
  }
  await agree('answers at the end', [...(await w.refusedAnswers()), ...w.wrong()])
})
