import { describe, expect, it, vi } from 'vitest'
import type { NormalizedEvent, RpcParams, UpdateStatus } from '@cc/protocol'
import { NO_ANSWER, NO_WINDOW, UpdateApplyBroker, WINDOW_GONE } from './update-apply.js'

const installed: UpdateStatus = { current: '0.1.0', latest: '0.2.0', newer: true, auto: true, autoApply: false, phase: 'restart_required', error: null, checkedAt: 1 }

type Verdict = { ready: true; version?: string } | { ready: false; reason: string } | 'silent'

type OnGo = 'report' | 'closeStarted' | 'closeEarly' | 'hold'
function host(verdicts: Verdict[], opts: { onGo?: OnGo; reportError?: string; answerMs?: number; goneGraceMs?: number } = {}) {
  const events: NormalizedEvent[] = []
  const tickets = new Map<number, Map<string, string>>()
  const relaunched: number[] = []
  let open = verdicts.length
  const close = (client: number) => {
    open--
    broker.clientGone(client)
  }
  const broker: UpdateApplyBroker = new UpdateApplyBroker({
    status: () => installed,
    windows: () => open,
    answerMs: opts.answerMs ?? 1_000,
    outcomeMs: 1_000,
    goneGraceMs: opts.goneGraceMs ?? 50,
    push: (e) => {
      events.push(e)
      verdicts.forEach((v, i) => {
        const client = i + 1
        queueMicrotask(() => {
          if (e.type === 'update_apply_request' && v !== 'silent') {
            const { ticket } = broker.answer(client, { requestId: e.requestId, ...v })
            if (ticket) tickets.set(client, new Map([...(tickets.get(client) ?? []), [e.requestId, ticket]]))
          }
          if (e.type === 'update_apply_go' && tickets.get(client)?.get(e.requestId) === e.ticket) {
            relaunched.push(client)
            const r = { requestId: e.requestId, ticket: e.ticket }
            switch (opts.onGo ?? 'report') {
              case 'report':
                broker.report(client, { ...r, started: true })
                broker.report(client, { ...r, ...(opts.reportError ? { error: opts.reportError } : {}) })
                break
              case 'closeStarted':
                broker.report(client, { ...r, started: true })
                close(client)
                break
              case 'closeEarly':
                close(client)
                break
              case 'hold':
                break
            }
          }
        })
      })
    },
  })
  const lastGo = () => events.filter((e) => e.type === 'update_apply_go').at(-1) as Extract<NormalizedEvent, { type: 'update_apply_go' }>
  return { broker, events, relaunched, tickets, close, lastGo }
}

const allow = () => null

