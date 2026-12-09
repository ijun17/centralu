import { expect, test, type FrameLocator, type Page } from '@playwright/test'
import { fixtureViewHtml, startFixtureHost, type FixtureHost } from './fixtures/app-views.js'
import { startSession } from './fixtures/new-session.js'
import { openMock } from './fixtures/mock-page.js'

/**
 * The UI side of the build loop (M4 C) — real UI on a mock platform, a real ViewHost, and a test
 * view built with the official ext-apps `App`.
 *
 * What the host does (relaunching, wrapping a view's message) is covered with a real app by
 * agent-host's tests. Here what is checked is what the UI does with it.
 */

type AppInfo = {
  appId: string
  projectId: string | null
  dir: string
  name: string | null
  version: string | null
  description: string | null
  home: string | null
  trusted: boolean
  status: 'invalid' | 'untrusted' | 'stopped' | 'starting' | 'running' | 'crashed' | 'failed'
  error: string | null
  warnings: string[]
  codeStamp?: string
  /** A linked machine's user-folder app (#82) */
  machine?: string
}

function app(appId: string, projectId: string | null, over: Partial<AppInfo> = {}): AppInfo {
  return {
    appId,
    projectId,
    dir: `/tmp/${projectId ?? 'user'}/.centralu/apps/${appId}`,
    name: `App ${appId}`,
    version: '0.1.0',
    description: null,
    home: 'show',
    trusted: true,
    status: 'stopped',
    error: null,
    warnings: [],
    ...over,
  }
}

const setApps = (page: Page, list: AppInfo[]) => page.evaluate((l) => (window as any).__mock.setExternalApps(l), list)
const trustCalls = (page: Page) => page.evaluate(() => (window as any).__mock.trustCalls as { projectId: string; trusted: boolean }[])

/** Picks a folder and registers a project, returning the id the mock assigned. If `trust`, it trusts the project right from the ask */
async function addProject(page: Page, path: string, trust = true): Promise<string> {
  await page.evaluate((p) => ((window as any).__mock.nextPickedDirectory = p), path)
  await page.getByTestId('add-project').click()
  const name = path.split('/').pop()!
  await expect(page.getByTestId(`project-${name}`)).toBeVisible()
  const pid = await page.evaluate(
    (p) => (Object.values((window as any).__store.getState().projects) as { id: string; path: string }[]).find((x) => x.path === p)!.id,
    path,
  )
  await page.getByTestId(`trust-ask-${trust ? 'yes' : 'no'}-${name}`).click()
  if (trust) await expect.poll(() => trustCalls(page)).toContainEqual({ projectId: pid, trusted: true })
  return pid
}

/** The inner frame the app's HTML runs in (the outer one is the proxy) */
const viewOf = (page: Page, key: string): FrameLocator =>
  page.getByTestId(`pinned-app-${key}`).getByTestId('app-frame-iframe').contentFrame().locator('iframe').contentFrame()


/**
 * One real ViewHost — plugged into the mock's `openView` (pinned view) and `viewFrame` (view
 * address). A newly created app's view also opens here: as if the host called home and opened the
 * instance, the result carries which app's home this is.
 */
let fx: FixtureHost
const docs: Record<string, { html: string }> = {}
test.beforeAll(async () => {
  for (const id of ['team-notes', 'daily-log', 'notes', 'slider']) docs[`${id} ui://${id}/main`] = { html: fixtureViewHtml() }
  fx = await startFixtureHost(docs)
})
test.afterAll(async () => {
  await fx?.close()
})

test.beforeEach(async ({ page }) => {
  await page.exposeFunction(
    '__viewFrame',
    (appId: string, instanceId: string, opts: { projectId?: string | null; hostOrigin: string }) =>
      fx.views.frame({ app: { appId, projectId: opts.projectId ?? null }, instanceId, hostOrigin: opts.hostOrigin }),
  )
  await page.exposeFunction('__openView', (appId: string, projectId: string | null) => {
    const instanceId = fx.open({ projectId, appId }, `ui://${appId}/main`)
    return {
      instanceId,
      tool: 'show',
      resourceUri: `ui://${appId}/main`,
      toolInput: {},
      toolResult: { content: [{ type: 'text', text: 'home' }], structuredContent: { home: appId } },
      runId: `run-${instanceId}`,
    }
  })
  await page.exposeFunction('__openInline', (appId: string, projectId: string | null) => fx.open({ projectId, appId }, `ui://${appId}/main`))
  await openMock(page)
  await page.evaluate(() => {
    const w = window as any
    w.__mock.viewFrameProvider = (a: string, i: string, o: unknown) => w.__viewFrame(a, i, o)
    w.__mock.openViewProvider = (a: string, p: string | null) => w.__openView(a, p)
    w.__mock.inlineInstanceProvider = (a: string, p: string | null) => w.__openInline(a, p)
  })
})

