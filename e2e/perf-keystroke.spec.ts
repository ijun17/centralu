import { writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { expect, test, type CDPSession, type Page } from '@playwright/test'
import { seedHeavyStore, type SeedSummary } from './fixtures/heavy-store.js'
import { RECOVERY_RELAY_PORT, startHost, workspace, type RealHost } from './fixtures/real-host.js'

test.beforeEach(({ browserName }) => {
  test.skip(!process.env.PERF, 'Only when PERF=1 — `pnpm perf`')
  test.skip(browserName !== 'chromium', 'Trusted keys at a steady rhythm and the profiler need CDP')
})

const KEYS = 100
const KEY_EVERY_MS = 80
const DELTA_EVERY_MS = 40
const ROUNDS = 3
const COUNTED_KEYS = 40
const HELD_EVENTS = 2_000
const AGENT_MAILS = 5
const MAIL_PAGES = 4
const TURN_CALLS = [200, 1_000, 5_000]
const CALLS_AT_ONCE = 100
const ROW_EVENT_EVERY_MS = 100
const COUNTED_MS = 5_000
const SLOWER = 4
const SLOWED_ROUNDS = 2
const PARAGRAPH_WORDS = 60
const LIST_ITEM_WORDS = 12
const LIST_EVERY = 4
const RESULT_TEXT = '   ✓ keeps the focused session whole and the rows in order\n'.repeat(15)

type Key = { wait: number; handled: number; painted: number }
type Measured = { keys: Key[]; gaps: number[]; longest: number }
type Probe = {
  socket: WebSocket | null
  seq: number
  calls: string[]
  inject(events: object[]): void
  measure(): void
  measured(): Measured
}
type Profile = Awaited<ReturnType<typeof stopProfile>>

async function installProbe(page: Page): Promise<void> {
  await page.addInitScript((port) => {
    const Real = window.WebSocket
    const probe: Probe = {
      socket: null,
      seq: 0,
      calls: [],
      inject(events) {
        for (const event of events) probe.socket?.dispatchEvent(new MessageEvent('message', { data: JSON.stringify({ kind: 'event', seq: ++probe.seq, event }) }))
      },
      measure() {
        const taken: Measured = { keys: [], gaps: [], longest: 0 }
        const stop = new AbortController()
        let pressedAt = 0
        let wait = 0
        addEventListener(
          'keydown',
          (e) => {
            pressedAt = e.timeStamp
            wait = performance.now() - e.timeStamp
          },
          { capture: true, signal: stop.signal },
        )
        addEventListener(
          'input',
          () => {
            const key: Key = { wait, handled: 0, painted: 0 }
            const at = pressedAt
            taken.keys.push(key)
            queueMicrotask(() => (key.handled = performance.now() - at - key.wait))
            requestAnimationFrame(() => {
              const afterPaint = new MessageChannel()
              afterPaint.port1.onmessage = () => (key.painted = performance.now() - at)
              afterPaint.port2.postMessage(null)
            })
          },
          { signal: stop.signal },
        )
        const tasks = new PerformanceObserver((list) => {
          for (const task of list.getEntries()) taken.longest = Math.max(taken.longest, task.duration)
        })
        tasks.observe({ type: 'longtask' })
        let last = performance.now()
        const frame = (now: number) => {
          if (stop.signal.aborted) return
          taken.gaps.push(now - last)
          last = now
          requestAnimationFrame(frame)
        }
        requestAnimationFrame(frame)
        probe.measured = () => {
          stop.abort()
          for (const task of tasks.takeRecords()) taken.longest = Math.max(taken.longest, task.duration)
          tasks.disconnect()
          return taken
        }
      },
      measured: () => ({ keys: [], gaps: [], longest: 0 }),
    }
    ;(window as never as { __probe: Probe }).__probe = probe
    window.WebSocket = class extends Real {
      constructor(url: string | URL, protocols?: string | string[]) {
        super(url, protocols)
        if (new URL(url).port !== String(port)) return
        probe.socket = this
        this.addEventListener('message', (m: MessageEvent) => {
          if (typeof m.data !== 'string') return
          const f = JSON.parse(m.data) as { seq?: number; currentSeq?: number }
          probe.seq = Math.max(probe.seq, f.seq ?? 0, f.currentSeq ?? 0)
        })
      }
      override send(data: Parameters<WebSocket['send']>[0]) {
        if (typeof data === 'string') {
          const f = JSON.parse(data) as { kind: string; method?: string }
          if (f.kind === 'rpc' && f.method) probe.calls.push(f.method)
        }
        super.send(data)
      }
    }
  }, RECOVERY_RELAY_PORT)
}

const inject = (page: Page, events: object[]) => page.evaluate((e) => (window as never as { __probe: Probe }).__probe.inject(e), events)
const measure = (page: Page) => page.evaluate(() => (window as never as { __probe: Probe }).__probe.measure())
const measured = (page: Page) => page.evaluate(() => (window as never as { __probe: Probe }).__probe.measured())
const callsOf = (page: Page, method: string) => page.evaluate((m) => (window as never as { __probe: Probe }).__probe.calls.filter((c) => c === m).length, method)
const painted = (page: Page) => page.evaluate(() => new Promise<void>((done) => requestAnimationFrame(() => setTimeout(done))))
const pause = (ms: number) => new Promise((r) => setTimeout(r, ms))

async function atSteadyRhythm(ms: number, more: (i: number) => boolean, run: (i: number) => Promise<unknown>): Promise<void> {
  const start = performance.now()
  const sent: Promise<unknown>[] = []
  for (let i = 0; more(i); i++) {
    await pause(Math.max(0, start + i * ms - performance.now()))
    sent.push(run(i))
  }
  await Promise.all(sent)
}

async function type(page: Page, cdp: CDPSession, keys: number): Promise<void> {
  const box = page.getByTestId('prompt-input')
  await box.fill('')
  await box.focus()
  await atSteadyRhythm(KEY_EVERY_MS, (i) => i < keys, async (i) => {
    const key = i % 6 === 5 ? { key: ' ', code: 'Space', text: ' ', windowsVirtualKeyCode: 32 } : { key: 'a', code: 'KeyA', text: 'a', windowsVirtualKeyCode: 65 }
    const { text: _text, ...up } = key
    await Promise.all([cdp.send('Input.dispatchKeyEvent', { type: 'keyDown', ...key }), cdp.send('Input.dispatchKeyEvent', { type: 'keyUp', ...up })])
  })
  await painted(page)
  expect((await box.inputValue()).length, 'every key reached the box').toBe(keys)
}

const delta = (sessionId: string, text: string) => ({ type: 'message_delta', sessionId, role: 'assistant', messageId: `m-${sessionId}`, text })

const pairIsOpen = (i: number) => i % 2 === 1

async function whileArriving(ms: number, send: (i: number) => Promise<unknown>, run: () => Promise<void>): Promise<void> {
  let arriving = true
  const arrivals = atSteadyRhythm(ms, (i) => arriving || pairIsOpen(i), send)
  try {
    await run()
  } finally {
    arriving = false
    await arrivals
  }
}

const startOfWord = (i: number): string => {
  const inList = Math.floor(i / PARAGRAPH_WORDS) % LIST_EVERY === LIST_EVERY - 1
  const startsItem = inList && i % LIST_ITEM_WORDS === 0
  const startsBlock = i > 0 && i % PARAGRAPH_WORDS === 0
  return `${startsBlock ? '\n\n' : startsItem ? '\n' : ''}${startsItem ? '- ' : ''}`
}

async function whileStreaming(page: Page, sessionIds: string[], run: () => Promise<void>): Promise<void> {
  let last = ''
  const send = (i: number) => {
    last = `token${i}`
    return inject(page, sessionIds.map((id) => delta(id, `${startOfWord(i)}${last} `)))
  }
  await whileArriving(DELTA_EVERY_MS, send, run)
  await expect(page.getByTestId('session-view')).toContainText(last)
}

const quantile = (values: number[], q: number) => {
  const sorted = [...values].sort((a, b) => a - b)
  return sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * q))] ?? 0
}
const spread = (values: number[]) => [0.5, 0.95, 1].map((q) => quantile(values, q).toFixed(1).padStart(6)).join(' /')

