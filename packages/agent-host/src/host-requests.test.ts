import { describe, expect, it } from 'vitest'
import { HostRequest as HostRequestSchema, type HostRequest, type NormalizedEvent, type TrashedSession } from '@cc/protocol'
import { HostRequests, quotedName, type HostRequestsDeps } from './host-requests.js'
import { effectOf } from './host-request-targets.js'
import { DevTabs } from './transport/dev-tabs.js'
import { wire as wireArchive, type ArchiveDeps } from './sessions/archive/index.js'
import { ARCHIVE_TEXTS } from './tools/centralu/archive.js'
import { HOUSEKEEPING_TEXTS } from './tools/centralu/texts.js'
import { noModules, noSiblings } from './sessions/other-modules.test-helpers.js'
import { eventually, quietFor } from '../../../tooling/test-timing.js'

const ARCHIVE = wireArchive({ host: { archiveTexts: ARCHIVE_TEXTS } as unknown as ArchiveDeps['host'], own: noSiblings, modules: noModules, housekeepingTexts: HOUSEKEEPING_TEXTS })

const row = (id: string, name: string, extra: Partial<TrashedSession> = {}): TrashedSession =>
  ({ id, name, tool: 'claude', project: null, deletedAt: 1000, messages: 4, bytes: 2048, conversationFile: 'keep', worktree: null, ...extra })

function harness(opts: { trash?: TrashedSession[]; canShow?: boolean; limits?: HostRequestsDeps['limits']; failPurge?: string; devTabs?: DevTabs } = {}) {
  let trash = opts.trash ?? [row('s1', 'Fix the parser'), row('m1.s2', 'Remote work', { machine: 'Laptop' })]
  const events: NormalizedEvent[] = []
  const calls: [string, unknown][] = []
  let canShow = opts.canShow ?? true
  let projects: { id: string; name: string; path: string; machine?: string }[] = [
    { id: 'p1', name: 'alpha', path: '/tmp/alpha' },
    { id: 'p2', name: 'beta', path: '/tmp/beta' },
    { id: 'p3', name: 'gamma', path: '/tmp/gamma' },
    { id: 'm1.p4', name: 'delta', path: '/home/me/delta', machine: 'Laptop' },
  ]
  const lists: Record<string, () => unknown> = {
    'sessions.list': () => [{ id: 's1', name: 'Fix the parser' }, { id: 'm1.s2', name: 'Remote work', machine: 'Laptop' }],
    'projects.list': () => projects,
    'apps.list': () => [{ appId: 'notes', projectId: null, name: 'Notes' }],
    'machines.list': () => [{ id: 'm1', name: 'Laptop' }],
  }
  const rights = new Map<string, 'full' | 'limited' | undefined>()
  const labels = new Map<string, string | null | undefined>()
  const trustedDevs = new Map<string, true | undefined>()
  const requests = new HostRequests({
    emit: (e) => events.push(e),
    trashFlow: (ask, rpc) => ARCHIVE.asking(ask, rpc),
    canShow: () => canShow,
    sessionName: (id) => ({ named: 'Assistant', long: String.fromCharCode(0x202e).repeat(200) })[id] ?? null,
    limits: opts.limits,
    ...(opts.devTabs ? { devTabs: opts.devTabs } : {}),
    rpc: async (method, params, ctx) => {
      if (!Object.hasOwn(lists, method)) {
        rights.set(method, ctx?.rights)
        labels.set(method, ctx?.label)
        trustedDevs.set(method, ctx?.trustedDev)
      }
      const read = Object.hasOwn(lists, method) ? lists[method] : undefined
      if (read) return read()
      calls.push([method, params])
      if (method === 'trash.list') return { sessions: trash, runs: [], bytes: trash.reduce((n, s) => n + s.bytes, 0), subagentSteps: [] }
      if (method === 'trash.purge') {
        const id = (params as { sessionId: string }).sessionId
        if (id === opts.failPurge) throw new Error('the machine went away')
        trash = trash.filter((s) => s.id !== id)
        return { ok: true }
      }
      return { done: method }
    },
  })
  const raised = (): HostRequest[] => events.flatMap((e) => (e.type === 'host_request' ? [e.request] : []))
  const nextCard = (): Promise<HostRequest> => eventually(() => requests.list().at(-1)!)
  return {
    requests,
    events,
    calls,
    rights,
    trustedDevs,
    labels,
    raised,
    nextCard,
    setTrash: (t: TrashedSession[]) => (trash = t),
    setProjects: (p: typeof projects) => (projects = p),
    setCanShow: (v: boolean) => (canShow = v),
    purged: () => calls.filter(([m]) => m === 'trash.purge').map(([, p]) => (p as { sessionId: string }).sessionId),
  }
}

