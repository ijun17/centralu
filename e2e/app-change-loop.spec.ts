import { mkdirSync, mkdtempSync, readFileSync, realpathSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { inflateSync } from 'node:zlib'
import { join } from 'node:path'
import { expect, test, type FrameLocator, type Page } from '@playwright/test'
import { MINIAPP_CHANGE_WINDOW_MS, broadcastMiniappChanges, broadcastMiniappRuns } from '../packages/agent-host/src/miniapps/rpc/miniapp-change-events.js'
import { openHomeView } from '../packages/agent-host/src/miniapps/views/miniapp-home-view.js'
import { storeRunLedger } from '../packages/agent-host/src/miniapps/miniapp-run-ledger.js'
import { APP_CALL_TEXTS, RUN_STATUS_SPEC } from '../packages/agent-host/src/tools/app-call-texts.js'
import { runtimeViewSource } from '../packages/agent-host/src/miniapps/views/miniapp-view-source.js'
import { Miniapps, type MiniappRef } from '../packages/agent-host/src/miniapps/runtime/runtime.js'
import { miniappTemplateDir } from '../packages/agent-host/src/miniapps/found/discovery.js'
import { scaffoldMiniapp } from '../packages/agent-host/src/miniapps/runtime/miniapp-template.test-helpers.js'
import { Store } from '../packages/agent-host/src/dev-services/store.js'
import { attachInlineViews } from '../packages/agent-host/src/miniapps/views/inline-views.js'
import { SessionMiniappsHub } from '../packages/agent-host/src/miniapps/reach/session-miniapps.js'
import { startSession } from './fixtures/new-session.js'
import { openMock } from './fixtures/mock-page.js'
import { startViewServer } from './fixtures/view-server.js'
import { removeTree } from '../tooling/remove-tree.js'

const APP = 'counter'
const WATCH_MS = 3000

type Harness = {
  ref: MiniappRef
  showCalls(): number
  list(): unknown[]
  agentShows(sessionId: string, callId: string): Promise<void>
  agentSummarizes(sessionId: string): Promise<unknown>
  agentIncrements(sessionId: string): Promise<unknown>
  releaseAgent(): void
  close(): Promise<void>
}

async function startHost(page: Page, projectId: string, opts: { unannotatedShow?: boolean; summarize?: boolean } = {}): Promise<Harness> {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'cc-e2e-change-loop-')))
  const projRoot = join(root, 'proj')
  const dataRoot = join(root, 'data')
  mkdirSync(dataRoot)
  mkdirSync(join(projRoot, '.centralu', 'apps'), { recursive: true })
  const dir = join(projRoot, '.centralu', 'apps', APP)
  scaffoldMiniapp(miniappTemplateDir(), dir, { id: APP, name: 'Counter', description: 'Counter mini app' })
  if (opts.unannotatedShow) {
    const file = join(dir, 'server.mjs')
    const line = '      annotations: { readOnlyHint: true },\n'
    const src = readFileSync(file, 'utf8')
    if (src.split(line).length !== 2) throw new Error('the template changed: show should carry readOnlyHint: true exactly once')
    writeFileSync(file, src.replace(line, ''))
  }
  if (opts.summarize) {
    const file = join(dir, 'server.mjs')
    const end = '  return server\n})'
    const src = readFileSync(file, 'utf8')
    if (src.split(end).length !== 2) throw new Error('the template changed: server.mjs should end its factory with `return server` once')
    const tool = `  centralu.tool(server, 'summarize', { description: 'Sum up the count', inputSchema: z.object({}), annotations: { readOnlyHint: true } }, async () => ({
    content: [{ type: 'text', text: JSON.stringify(await centralu.agent('Sum up the count ' + state.count)) }],
  }))
`
    writeFileSync(file, src.replace(end, tool + end))
    const mf = join(dir, 'centralu.miniapp.json')
    writeFileSync(mf, JSON.stringify({ ...JSON.parse(readFileSync(mf, 'utf8')), uses: { agent: true } }, null, 2))
  }

  const store = new Store()
  const toPage = (e: unknown) => void page.evaluate((ev) => (window as any).__mock.emit(ev), e).catch(() => {})
  const changes = broadcastMiniappChanges(toPage)
  const runChanges = broadcastMiniappRuns(toPage)
  const rt = new Miniapps({
    projects: () => [{ id: projectId, path: projRoot, trusted: true }],
    dataRoot,
    reservedIds: [],
    runs: storeRunLedger(store),
    emitChanged: changes.emit,
    emitRunsChanged: runChanges.emit,
    timing: { idleMs: 60_000, graceMs: 1_000, probeTimeoutMs: 3_000, connectTimeoutMs: 10_000 },
  })
  rt.refresh()
  let shows = 0
  const call = rt.call.bind(rt)
  rt.call = (to, tool, ...rest) => {
    if (tool === 'show') shows += 1
    return call(to, tool, ...rest)
  }
  let release: () => void = () => {}
  rt.attachBrokerHost({
    defaultAgentTool: () => 'claude',
    agentLabel: () => 'Claude Code',
    startAgent: async () => {
      await new Promise<void>((r) => (release = r))
      return { sessionId: 's-agent', mailId: 'm_count' }
    },
  })
  const server = await startViewServer(runtimeViewSource(rt))
  const { views } = server
  const hub = new SessionMiniappsHub(rt, { texts: APP_CALL_TEXTS, runStatus: RUN_STATUS_SPEC })
  const inline = attachInlineViews({ sessionAppsHub: () => hub, recordAppView: toPage }, rt, views, { log: () => {} })
  const ref: MiniappRef = { projectId, appId: APP }

  await page.exposeFunction('__loopFrame', (appId: string, instanceId: string, o: { projectId?: string | null; hostOrigin: string }) =>
    views.frame({ app: { appId, projectId: o.projectId ?? null }, instanceId, hostOrigin: o.hostOrigin }),
  )
  await page.exposeFunction('__loopOpenView', (appId: string, pid: string | null) => openHomeView(rt, views, { appId, projectId: pid }))
  await page.exposeFunction(
    '__loopCall',
    async (appId: string, tool: string, args: Record<string, unknown>, from: { projectId?: string | null; instanceId?: string }) => {
      const caller = { kind: 'view' as const, ...(from.instanceId ? { instanceId: from.instanceId } : {}) }
      const out = await rt.call({ appId, projectId: from.projectId ?? null }, tool, args, caller)
      return out.result ?? { content: [{ type: 'text', text: out.error ?? '' }], isError: true }
    },
  )
  await page.exposeFunction('__loopRuns', (appId: string, pid: string | null, limit: number) => rt.runs({ appId, projectId: pid }, limit))
  await page.evaluate(() => {
    const w = window as any
    w.__mock.appRunsProvider = (a: string, p: string | null, l: number) => w.__loopRuns(a, p, l)
    w.__mock.viewFrameProvider = (a: string, i: string, o: unknown) => w.__loopFrame(a, i, o)
    w.__mock.openViewProvider = (a: string, p: string | null) => w.__loopOpenView(a, p)
    w.__mock.appToolHandler = (a: string, t: string, args: unknown, from: unknown) => w.__loopCall(a, t, args, from)
  })

  return {
    ref,
    showCalls: () => shows,
    list: () => rt.list(),
    agentShows: async (sessionId, callId) => {
      const session = hub.attach({ id: sessionId, kind: 'worker', projectId })
      await session.call(`app-${APP}`, 'show', {}, { callId })
    },
    agentSummarizes: (sessionId) => rt.call(ref, 'summarize', {}, { kind: 'session', sessionId }),
    agentIncrements: (sessionId) => rt.call(ref, 'increment', { by: 1 }, { kind: 'session', sessionId }),
    releaseAgent: () => release(),
    close: async () => {
      release()
      changes.dispose()
      runChanges.dispose()
      inline.dispose()
      hub.dispose()
      await rt.dispose()
      await server.close()
      store.close()
      await removeTree(root)
    },
  }
}