function showKeys(label: string, { keys, gaps, longest }: Measured): void {
  console.log(
    `${label.padEnd(26)} key to paint${spread(keys.map((k) => k.painted))}  wait${spread(keys.map((k) => k.wait))}  handler${spread(keys.map((k) => k.handled))} ms (p50 / p95 / max)  ` +
      `frames over 32 ms ${gaps.filter((g) => g > 32).length}/${gaps.length}  longest task ${longest.toFixed(0)} ms`,
  )
}

async function stopProfile(cdp: CDPSession) {
  const { profile } = await cdp.send('Profiler.stop')
  return profile
}

const EVENT_DELIVERY = 'deliver'
const SELECTORS = 'checkIfSnapshotChanged'
const PARTS = new Map([
  ['fitComposerHeight', 'composer layout'],
  [SELECTORS, 'selectors'],
  ['performWorkOnRoot', 'React'],
  ['commitRoot', 'React'],
  ['flushPassiveEffects', 'React'],
  [EVENT_DELIVERY, 'events, without selectors'],
  ['(program)', 'browser: style, layout, paint'],
  ['(garbage collector)', 'garbage collector'],
])

function showProfile(during: string, { nodes, samples = [], timeDeltas = [] }: Profile): void {
  if (process.env.PROFILES) writeFileSync(join(process.env.PROFILES, `${during.replaceAll(' ', '-')}.cpuprofile`), JSON.stringify({ nodes, samples, timeDeltas }))
  const byId = new Map(nodes.map((n) => [n.id, n]))
  const parentOf = new Map(nodes.flatMap((n) => (n.children ?? []).map((child) => [child, n.id] as const)))
  const stackOf = (id: number | undefined): string[] => {
    const names: string[] = []
    for (let at = id; at !== undefined; at = parentOf.get(at)) names.push(byId.get(at)?.callFrame.functionName ?? '')
    return names
  }
  const partOf = (stack: string[]) => {
    const nearest = stack.find((name) => PARTS.has(name))
    if (nearest === SELECTORS) return stack.includes(EVENT_DELIVERY) ? 'selectors after an event' : 'selectors after a key or call'
    return PARTS.get(nearest ?? '') ?? 'other'
  }
  const partsById = new Map(nodes.map((n) => [n.id, stackOf(n.id)[0] === '(idle)' ? null : partOf(stackOf(n.id))]))
  const spent = new Map<string, number>()
  samples.forEach((id, i) => {
    const part = partsById.get(id)
    if (part) spent.set(part, (spent.get(part) ?? 0) + (timeDeltas[i] ?? 0) / 1000)
  })
  const total = [...spent.values()].reduce((a, b) => a + b, 0)
  console.log(`main thread while ${KEYS} keys were typed and ${during}: ${total.toFixed(0)} ms`)
  for (const [part, ms] of [...spent].sort((a, b) => b[1] - a[1])) console.log(`  ${part.padEnd(32)}${ms.toFixed(0).padStart(6)} ms ${((ms / total) * 100).toFixed(0).padStart(3)}%`)
}