const emit = (page: Page, e: Record<string, unknown>) => page.evaluate((ev) => (window as any).__mock.emit(ev), e)
const toolCall = (sid: string, callId: string, tool: string) => ({
  type: 'tool_call',
  sessionId: sid,
  callId,
  summary: { tool, title: callId, paths: [] },
})
/** The conversation row that card is on — the card and the view live on the same row */
const rowOf = (page: Page, callId: string) => page.locator('[data-index]').filter({ has: page.getByTestId('tool-card').filter({ hasText: callId }) })
const viewIn = (scope: ReturnType<Page['getByTestId']>): FrameLocator =>
  scope.getByTestId('app-frame-iframe').contentFrame().locator('iframe').contentFrame()
async function logged(v: FrameLocator, k: string): Promise<unknown> {
  const li = v.locator(`li[data-k="${k}"]`).first()
  await expect(li).toBeVisible()
  return JSON.parse(((await li.textContent()) ?? '').slice(k.length + 1))
}
/**
 * Two frames of the page. Version events are taken into the store as they are emitted, and a view is opened again
 * from the effect of the render they cause, so after two frames any reopen they asked for has been asked.
 */
const twoFrames = (page: Page) => page.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))))
const openedViews = (page: Page) => page.evaluate(() => ((window as any).__mock.openedViews as unknown[]).length)
const reopenedViews = (page: Page) => page.evaluate(() => (window as any).__mock.reopenedViews as { sessionId: string; callId: string }[])
const closedViews = (page: Page) => page.evaluate(() => (window as any).__mock.closedViews as string[])
const pinnedInstance = (page: Page) => page.evaluate(() => (window as any).__store.getState().pinnedViews[0]?.instanceId as string | null)
/** How many times that instance's view received teardown — the test app calls the save tool and answers when it does */
const teardownsOf = (page: Page, instanceId: string) =>
  page.evaluate(
    (id) => ((window as any).__mock.appToolCalls as { tool: string; from: { instanceId?: string } }[]).filter((c) => c.tool === 'save-on-teardown' && c.from.instanceId === id).length,
    instanceId,
  )