let host: Harness | null = null
test.afterEach(async () => {
  await host?.close()
  host = null
})

async function projectAndSession(page: Page): Promise<{ pid: string; sid: string }> {
  await openMock(page)
  await page.evaluate(() => ((window as any).__mock.nextPickedDirectory = '/tmp/alpha'))
  await page.getByTestId('add-project').click()
  await page.getByTestId('trust-ask-yes-alpha').click()
  const pid = await page.evaluate(
    () => (Object.values((window as any).__store.getState().projects) as { id: string; path: string }[]).find((x) => x.path === '/tmp/alpha')!.id,
  )
  await startSession(page, 'alpha')
  const sid = await page.evaluate(() => (window as any).__store.getState().focusedSessionId as string)
  return { pid, sid }
}

const inner = (page: Page, testId: string): FrameLocator =>
  page.getByTestId(testId).getByTestId('app-frame-iframe').contentFrame().locator('iframe').contentFrame()
const pinnedView = (page: Page, pid: string) => inner(page, `pinned-app-${pid}/${APP}`)
const inlineView = (page: Page) => inner(page, 'inline-view')

const viewShows = (page: Page, instanceId: string) =>
  page.evaluate(
    (id) => ((window as any).__mock.appToolCalls as { tool: string; from: { instanceId?: string } }[]).filter((c) => c.tool === 'show' && c.from.instanceId === id).length,
    instanceId,
  )