async function countCalls(cdp: CDPSession, run: () => Promise<Measured>): Promise<void> {
  await cdp.send('Profiler.startPreciseCoverage', { callCount: true, detailed: false })
  await cdp.send('Profiler.takePreciseCoverage')
  const { gaps } = await run()
  const { result } = await cdp.send('Profiler.takePreciseCoverage')
  await cdp.send('Profiler.stopPreciseCoverage')
  const calls = (name: string) => Math.max(0, ...result.flatMap((s) => s.functions.filter((f) => f.functionName === name).map((f) => f.ranges[0]?.count ?? 0)))
  const perFrame = (name: string) => (calls(name) / gaps.length).toFixed(1)
  expect(calls(SELECTORS), 'React still names the check it runs for each mounted selector').toBeGreaterThan(0)
  console.log(`per frame, over ${gaps.length} frames: ${perFrame('setState')} store writes, ${perFrame(SELECTORS)} selector checks`)
}

async function showMailReads(page: Page, pages: number): Promise<void> {
  const before = { inbox: await callsOf(page, 'mail.inbox'), read: await callsOf(page, 'mail.read') }
  for (let i = 0; i < AGENT_MAILS; i++) {
    await inject(page, [{ type: 'mail_changed', toPerson: false }])
    await pause(1_000)
  }
  const per = (n: number) => (n / AGENT_MAILS).toFixed(1)
  console.log(
    `${pages} page(s) of mail shown: ${per((await callsOf(page, 'mail.inbox')) - before.inbox)} mail.inbox and ${per((await callsOf(page, 'mail.read')) - before.read)} mail.read calls for each mail between agents`,
  )
}