test.describe('C-4: when an app relaunches with new code, its open views refresh too', () => {
  const DOC = 'reloader ui://reloader/main'
  const version = (page: Page, pid: string, v: string, status: AppInfo['status'] = 'running') => {
    docs[DOC] = { html: fixtureViewHtml({ marker: v }) }
    return setApps(page, [app('reloader', pid, { name: 'Reloader', status, codeStamp: `code-${v}` })])
  }

  /** One session and one view inline in its conversation — holding the input and result the way the host would */
  async function inlineView(page: Page, pid: string): Promise<{ sid: string; first: string }> {
    await startSession(page, 'alpha')
    const sid = await page.evaluate(() => (window as any).__store.getState().focusedSessionId as string)
    await emit(page, toolCall(sid, 'toolu_r', 'mcp__app-reloader__show'))
    const first = fx.open({ projectId: pid, appId: 'reloader' }, 'ui://reloader/main')
    await emit(page, { type: 'app_view', sessionId: sid, callId: 'toolu_r', appId: 'reloader', projectId: pid, tool: 'show', phase: 'open', instanceId: first, toolInput: { q: 'weather' } })
    await emit(page, {
      type: 'app_view', sessionId: sid, callId: 'toolu_r', appId: 'reloader', projectId: pid, tool: 'show', phase: 'result',
      toolResult: { content: [{ type: 'text', text: 'sunny' }], structuredContent: { forecast: 'sunny' } }, kept: true,
    })
    await expect(viewIn(rowOf(page, 'toolu_r').getByTestId('inline-view')).locator('#marker')).toHaveText('v1')
    return { sid, first }
  }

  test('the pinned view refreshes in place with new HTML, the inline view reopens with the input and result it was holding, and "Updated" shows briefly', async ({ page }) => {
    const pid = await addProject(page, '/tmp/alpha')
    await version(page, pid, 'v1')
    const { sid, first: firstInline } = await inlineView(page, pid)
    await page.getByTestId(`app-row-${pid}/reloader`).click()
    const pinned = page.getByTestId(`pinned-app-${pid}/reloader`)
    await expect(viewOf(page, `${pid}/reloader`).locator('#marker')).toHaveText('v1')
    const firstPinned = (await pinnedInstance(page))!
    await expect(pinned.getByTestId('pinned-updated')).toHaveCount(0)

    // The app relaunched with new code
    await version(page, pid, 'v2')

    // Pinned view: same spot (still viewing the same app), a new instance, new HTML — the old view received teardown and was released
    await expect(viewOf(page, `${pid}/reloader`).locator('#marker')).toHaveText('v2')
    await expect(pinned.getByTestId('pinned-updated')).toHaveText('Updated')
    expect(await pinnedInstance(page)).not.toBe(firstPinned)
    expect(await teardownsOf(page, firstPinned)).toBe(1)
    expect(await closedViews(page)).toContain(firstPinned)
    expect(await page.evaluate(() => (window as any).__store.getState().focusedApp)).toEqual({ projectId: pid, appId: 'reloader' })
    expect(await openedViews(page)).toBe(2)

    // Inline view: reopened even while hidden — without calling the tool again, using the input and result it was holding
    await expect.poll(() => reopenedViews(page)).toEqual([{ sessionId: sid, callId: 'toolu_r' }])
    expect(await closedViews(page)).toContain(firstInline)
    await page.getByTestId(`session-row-${sid}`).click()
    const again = rowOf(page, 'toolu_r').getByTestId('inline-view')
    await expect(viewIn(again).locator('#marker')).toHaveText('v2')
    expect(await logged(viewIn(again), 'tool-input')).toEqual({ q: 'weather' })
    expect(await logged(viewIn(again), 'tool-result')).toEqual({ forecast: 'sunny' })
    await expect(again.getByTestId('inline-view-updated')).toHaveText('Updated')
  })

  test('an app that relaunches with the same code, or a mere "it changed" notification, does not reopen anything, but relaunching with new code too often stops after three times and leaves it to the person', async ({ page }) => {
    const pid = await addProject(page, '/tmp/alpha')
    await version(page, pid, 'v1')
    const { sid } = await inlineView(page, pid)
    await page.getByTestId(`app-row-${pid}/reloader`).click()
    const pinned = page.getByTestId(`pinned-app-${pid}/reloader`)
    const marker = viewOf(page, `${pid}/reloader`).locator('#marker')
    await expect(marker).toHaveText('v1')

    // Died and came back with the same code, plus a notification that a value inside the app changed — neither is a reason to reopen
    await version(page, pid, 'v1', 'crashed')
    await version(page, pid, 'v1', 'running')
    for (let i = 0; i < 3; i++) await emit(page, { type: 'external_app_state_changed', appId: 'reloader', projectId: pid })
    // The exact counts after each new version below hold this too: a reopen asked for here would come before theirs
    await twoFrames(page)
    expect(await openedViews(page)).toBe(1)
    expect(await reopenedViews(page)).toEqual([])

    // Three times with new code — reopens all three times
    for (const [i, v] of ['v2', 'v3', 'v4'].entries()) {
      await version(page, pid, v)
      await expect(marker).toHaveText(v)
      expect(await openedViews(page)).toBe(i + 2)
      await expect.poll(async () => (await reopenedViews(page)).length).toBe(i + 1)
    }
    // A fourth time within a minute — it does not open on its own. Only a changed indicator and a reopen button
    await version(page, pid, 'v5')
    await expect(pinned.getByTestId('pinned-stale')).toHaveText('Changed · Reload')
    await expect
      .poll(() => page.evaluate(({ s }) => (window as any).__store.getState().inlineViews[s].toolu_r.stale as boolean | undefined, { s: sid }))
      .toBe(true)
    // Marked stale is the same decision as not reopening, already drawn; the count after the click below holds it too
    await twoFrames(page)
    expect(await openedViews(page)).toBe(4)
    expect(await reopenedViews(page)).toHaveLength(3)
    await expect(marker).toHaveText('v4')

    // Clicking it opens it — once, and it is quiet after that
    await pinned.getByTestId('pinned-stale').click()
    await expect(marker).toHaveText('v5')
    await expect(pinned.getByTestId('pinned-stale')).toHaveCount(0)
    await twoFrames(page)
    expect(await openedViews(page)).toBe(5)
  })
})

