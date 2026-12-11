import { expect, test, type WebSocketRoute } from '@playwright/test'
import { RECOVERY_RELAY_PORT, Relay, freePort, seedSession, startHost, withStore, workspace, type RealHost } from './fixtures/real-host.js'

/**
 * Frames and main-thread time while sessions stream over the real socket (#2792): the real web platform against a real
 * host, in the `recovery` project. The mock platform hands events over in the caller's task, where React batches them;
 * a socket brings each message in a task of its own, which is what the window meets.
 *
 * The events are injected into the page's socket (`routeWebSocket`) after the host's last number, at a model's pace:
 * a delta every 40 ms per session. The host is idle meanwhile, so none of its own numbers is shadowed. A number, not a
 * pass or fail, as the other perf specs: `pnpm perf perf-socket`.
 */

test.beforeEach(() => {
  test.skip(!process.env.PERF, 'Only when PERF=1 — `pnpm perf`')
})

const PROJECT = 'p-perf'
const SESSIONS = 9
const DELTA_EVERY_MS = 40
const MEASURE_MS = 6_000

test('9 sessions streaming over the socket, one of them open', async ({ page, browserName }) => {
  test.setTimeout(120_000)
  const ws = workspace()
  const ids = Array.from({ length: SESSIONS }, (_, i) => `s-perf-${i}`)
  withStore(ws.db, (store) => {
    store.projects.addProject({ id: PROJECT, path: ws.project, name: 'perf', trusted: true })
    ids.forEach((id, i) => seedSession(store, PROJECT, id, `stream ${i}`))
  })
  let socket: WebSocketRoute | null = null
  let seq = 0
  await page.routeWebSocket(
    (url) => url.port === String(RECOVERY_RELAY_PORT),
    (route) => {
      const server = route.connectToServer()
      socket = route
      route.onMessage((m) => server.send(m))
      server.onMessage((m) => {
        if (typeof m === 'string') {
          const f = JSON.parse(m) as { kind: string; seq?: number; currentSeq?: number }
          seq = Math.max(seq, f.seq ?? 0, f.currentSeq ?? 0)
        }
        route.send(m)
      })
    },
  )
  const port = await freePort()
  const relay = new Relay(() => port)
  let host: RealHost | undefined
  try {
    host = await startHost(ws, port)
    await relay.listen(RECOVERY_RELAY_PORT)
    await page.goto('/')
    await page.getByTestId(`session-row-${ids[0]}`).click()
    await expect(page.getByTestId('session-view')).toBeVisible()

    const cdp = browserName === 'chromium' ? await page.context().newCDPSession(page) : null
    await cdp?.send('Performance.enable')
    const taskSeconds = async () => {
      if (!cdp) return 0
      const { metrics } = (await cdp.send('Performance.getMetrics')) as { metrics: { name: string; value: number }[] }
      return metrics.find((m) => m.name === 'TaskDuration')?.value ?? 0
    }
    const frames = page.evaluate((ms) => {
      const gaps: number[] = []
      return new Promise<number[]>((done) => {
        const start = performance.now()
        let last = start
        const tick = (now: number) => {
          gaps.push(now - last)
          last = now
          if (now - start < ms) requestAnimationFrame(tick)
          else done(gaps)
        }
        requestAnimationFrame(tick)
      })
    }, MEASURE_MS)
    const before = await taskSeconds()
    let n = 0
    const t0 = Date.now()
    while (Date.now() - t0 < MEASURE_MS) {
      for (const sessionId of ids) {
        const event = { type: 'message_delta', sessionId, role: 'assistant', messageId: `m-${sessionId}`, text: `token${n} ` }
        socket!.send(JSON.stringify({ kind: 'event', seq: ++seq, event }))
      }
      n++
      await new Promise((r) => setTimeout(r, DELTA_EVERY_MS))
    }
    const gaps = await frames
    const busy = Math.round(((await taskSeconds()) - before) * 1000)
    await expect(page.getByTestId('session-view')).toContainText(`token${n - 1}`)

    const sorted = [...gaps].sort((a, b) => a - b)
    const at = (q: number) => Math.round((sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * q))] ?? 0) * 10) / 10
    console.log(
      `${SESSIONS} streaming over the socket, ${n * SESSIONS} deltas: p50=${at(0.5)}ms p95=${at(0.95)}ms ` +
        `skipped=${gaps.filter((g) => g > 32).length}/${gaps.length}` + (cdp ? ` main thread=${busy}ms` : ''),
    )
  } finally {
    await relay.close()
    if (host) await host.kill('SIGTERM')
    ws.cleanup()
  }
})