async function showMorePages(page: Page): Promise<void> {
  await page.getByTestId('counter').click()
  await page.getByTestId('inbox-everything-toggle').click()
  const rows = page.getByTestId('inbox').locator('[data-testid^="mail-row-"]')
  for (let i = 1; i < MAIL_PAGES; i++) {
    const shown = await rows.count()
    await page.getByTestId('mail-earlier').click()
    await expect.poll(() => rows.count()).toBeGreaterThan(shown)
  }
  await page.getByTestId('inbox-backdrop').click({ position: { x: 5, y: 700 } })
  await expect(page.getByTestId('inbox')).toBeHidden()
}

async function runningTurn(page: Page, { id: sessionId, lastSeq }: { id: string; lastSeq: number }) {
  let seq = lastSeq
  let calls = 0
  const nextCall = () => {
    const callId = `call-${++calls}`
    const summary = { tool: 'Bash', title: `pnpm exec vitest run --maxWorkers=4 packages/ui/src/store/part-${calls}.test.ts`, paths: [] }
    return [
      { type: 'tool_call', sessionId, seq: ++seq, callId, summary },
      { type: 'tool_result', sessionId, seq: ++seq, callId, ok: true, summary: `${calls}\n${RESULT_TEXT}` },
    ]
  }
  const allShown = () => expect(page.getByTestId('fold-summary').last()).toHaveText(`${calls} tools`, { timeout: 60_000 })
  await inject(page, [
    { type: 'state_change', sessionId, state: 'working' },
    { type: 'user_message', sessionId, seq: ++seq, text: 'Run every test file on its own' },
  ])
  return {
    async growTo(target: number) {
      while (calls < target) {
        await inject(page, Array.from({ length: Math.min(CALLS_AT_ONCE, target - calls) }, nextCall).flat())
        await allShown()
      }
    },
    async whileCallsArrive(run: () => Promise<void>): Promise<number> {
      const before = calls
      let call: object[] = []
      const send = (i: number) => {
        if (i % 2 === 0) call = nextCall()
        return inject(page, [call[i % 2]!])
      }
      await whileArriving(ROW_EVENT_EVERY_MS, send, run)
      await allShown()
      return calls - before
    },
  }
}

async function metric(cdp: CDPSession, name: 'TaskDuration' | 'JSHeapUsedSize'): Promise<number> {
  const { metrics } = await cdp.send('Performance.getMetrics')
  const found = metrics.find((m) => m.name === name)
  if (!found) throw new Error(`the browser no longer reports ${name}`)
  return found.value
}

async function busyWhile(cdp: CDPSession, run: () => Promise<number>): Promise<{ calls: number; busy: number; wall: number }> {
  const [from, start] = [await metric(cdp, 'TaskDuration'), performance.now()]
  const calls = await run()
  return { calls, busy: ((await metric(cdp, 'TaskDuration')) - from) * 1000, wall: performance.now() - start }
}

async function showCostPerCall(cdp: CDPSession, label: string, whileCallsArrive: (run: () => Promise<void>) => Promise<number>): Promise<void> {
  const quiet = await busyWhile(cdp, () => pause(COUNTED_MS).then(() => 0))
  const arriving = await busyWhile(cdp, () => whileCallsArrive(async () => void (await pause(COUNTED_MS))))
  const share = quiet.busy / quiet.wall
  await cdp.send('HeapProfiler.collectGarbage')
  const heap = (await metric(cdp, 'JSHeapUsedSize')) / 1024 / 1024
  console.log(
    `${label.padEnd(26)} main thread per new call (its row, then its result) ${((arriving.busy - share * arriving.wall) / arriving.calls).toFixed(1)} ms over ${arriving.calls} calls  ` +
      `busy without new rows ${(share * 100).toFixed(1)}%  JS heap ${heap.toFixed(1)} MB`,
  )
}

type Opened = { cdp: CDPSession; seeded: SeedSummary; typed: (keys?: number) => Promise<Measured>; typedSlowed: () => Promise<Measured> }