async function openPinned(page: Page, pid: string): Promise<string> {
  await page.getByTestId(`app-row-${pid}/${APP}`).click()
  await expect(page.getByTestId(`pinned-app-${pid}/${APP}`).getByTestId('app-frame')).toHaveAttribute('data-phase', 'ready')
  await expect(pinnedView(page, pid).locator('#count')).toHaveText('0')
  return page.evaluate(() => (window as any).__store.getState().pinnedViews[0].instanceId as string)
}

async function openInline(page: Page, h: Harness, sid: string): Promise<string> {
  await page.getByTestId(`session-row-${sid}`).click()
  await expect(page.getByTestId('session-view')).toBeVisible()
  await page.evaluate(
    (e) => (window as any).__mock.emit(e),
    { type: 'tool_call', sessionId: sid, callId: 'toolu_show', summary: { tool: `mcp__app-${APP}__show`, title: 'show', paths: [] } },
  )
  await h.agentShows(sid, 'toolu_show')
  await expect(page.getByTestId('inline-view').getByTestId('app-frame')).toHaveAttribute('data-phase', 'ready')
  await expect(inlineView(page).locator('#count')).toHaveText('0')
  return page.evaluate((id) => (window as any).__store.getState().inlineViews[id].toolu_show.instanceId as string, sid)
}

test('leaving a template app\'s pinned view open produces only the two opening `show` calls (home, the view\'s first read) — watching for 3 seconds does not add more', async ({ page }) => {
  test.setTimeout(60_000)
  const { pid } = await projectAndSession(page)
  host = await startHost(page, pid)
  await page.evaluate((l) => (window as any).__mock.setExternalApps(l), host.list())
  await openPinned(page, pid)
  await page.waitForTimeout(WATCH_MS)
  const runs = host.showCalls()
  console.log(`one pinned view: after watching for ${WATCH_MS}ms, show ran ${runs} times`)
  expect(runs).toBeLessThanOrEqual(2)
})

test('a pinned view and an inline view open together do not wake each other — a value changed on one side only makes the other side re-read', async ({ page }) => {
  test.setTimeout(60_000)
  const { pid, sid } = await projectAndSession(page)
  host = await startHost(page, pid)
  await page.evaluate((l) => (window as any).__mock.setExternalApps(l), host.list())
  const pinned = await openPinned(page, pid)
  const inline = await openInline(page, host, sid)

  const settled = host.showCalls()
  await page.waitForTimeout(WATCH_MS)
  const more = host.showCalls() - settled
  console.log(`pinned view + inline view: show ran ${settled} times to open, then over the next ${WATCH_MS}ms, ${more} more times`)
  expect(more).toBeLessThanOrEqual(2)

  const before = { pinned: await viewShows(page, pinned), inline: await viewShows(page, inline) }
  await inlineView(page).locator('#increment').click()
  await expect(inlineView(page).locator('#count')).toHaveText('1')
  await host.agentIncrements(sid)
  await expect(inlineView(page).locator('#count')).toHaveText('2')
  expect(await viewShows(page, inline)).toBe(before.inline + 1)
  expect(await viewShows(page, pinned)).toBe(before.pinned)
  await expect(pinnedView(page, pid).locator('#count')).toHaveText('0')
  await page.getByTestId(`app-row-${pid}/${APP}`).click()
  await expect(pinnedView(page, pid).locator('#count')).toHaveText('2')
  await expect.poll(() => viewShows(page, pinned)).toBe(before.pinned + 1)
})

