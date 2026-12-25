import { join } from 'node:path'
import { expect, test, type CDPSession, type Page } from '@playwright/test'
import { seedHeavyStore } from './fixtures/heavy-store.js'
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

async function whileStreaming(page: Page, sessionIds: string[], run: () => Promise<void>): Promise<void> {
  let streaming = true
  let last = ''
  const stream = atSteadyRhythm(DELTA_EVERY_MS, () => streaming, (i) => {
    last = `token${i} `
    return inject(page, sessionIds.map((id) => delta(id, last)))
  })
  try {
    await run()
  } finally {
    streaming = false
    await stream
  }
  await expect(page.getByTestId('session-view')).toContainText(last.trim())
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

function showProfile({ nodes, samples = [], timeDeltas = [] }: Profile): void {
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
  console.log(`main thread while ${KEYS} keys were typed and two sessions streamed: ${total.toFixed(0)} ms`)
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

test('a key typed while two sessions stream and 24 are listed: what it waits for, and where the time goes', async ({ page }) => {
  test.setTimeout(600_000)
  const ws = workspace()
  let host: RealHost | undefined
  try {
    const seeded = seedHeavyStore(join(ws.dir, 'data'), 'owner', 1, { mailAt: Date.now() })
    const streaming = seeded.sessions.slice(0, 2).map((s) => s.id)
    host = await startHost(ws, RECOVERY_RELAY_PORT)
    await installProbe(page)
    await page.goto('/')
    await page.getByTestId(`session-row-${seeded.longSessionId}`).dispatchEvent('click')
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

    await typed()
    showKeys('nothing streams', await typed())
    await inject(page, streaming.map((sessionId) => ({ type: 'state_change', sessionId, state: 'working' })))
    await whileStreaming(page, streaming, async () => {
      for (let round = 1; round <= ROUNDS; round++) showKeys(`two stream, round ${round}`, await typed())
      await cdp.send('Profiler.start')
      await typed()
      showProfile(await stopProfile(cdp))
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
  } finally {
    if (host) await host.kill('SIGTERM')
    await ws.cleanup()
  }
})