test.describe('B-4: a pinned view\'s ui/message', () => {
  test('shows in the picked session as a message sent by the app — going through the same path as an inline view, wrapped by the host as the app\'s words', async ({ page }) => {
    const pid = await addProject(page, '/tmp/alpha')
    await setApps(page, [app('slider', pid, { name: 'Slider', status: 'running' })])
    await startSession(page, 'alpha')
    const sid = await page.evaluate(() => (window as any).__store.getState().focusedSessionId as string)

    await page.getByTestId(`app-row-${pid}/slider`).click()
    const pinned = page.getByTestId(`pinned-app-${pid}/slider`)
    await expect(pinned.getByTestId('app-frame')).toHaveAttribute('data-phase', 'ready')
    const instanceId = await pinnedInstance(page)
    await viewOf(page, `${pid}/slider`).locator('#msg').click()
    // The person still chooses which session to send to
    await pinned.getByTestId(`pinned-message-to-${sid}`).click()

    // The same door as an inline view (apps.viewMessage) — the app is identified by instance, and it goes to the picked session
    await expect
      .poll(() => page.evaluate(() => (window as any).__mock.viewMessages))
      .toEqual([{ sessionId: sid, instanceId, text: 'hello from the view' }])
    await expect(page.getByTestId('toast')).toContainText('Sent to')
    const stored = await page.evaluate(
      (id) => (((window as any).__mock.messages.get(id) ?? []) as { role: string; payload: Record<string, unknown> }[]).filter((m) => m.role === 'user').map((m) => m.payload),
      sid,
    )
    expect(stored).toEqual([expect.objectContaining({ text: 'hello from the view', fromApp: { appId: 'slider', projectId: pid, name: 'Slider' } })])
    // It shows in the conversation as sent by the app — not as a human speech bubble
    await page.getByTestId(`session-row-${sid}`).click()
    const said = page.getByTestId('msg-user').filter({ hasText: 'hello from the view' })
    await expect(said.getByTestId('msg-user-from-app')).toHaveText('Slider app')
  })
})

test.describe('a long view call — kept alive with progress notifications', () => {
  test('a tool that takes 70 seconds finishes in the view — a progress notification every 20 seconds resets the view\'s 60-second clock, and it stops once done', async ({ page }) => {
    test.setTimeout(60_000)
    await page.clock.install()
    await openMock(page)
    await page.evaluate(() => {
      const w = window as any
      w.__mock.viewFrameProvider = (a: string, i: string, o: unknown) => w.__viewFrame(a, i, o)
      w.__mock.openViewProvider = (a: string, p: string | null) => w.__openView(a, p)
      // A slow tool — while the host is waiting on the app (approval, slow work), the view waits for its answer
      w.__mock.appToolHandler = (_a: string, tool: string) =>
        tool === 'slow'
          ? new Promise((r) => setTimeout(() => r({ content: [{ type: 'text', text: 'done' }], structuredContent: { done: true } }), 70_000))
          : { content: [{ type: 'text', text: 'ok' }], structuredContent: {} }
    })
    const pid = await addProject(page, '/tmp/alpha')
    await setApps(page, [app('slider', pid, { name: 'Slider', status: 'running' })])
    await page.getByTestId(`app-row-${pid}/slider`).click()
    const v = viewOf(page, `${pid}/slider`)
    await expect(v.locator('li[data-k="connected"]')).toHaveCount(1)

    await v.locator('#slow').click()
    // Advance the clock 5 seconds at a time — messages between frames go through in between
    for (let t = 0; t < 75_000; t += 5_000) await page.clock.runFor(5_000)
    await expect(v.locator('li[data-k="slow-result"]')).toHaveText('slow-result {"done":true}')
    await expect(v.locator('li[data-k="slow-error"]')).toHaveCount(0)
    await expect(v.locator('li[data-k="progress"]')).toHaveCount(3)
    await expect(v.locator('li[data-k="progress-wire"]')).toHaveCount(3)
    // Nothing more is sent to a call that has finished — counted on the wire (a finished request's notifications never reach the view's handler)
    for (let t = 0; t < 45_000; t += 5_000) await page.clock.runFor(5_000)
    await expect(v.locator('li[data-k="progress-wire"]')).toHaveCount(3)
  })
})