test('even an app whose read tool is missing readOnlyHint has the mutual-wakeup loop between two views capped at 4 calls per second per app', async ({ page }) => {
  test.setTimeout(60_000)
  const { pid, sid } = await projectAndSession(page)
  host = await startHost(page, pid, { unannotatedShow: true })
  await page.evaluate((l) => (window as any).__mock.setExternalApps(l), host.list())
  await openInline(page, host, sid)
  await page.evaluate(
    (e) => (window as any).__mock.emit(e),
    { type: 'tool_call', sessionId: sid, callId: 'toolu_show2', summary: { tool: `mcp__app-${APP}__show`, title: 'show', paths: [] } },
  )
  await host.agentShows(sid, 'toolu_show2')
  await expect(page.getByTestId('inline-view').getByTestId('app-frame')).toHaveCount(2)
  for (const f of await page.getByTestId('inline-view').getByTestId('app-frame').all()) await expect(f).toHaveAttribute('data-phase', 'ready')

  const settled = host.showCalls()
  await page.waitForTimeout(WATCH_MS)
  const more = host.showCalls() - settled
  console.log(`unannotated show, two inline views: over ${WATCH_MS}ms, show ran ${more} times`)
  expect(more).toBeGreaterThan(0)
  expect(more).toBeLessThanOrEqual((WATCH_MS / MINIAPP_CHANGE_WINDOW_MS + 1) * 2)
})

test('an agent chain raised by a read-only tool shows up in the run panel without clicking Refresh, and it does not wake an open view', async ({ page }) => {
  test.setTimeout(60_000)
  const { pid, sid } = await projectAndSession(page)
  host = await startHost(page, pid, { summarize: true })
  await page.evaluate((l) => (window as any).__mock.setExternalApps(l), host.list())
  const pinned = await openPinned(page, pid)
  const view = page.getByTestId(`pinned-app-${pid}/${APP}`)
  await view.getByTestId('pinned-runs-toggle').click()
  const rows = view.getByTestId('runs-panel').getByTestId('run-row')
  await expect(view.getByTestId('runs-panel')).toContainText('No runs yet.')
  const shown = await viewShows(page, pinned)

  const summarized = host.agentSummarizes(sid)
  await expect(rows.getByTestId('run-tool')).toHaveText(['summarize', 'run_agent'])
  await expect(rows.nth(1).getByTestId('run-status')).toHaveText('running')
  await expect(rows.nth(1).getByTestId('run-caller')).toHaveText(`Asked by Counter`)

  host.releaseAgent()
  await summarized
  await expect(rows.nth(0).getByTestId('run-status')).toHaveText('ok')
  await expect(rows.nth(1).getByTestId('run-status')).toHaveText('ok')
  await host.agentIncrements(sid)
  await expect(pinnedView(page, pid).locator('#count')).toHaveText('1')
  expect(await viewShows(page, pinned)).toBe(shown + 1)
})

async function pixel(page: Page, x: number, y: number): Promise<[number, number, number]> {
  const png = await page.screenshot({ clip: { x, y, width: 1, height: 1 } })
  const idat: Buffer[] = []
  for (let at = 8; at < png.length; ) {
    const len = png.readUInt32BE(at)
    const type = png.toString('ascii', at + 4, at + 8)
    if (type === 'IDAT') idat.push(png.subarray(at + 8, at + 8 + len))
    at += 12 + len
  }
  const raw = inflateSync(Buffer.concat(idat))
  return [raw[1]!, raw[2]!, raw[3]!]
}

test('a template app\'s view stays transparent over the host\'s dark background even on Chromium — it does not paint a white canvas', async ({ page }) => {
  test.setTimeout(60_000)
  const { pid } = await projectAndSession(page)
  host = await startHost(page, pid)
  await page.evaluate((l) => (window as any).__mock.setExternalApps(l), host.list())
  await openPinned(page, pid)
  const frame = page.getByTestId(`pinned-app-${pid}/${APP}`).getByTestId('app-frame-iframe')
  const box = (await frame.boundingBox())!
  const y = Math.round(box.y + box.height - 12)
  const inside = await pixel(page, Math.round(box.x + box.width - 12), y)
  const outside = await pixel(page, Math.round(box.x - 4), y)
  expect(Math.max(...outside), `host rgb(${outside.join(', ')})`).toBeLessThan(80)
  expect(inside, `frame rgb(${inside.join(', ')}), host rgb(${outside.join(', ')})`).toEqual(outside)
  const inner = pinnedView(page, pid)
  await expect.poll(() => inner.locator('html').evaluate((el) => getComputedStyle(el).colorScheme)).toBe('dark')
})