async function onHeavyStore(page: Page, focused: (seeded: SeedSummary) => string, run: (opened: Opened) => Promise<void>): Promise<void> {
  const ws = workspace()
  let host: RealHost | undefined
  try {
    const seeded = seedHeavyStore(join(ws.dir, 'data'), 'owner', 1, { mailAt: Date.now() })
    host = await startHost(ws, RECOVERY_RELAY_PORT)
    await installProbe(page)
    await page.goto('/')
    await page.getByTestId(`session-row-${focused(seeded)}`).dispatchEvent('click')
    await page.locator('[data-testid="chat-stream"] [data-index]').first().waitFor({ timeout: 30_000 })
    await expect(page.getByTestId('prompt-input')).toBeEditable()
    const cdp = await page.context().newCDPSession(page)
    await cdp.send('Profiler.enable')
    await cdp.send('Profiler.setSamplingInterval', { interval: 200 })
    const typed = async (keys = KEYS) => {
      await measure(page)
      await type(page, cdp, keys)
      return measured(page)
    }
    const typedSlowed = async () => {
      await cdp.send('Emulation.setCPUThrottlingRate', { rate: SLOWER })
      try {
        return await typed()
      } finally {
        await cdp.send('Emulation.setCPUThrottlingRate', { rate: 1 })
      }
    }
    await typed()
    await run({ cdp, seeded, typed, typedSlowed })
  } finally {
    if (host) await host.kill('SIGTERM')
    await ws.cleanup()
  }
}

test('a key typed while two sessions stream and 24 are listed: what it waits for, and where the time goes', async ({ page }) => {
  test.setTimeout(600_000)
  await onHeavyStore(page, (seeded) => seeded.longSessionId, async ({ cdp, seeded, typed, typedSlowed }) => {
    const streaming = seeded.sessions.slice(0, 2).map((s) => s.id)
    showKeys('nothing streams', await typed())
    showKeys(`nothing streams, ${SLOWER}x slower`, await typedSlowed())
    await inject(page, streaming.map((sessionId) => ({ type: 'state_change', sessionId, state: 'working' })))
    await whileStreaming(page, streaming, async () => {
      for (let round = 1; round <= ROUNDS; round++) showKeys(`two stream, round ${round}`, await typed())
      for (let round = 1; round <= SLOWED_ROUNDS; round++) showKeys(`two stream, ${SLOWER}x, ${round}`, await typedSlowed())
      await cdp.send('Profiler.start')
      await typed()
      showProfile('two sessions streamed', await stopProfile(cdp))
      await countCalls(cdp, () => typed(COUNTED_KEYS))
    })

    await measure(page)
    await inject(page, Array.from({ length: HELD_EVENTS }, (_, i) => delta(streaming[i % 2]!, `held${i} `)))
    await expect(page.getByTestId('session-view')).toContainText(`held${HELD_EVENTS - 2}`)
    await painted(page)
    console.log(`${HELD_EVENTS} events held for one frame: longest task ${(await measured(page)).longest.toFixed(0)} ms`)

    await showMailReads(page, 1)
    await showMorePages(page)
    await showMailReads(page, MAIL_PAGES)
  })
})

test('one running turn of 200, 1,000 and 5,000 calls in a closed fold: what each new row costs, and what a key waits for', async ({ page }) => {
  test.setTimeout(600_000)
  await onHeavyStore(page, (seeded) => seeded.sessions.at(-1)!.id, async ({ cdp, seeded, typed, typedSlowed }) => {
    await cdp.send('Performance.enable')
    const turn = await runningTurn(page, seeded.sessions.at(-1)!)
    for (const size of TURN_CALLS) {
      await turn.growTo(size)
      await showCostPerCall(cdp, `${size} calls`, turn.whileCallsArrive)
      await turn.whileCallsArrive(async () => showKeys(`${size} calls, new ones come`, await typed()))
      for (let round = 1; round <= SLOWED_ROUNDS; round++) await turn.whileCallsArrive(async () => showKeys(`${size} calls, ${SLOWER}x, ${round}`, await typedSlowed()))
    }
    await cdp.send('Profiler.start')
    await turn.whileCallsArrive(async () => void (await typed()))
    showProfile(`calls came into a turn of ${TURN_CALLS.at(-1)}`, await stopProfile(cdp))
  })
})