describe('UpdateApplyBroker (#665)', () => {
  it('relaunches the one ready window, and reports the version it starts', async () => {
    const h = host([{ ready: true, version: '9.9.9' }])
    expect(await h.broker.apply(allow)).toEqual({ ok: true, version: '9.9.9' })
    expect(h.relaunched).toEqual([1])
    expect(h.lastGo().unasked).toBe(true)
  })

  it('two ready windows: only one is told to go', async () => {
    const h = host([{ ready: true }, { ready: true }])
    expect(await h.broker.apply(allow)).toMatchObject({ ok: true })
    expect(h.relaunched).toEqual([1])
    expect(h.events.filter((e) => e.type === 'update_apply_go')).toHaveLength(1)
  })

  it('a browser window that cannot relaunch beside a desktop one: the desktop one goes', async () => {
    const h = host([{ ready: false, reason: 'A window that cannot relaunch itself answered.' }, { ready: true }])
    expect(await h.broker.apply(allow)).toMatchObject({ ok: true })
    expect(h.relaunched).toEqual([2])
  })

  it('no window open: says so at once', async () => {
    const h = host([])
    expect(await h.broker.apply(allow)).toEqual({ ok: false, error: NO_WINDOW })
    expect(h.events).toEqual([])
  })

  it('a window of an older build never answers: bounded, and says what to do instead', async () => {
    const h = host(['silent'], { answerMs: 50 })
    expect(await h.broker.apply(allow)).toEqual({ ok: false, error: NO_ANSWER })
  })

  it('a call stopped while the windows answered tells no window to go', async () => {
    const h = host([{ ready: true }])
    expect(await h.broker.apply(() => 'Stopped.')).toEqual({ ok: false, error: 'Stopped.' })
    expect(h.events.some((e) => e.type === 'update_apply_go')).toBe(false)
    expect(h.relaunched).toEqual([])
  })

  it('the window closing after it said "started" is the relaunch', async () => {
    const h = host([{ ready: true, version: '9.9.9' }], { onGo: 'closeStarted' })
    expect(await h.broker.apply(allow)).toEqual({ ok: true, version: '9.9.9' })
  })

  it('the window going away before it said "started" is not a success: whether it relaunched is unknown', async () => {
    const h = host([{ ready: true, version: '9.9.9' }], { onGo: 'closeEarly' })
    expect(await h.broker.apply(allow)).toEqual({ ok: false, error: WINDOW_GONE })
  })

  it('a window that reconnects under a new connection still reports by its ticket', async () => {
    const h = host([{ ready: true, version: '9.9.9' }], { onGo: 'hold', goneGraceMs: 60_000 })
    const out = h.broker.apply(allow)
    await vi.waitFor(() => expect(h.relaunched).toEqual([1]))
    const go = h.lastGo()
    h.close(1)
    h.broker.report(7, { requestId: go.requestId, ticket: go.ticket, started: true })
    h.broker.clientGone(7)
    expect(await out).toEqual({ ok: true, version: '9.9.9' })
  })

  it("another connection's report, with a ticket it was never given, is ignored while the go runs", async () => {
    const h = host([{ ready: true }, { ready: false, reason: 'A browser window.' }], { onGo: 'hold' })
    const out = h.broker.apply(allow)
    await vi.waitFor(() => expect(h.relaunched).toEqual([1]))
    const go = h.lastGo()
    let settled = false
    void out.then(() => (settled = true))
    h.broker.report(2, { requestId: go.requestId, ticket: 'guessed' })
    h.broker.report(2, { requestId: 'another', ticket: go.ticket })
    h.broker.report(2, { requestId: go.requestId, ticket: 'guessed', started: true })
    h.close(2)
    await new Promise((r) => setTimeout(r, 20))
    expect(settled).toBe(false)
    h.broker.report(1, { requestId: go.requestId, ticket: go.ticket, error: 'Not relaunched.' })
    expect(await out).toEqual({ ok: false, error: 'Not relaunched.' })
  })

  it("the window's refusal reaches the agent", async () => {
    const h = host([{ ready: true }], { reportError: 'Not relaunched: the keeper is too old.' })
    expect(await h.broker.apply(allow)).toEqual({ ok: false, error: 'Not relaunched: the keeper is too old.' })
  })

  it('a replayed request, a late answer and a stale or foreign report start nothing', async () => {
    const h = host([{ ready: true }])
    await h.broker.apply(allow)
    const request = h.events.find((e) => e.type === 'update_apply_request') as Extract<NormalizedEvent, { type: 'update_apply_request' }>
    expect(h.broker.answer(1, { requestId: request.requestId, ready: true })).toEqual({ ticket: null })
    const go = h.events.find((e) => e.type === 'update_apply_go') as Extract<NormalizedEvent, { type: 'update_apply_go' }>
    h.broker.report(2, { requestId: go.requestId, ticket: go.ticket, error: 'late' })
    h.broker.report(1, { requestId: go.requestId, ticket: go.ticket, error: 'late' })
  })

  it('a host swap mid-apply: the next host knows no request, so a window answering it gets no ticket', () => {
    const next = new UpdateApplyBroker({ windows: () => 1, push: () => {}, status: () => installed })
    expect(next.answer(1, { requestId: 'from-the-old-host', ready: true })).toEqual({ ticket: null })
  })

  it('the last silent window closing ends the wait without the bound', async () => {
    const h = host(['silent'], { answerMs: 60_000 })
    const out = h.broker.probe()
    await Promise.resolve()
    h.close(1)
    expect(await out).toEqual({ ready: false, error: NO_WINDOW })
  })
})

describe("a window's facts, judged by the button's rules (#665)", () => {
  async function judged(answer: Omit<RpcParams<'updates.answerApply'>, 'requestId'>) {
    const asked: string[] = []
    const broker = new UpdateApplyBroker({ windows: () => 1, push: (e) => void (e.type === 'update_apply_request' && asked.push(e.requestId)), status: () => installed })
    const probe = broker.probe()
    const ticket = broker.answer(1, { requestId: asked[0]!, ...answer }).ticket
    return { ticket, probe: await probe }
  }

  it('takes a window as ready only where its shell has the installed build on disk', async () => {
    expect(await judged({ ready: false, reason: 'stale', relaunch: { ready: true, version: '0.2.0' }, windowVersion: '0.1.0' })).toMatchObject({
      ticket: expect.any(String),
      probe: { ready: true, version: '0.2.0' },
    })
    const older = await judged({ ready: true, relaunch: { ready: true, version: '0.0.5' }, windowVersion: '0.1.0' })
    expect(older).toMatchObject({ ticket: null, probe: { ready: false } })
    expect(older.probe.ready === false && older.probe.error).toContain('The Centralu on disk is 0.0.5, not newer than this window (0.1.0)')
    const none = await judged({ ready: true, relaunch: null, windowVersion: '0.1.0' })
    expect(none.probe.ready === false && none.probe.error).toContain('A window that cannot relaunch itself answered')
  })

  it("takes an older window's verdict, which sends no facts, as it is", async () => {
    expect(await judged({ ready: true, version: '0.1.5' })).toMatchObject({ ticket: expect.any(String), probe: { ready: true, version: '0.1.5' } })
  })
})