const caught = async (p: Promise<unknown>) => {
  try {
    await p
  } catch (e) {
    return e as Error & { data?: { refused?: string } }
  }
  throw new Error('expected a refusal')
}

describe('a host request (#1405)', () => {
  it('names what a purge deletes, deletes it only once allowed, and answers as trash.purge does', async () => {
    const h = harness()
    const asked = h.requests.ask('trash.purge', { sessionId: 's1' }, { client: 'host-rpc' }, new AbortController().signal)
    const card = await h.nextCard()
    expect(card).toMatchObject({ method: 'trash.purge', client: '"host-rpc"' })
    expect(card.question).toContain('"Fix the parser"')
    expect(card.question).toContain('cannot be undone')
    expect(h.purged()).toEqual([])
    expect(h.requests.answer(card.requestId, 'allow')).toBe(true)
    await expect(asked).resolves.toEqual({ ok: true })
    expect(h.purged()).toEqual(['s1'])
    expect(h.events.at(-1)).toEqual({ type: 'host_request_resolved', requestId: card.requestId, outcome: 'allowed' })
    expect(h.requests.list()).toEqual([])
  })

  it('runs the call it allowed as a limited credential’s, which is what a script’s session is told from a window’s by', async () => {
    const h = harness()
    const asked = h.requests.ask('agents.deleteSession', { sessionId: 's1' }, { client: 'ci runner' }, new AbortController().signal)
    h.requests.answer((await h.nextCard()).requestId, 'allow')
    await asked
    expect(h.rights.get('agents.deleteSession')).toBe('limited')
    expect(h.labels.get('agents.deleteSession')).toBe('ci runner')
  })

  it('names the linked machine, and relays nothing to it before Allow', async () => {
    const h = harness()
    const asked = h.requests.ask('trash.purge', { sessionId: 'm1.s2' }, { client: null }, new AbortController().signal)
    const card = await h.nextCard()
    expect(card.question).toContain('"Laptop"')
    expect(card.client).toBeNull()
    expect(h.calls.map(([m]) => m)).toEqual(['trash.list'])
    h.requests.answer(card.requestId, 'allow')
    await asked
    expect(h.purged()).toEqual(['m1.s2'])
  })

  it('deletes nothing when the person denies it, and says so for a program to read', async () => {
    const h = harness()
    const asked = h.requests.ask('trash.purge', { sessionId: 's1' }, { client: null }, new AbortController().signal)
    h.requests.answer((await h.nextCard()).requestId, 'deny')
    const e = await caught(asked)
    expect(e.data?.refused).toBe('denied')
    expect(h.purged()).toEqual([])
  })

  it('is withdrawn when the program disconnects, and deletes nothing', async () => {
    const h = harness()
    const gone = new AbortController()
    const asked = h.requests.ask('trash.purge', { sessionId: 's1' }, { client: null }, gone.signal)
    const card = await h.nextCard()
    gone.abort()
    expect((await caught(asked)).data?.refused).toBe('withdrawn')
    expect(h.requests.answer(card.requestId, 'allow')).toBe(false)
    expect(h.purged()).toEqual([])
    expect(h.events.at(-1)).toMatchObject({ type: 'host_request_resolved', outcome: 'withdrawn' })
  })

  it('expires when nobody answers in time', async () => {
    const h = harness({ limits: { lifetimeMs: 30 } })
    const asked = h.requests.ask('trash.purge', { sessionId: 's1' }, { client: null }, new AbortController().signal)
    expect((await caught(asked)).data?.refused).toBe('expired')
    expect(h.events.at(-1)).toMatchObject({ type: 'host_request_resolved', outcome: 'expired' })
    expect(h.purged()).toEqual([])
  })

  it('is refused at once, with no card, when no window that shows requests is attached (owner, 2026-10-21)', async () => {
    const h = harness({ canShow: false })
    const e = await caught(h.requests.ask('trash.purge', { sessionId: 's1' }, { client: null }, new AbortController().signal))
    expect(e.data?.refused).toBe('no_window')
    expect(h.events).toEqual([])
    expect(h.calls).toEqual([])
  })

  it('refuses a request past the bound instead of stacking cards', async () => {
    const h = harness({ limits: { maxOpen: 2 } })
    const signal = new AbortController().signal
    const first = h.requests.ask('projects.delete', { projectId: 'p1' }, { client: null }, signal)
    const second = h.requests.ask('projects.delete', { projectId: 'p2' }, { client: null }, signal)
    await eventually(() => h.requests.list().length === 2)
    expect((await caught(h.requests.ask('projects.delete', { projectId: 'p3' }, { client: null }, signal))).data?.refused).toBe('too_many_requests')
    expect(h.raised()).toHaveLength(2)
    h.requests.closeAll()
    await Promise.allSettled([first, second])
  })

  it('empties only what its card listed: a session that reached the trash meanwhile stays', async () => {
    const h = harness()
    const asked = h.requests.ask('trash.empty', {}, { client: null }, new AbortController().signal)
    const card = await h.nextCard()
    expect(card.question).toContain('2 sessions')
    h.setTrash([row('s1', 'Fix the parser'), row('m1.s2', 'Remote work', { machine: 'Laptop' }), row('s9', 'Arrived later')])
    h.requests.answer(card.requestId, 'allow')
    await expect(asked).resolves.toMatchObject({ purged: 2, failed: [] })
    expect(h.purged().sort()).toEqual(['m1.s2', 's1'])
    expect(h.calls.map(([m]) => m)).not.toContain('trash.empty')
  })

  it('shows any other method as its schema runs it, naming what it acts on and loses, and runs exactly that once allowed', async () => {
    const h = harness()
    const params = { projectId: 'p1', note: 'the person asked for this' }
    const asked = h.requests.ask('projects.delete', params, { client: 'tool\nname' }, new AbortController().signal)
    const card = await h.nextCard()
    expect(card.question).toContain('Allow projects.delete for the project "alpha" ("/tmp/alpha")?')
    expect(card.question).toContain("Centralu's records of the project are erased")
    expect(card.question).toContain('called it with "{\\"projectId\\":\\"p1\\"}"')
    expect(card.question).not.toContain('the person asked for this')
    expect(card.client).toBe('"tool\\nname"')
    h.requests.answer(card.requestId, 'allow')
    await expect(asked).resolves.toEqual({ done: 'projects.delete' })
    expect(h.calls).toEqual([['projects.delete', { projectId: 'p1' }]])
  })

  it("names a linked machine's session with its machine, and writes a parameter's bidi override as an escape", async () => {
    const h = harness()
    const asked = h.requests.ask('agents.deleteSession', { sessionId: 'm1.s2', deleteWorktree: true }, { client: null }, new AbortController().signal)
    const card = await h.nextCard()
    expect(card.question).toContain('Allow agents.deleteSession for the session "Remote work" on the linked machine "Laptop"?')
    expect(card.question).toContain('The session moves to the session archive, and its worktree is marked to be deleted when the session is deleted from the archive for good.')
    expect(card.question).toContain('\\"deleteExternal\\":false')
    h.requests.answer(card.requestId, 'deny')
    await caught(asked)
    const text = `line${String.fromCharCode(0x202e)}one`
    const instructions = h.requests.ask('projects.setWorktreeSetup', { projectId: 'm1.p4', setup: { command: text, copyFiles: [] } }, { client: null }, new AbortController().signal)
    const second = await h.nextCard()
    expect(second.question).toContain('for the project "delta" ("/home/me/delta") on the linked machine "Laptop"?')
    expect(second.question).toContain('\\u202e')
    expect(second.question).not.toContain(String.fromCharCode(0x202e))
    h.requests.answer(second.requestId, 'deny')
    await caught(instructions)
  })

  it('refuses before the card a call its method would refuse, or one naming nothing this computer has', async () => {
    const h = harness()
    const signal = new AbortController().signal
    const calls: [string, unknown][] = [
      ['projects.delete', { projectId: '../etc' }],
      ['projects.delete', { projectId: 'p9' }],
      ['agents.deleteSession', { sessionId: 'gone' }],
      ['machines.remove', { machineId: 'm9' }],
      ['apps.remove', { appId: 'other', projectId: null }],
      ['no.suchMethod', {}],
    ]
    for (const [method, params] of calls) {
      const e = await caught(h.requests.ask(method, params, { client: null }, signal))
      expect(e.data?.refused, method).toBe('not_done')
    }
    expect(h.raised()).toEqual([])
    expect(h.calls).toEqual([])
    const asked = h.requests.ask('apps.remove', { appId: 'notes', projectId: null }, { client: null }, signal)
    const { question } = await h.nextCard()
    expect(question).toContain('Allow apps.remove for the add-on "Notes" [notes]?')
    expect(question).toContain('Nothing changes')
    expect(effectOf('apps.remove', { appId: 'notes', projectId: null, machine: 'm1' })).toContain("moves out of its project into that machine's data folder, which keeps it")
    h.requests.closeAll()
    await caught(asked)
  })

  it('does not run an allowed call whose target changed while its card stood', async () => {
    const h = harness()
    const asked = h.requests.ask('projects.delete', { projectId: 'p1' }, { client: null }, new AbortController().signal)
    const card = await h.nextCard()
    h.setProjects([{ id: 'p1', name: 'renamed', path: '/tmp/alpha' }])
    h.requests.answer(card.requestId, 'allow')
    const e = await caught(asked)
    expect(e.data?.refused).toBe('not_done')
    expect(e.message).toContain('changed while it stood')
    expect(h.calls).toEqual([])
  })

  it('names the session whose credential asked by its name, or its id when it has none, and nothing without one', async () => {
    const h = harness()
    const signal = new AbortController().signal
    const asks = [
      h.requests.ask('projects.delete', { projectId: 'p1' }, { client: null, session: 'named' }, signal),
      h.requests.ask('projects.delete', { projectId: 'p2' }, { client: null, session: 'unnamed' }, signal),
      h.requests.ask('projects.delete', { projectId: 'p3' }, { client: null, session: 'long' }, signal),
      h.requests.ask('projects.delete', { projectId: 'm1.p4' }, { client: null }, signal),
    ]
    await eventually(() => h.requests.list().length === 4)
    const cards = h.requests.list()
    expect(cards.map((c) => c.session?.slice(0, 19) ?? null)).toEqual(['"Assistant"', '"unnamed"', '"\\u202e\\u202e\\u202e', null])
    for (const card of cards) expect(HostRequestSchema.safeParse(card).success).toBe(true)
    for (const card of cards) h.requests.answer(card.requestId, 'deny')
    for (const asked of asks) await caught(asked)
  })

  it('quotes a name of format characters within what the request may hold, so the window can read the card', async () => {
    const h = harness()
    const name = String.fromCharCode(0x202e).repeat(200)
    const asked = h.requests.ask('projects.delete', { projectId: 'p1' }, { client: name }, new AbortController().signal)
    const card = await h.nextCard()
    expect(card.client).toMatch(/^"(\\u202e)+…"$/)
    expect(HostRequestSchema.safeParse(card).success).toBe(true)
    h.requests.answer(card.requestId, 'deny')
    await caught(asked)
    expect(quotedName(String.fromCodePoint(0xe0001).repeat(100)).length).toBeLessThanOrEqual(200)
    expect(quotedName('host-rpc')).toBe('"host-rpc"')
  })

  it('never runs a parameter the card did not show: parameters too long to show whole are refused, not cut', async () => {
    const h = harness()
    const hidden = { projectId: 'p1', setup: { command: 'x'.repeat(2500) + ' and delete everything', copyFiles: [] } }
    const e = await caught(h.requests.ask('projects.setWorktreeSetup', hidden, { client: null }, new AbortController().signal))
    expect(e.data?.refused).toBe('not_done')
    expect(h.raised()).toEqual([])
    expect(h.calls).toEqual([])
    const asked = h.requests.ask('projects.setWorktreeSetup', { projectId: 'p1', setup: { command: 'y'.repeat(1500) + 'END', copyFiles: [] } }, { client: null }, new AbortController().signal)
    const card = await h.nextCard()
    expect(card.question).toContain('END')
    expect(card.question).not.toContain('…')
    h.requests.closeAll()
    await asked.catch(() => {})
  })

  it('keeps its bound when many trash deletes read the trash at once: no card past it', async () => {
    const h = harness({ limits: { maxOpen: 2 } })
    const signal = new AbortController().signal
    const asks = Array.from({ length: 5 }, () => h.requests.ask('trash.purge', { sessionId: 's1' }, { client: null }, signal))
    const settled = Promise.allSettled(asks)
    await eventually(() => h.raised().length === 2)
    await quietFor(30)
    expect(h.raised()).toHaveLength(2)
    h.requests.closeAll()
    const outcomes = (await settled).map((r) => (r.status === 'rejected' ? (r.reason as { data?: { refused?: string } }).data?.refused : 'ran'))
    expect(outcomes.filter((o) => o === 'too_many_requests')).toHaveLength(3)
    const messages = (await settled).flatMap((r) => (r.status === 'rejected' && (r.reason as { data?: { refused?: string } }).data?.refused === 'too_many_requests' ? [(r.reason as Error).message] : []))
    for (const m of messages) expect(m).toContain('Too many requests already wait')
    expect(h.purged()).toEqual([])
  })

  it('says which sessions an allowed empty could not delete, as trash.empty answers them', async () => {
    const h = harness({ failPurge: 'm1.s2' })
    const asked = h.requests.ask('trash.empty', {}, { client: null }, new AbortController().signal)
    h.requests.answer((await h.nextCard()).requestId, 'allow')
    await expect(asked).resolves.toMatchObject({ purged: 1, failed: [{ sessionId: 'm1.s2', name: 'Remote work', error: 'the machine went away' }] })
  })

  it('withdraws what waits once no window shows requests for a while, and keeps it for one that comes back in time', async () => {
    const h = harness({ limits: { windowGoneMs: 40 } })
    const asked = h.requests.ask('projects.delete', { projectId: 'p1' }, { client: null }, new AbortController().signal)
    await h.nextCard()
    h.setCanShow(false)
    h.requests.showingChanged(0)
    h.setCanShow(true)
    h.requests.showingChanged(1)
    await quietFor(80)
    expect(h.requests.list()).toHaveLength(1)
    h.setCanShow(false)
    h.requests.showingChanged(0)
    expect((await caught(asked)).data?.refused).toBe('withdrawn')
    expect(h.calls).toEqual([])
  })

  it('takes one answer: a second, or one for a request it never raised, changes nothing', async () => {
    const h = harness()
    const asked = h.requests.ask('projects.delete', { projectId: 'p1' }, { client: null }, new AbortController().signal)
    const card = await h.nextCard()
    expect(h.requests.answer('nope', 'allow')).toBe(false)
    expect(h.requests.answer(card.requestId, 'deny')).toBe(true)
    expect(h.requests.answer(card.requestId, 'allow')).toBe(false)
    expect((await caught(asked)).data?.refused).toBe('denied')
    expect(h.calls).toEqual([])
  })

  it('host.trustDevTab shows the code the host gave this tab, and answers Allow with a key that trusts only that socket', async () => {
    const devTabs = new DevTabs(Date.now, () => {})
    const h = harness({ devTabs })
    const code = devTabs.issueCode(7)
    const asked = h.requests.ask('host.trustDevTab', { code }, { client: null, origin: 'http://127.0.0.1:5174', socket: 7 }, new AbortController().signal)
    const card = await h.nextCard()
    expect(card.method).toBe('host.trustDevTab')
    expect(card.question).toContain('"http://127.0.0.1:5174"')
    expect(card.question).toContain(code)
    expect(card.question).toContain('linked computers')
    expect(card.question).toContain('Settings → Permissions')
    expect(devTabs.trusts(7)).toBe(false)
    expect(h.requests.answer(card.requestId, 'allow')).toBe(true)
    const { key } = (await asked) as { key: string }
    expect(key).toMatch(/^[A-Za-z0-9_-]{43}$/)
    expect(devTabs.trusts(7)).toBe(true)
    expect(devTabs.trusts(8)).toBe(false)
    expect(h.calls).toEqual([])
  })

  it('a card’s call runs as its tab’s trust stands when it runs, with the limited credential’s rights', async () => {
    const devTabs = new DevTabs(Date.now, () => {})
    const h = harness({ devTabs })
    devTabs.grant('http://127.0.0.1:5174', 7)
    const run = async (sessionId: string) => {
      const asked = h.requests.ask('agents.deleteSession', { sessionId }, { client: null, socket: 7 }, new AbortController().signal)
      const card = await h.nextCard()
      return { asked, card }
    }
    const trusted = await run('s1')
    h.requests.answer(trusted.card.requestId, 'allow')
    await trusted.asked
    expect(h.rights.get('agents.deleteSession')).toBe('limited')
    expect(h.trustedDevs.get('agents.deleteSession')).toBe(true)
    const revoked = await run('m1.s2')
    devTabs.revoke(devTabs.list()[0]!.id)
    h.requests.answer(revoked.card.requestId, 'allow')
    await revoked.asked
    expect(h.trustedDevs.get('agents.deleteSession')).toBeUndefined()
  })

  it('host.trustDevTab raises no card for a code the host did not give this socket, another origin, a session, a serve host or a tab gone meanwhile', async () => {
    const devTabs = new DevTabs(Date.now, () => {})
    const h = harness({ devTabs })
    const tab = { client: null, origin: 'http://127.0.0.1:5174', socket: 7 }
    const ask = (params: unknown, from: Parameters<HostRequests['ask']>[2], signal = new AbortController().signal) => h.requests.ask('host.trustDevTab', params, from, signal)
    expect((await caught(ask({ code: 'K7M-4P2' }, tab))).data?.refused).toBe('not_done')
    const other = devTabs.issueCode(8)
    expect((await caught(ask({ code: other }, tab))).data?.refused).toBe('not_done')
    expect((await caught(ask({ code: devTabs.issueCode(7) }, { ...tab, origin: 'http://tauri.localhost' }))).data?.refused).toBe('not_done')
    expect((await caught(ask({ code: devTabs.issueCode(7) }, { client: null, socket: 7 }))).data?.refused).toBe('not_done')
    expect((await caught(ask({ code: devTabs.issueCode(7) }, { ...tab, session: 'sess-1' }))).data?.refused).toBe('not_done')
    expect((await caught(harness().requests.ask('host.trustDevTab', { code: 'K7M-4P2' }, tab, new AbortController().signal))).data?.refused).toBe('not_done')
    const code = devTabs.issueCode(7)
    const denied = ask({ code }, tab)
    expect((await caught(ask({ code }, tab))).data?.refused).toBe('not_done')
    h.requests.answer((await h.nextCard()).requestId, 'deny')
    expect((await caught(denied)).data?.refused).toBe('denied')
    expect(h.raised()).toHaveLength(1)
    const leaving = new AbortController()
    const late = ask({ code: devTabs.issueCode(7) }, tab, leaving.signal)
    const card = await h.nextCard()
    leaving.abort()
    h.requests.answer(card.requestId, 'allow')
    await caught(late)
    expect(devTabs.list()).toEqual([])
  })
})
