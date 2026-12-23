import { expect, test, type Page } from '@playwright/test'
import { fixtureViewHtml, startFixtureHost, type FixtureHost } from './app-views.js'
import { dragGridPanel, dragRowToGrid, expectOverSlot, gridOrder, setApps, slider, stored } from './grid-apps.js'

const box = async (page: Page, testId: string) => (await page.getByTestId(testId).boundingBox())!

async function expectCellsWide(page: Page, wide: string, cell: string, n: number) {
  await expect
    .poll(async () => {
      const w = (await box(page, wide)).width
      const c = (await box(page, cell)).width
      return Math.abs(w - (n * c + (n - 1) * 8)) <= 2
    })
    .toBe(true)
}

async function pickSpan(page: Page, testId: string, cols: number, rows: number) {
  await page.getByTestId(testId).click()
  await expect(page.getByTestId(`${testId}-picker`)).toBeFocused()
  await page.getByTestId(`${testId}-picker`).getByTestId(`${testId}-cell-${cols}x${rows}`).click()
  await expect(page.getByTestId(`${testId}-picker`)).toHaveCount(0)
  await expect(page.getByTestId(testId)).toBeFocused()
}

async function pickDefault(page: Page, testId: string) {
  await page.getByTestId(testId).click()
  await page.getByTestId(`${testId}-default`).click()
  await expect(page.getByTestId(`${testId}-picker`)).toHaveCount(0)
}

export function gridSpanTests(): void {
  test.describe('an app panel’s span on the grid (#306)', () => {
    test.use({ viewport: { width: 1600, height: 900 } })

    let fx: FixtureHost
    test.beforeAll(async () => {
      fx = await startFixtureHost({ 'slider ui://slider/main': { html: fixtureViewHtml() } })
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
          tool: 'home',
          resourceUri: `ui://${appId}/main`,
          toolInput: {},
          toolResult: { content: [{ type: 'text', text: 'home' }], structuredContent: { home: appId } },
          runId: `run-${instanceId}`,
        }
      })
    })

    const useFixtureViews = (page: Page) =>
      page.evaluate(() => {
        const w = window as any
        w.__mock.viewFrameProvider = (a: string, i: string, o: unknown) => w.__viewFrame(a, i, o)
        w.__mock.openViewProvider = (a: string, p: string | null) => w.__openView(a, p)
      })

    async function scene(
      page: Page,
      appOverrides: Record<string, unknown>,
      panels: (pid: string, a: string, b: string) => unknown[],
    ): Promise<{ pid: string; a: string; b: string; app: string }> {
      await page.goto('/?demo')
      await expect(page.getByTestId('session-view')).toBeVisible()
      await useFixtureViews(page)
      const { pid, sessions } = await page.evaluate(() => {
        const st = (window as any).__store.getState()
        const project = (Object.values(st.projects) as { id: string; name: string }[]).find((p) => p.name === 'centralu')!
        const ids = (Object.values(st.sessions) as { id: string; projectId: string | null }[])
          .filter((x) => x.projectId === project.id)
          .map((x) => x.id)
        return { pid: project.id, sessions: ids }
      })
      const [a, b] = sessions as [string, string]
      await setApps(page, [slider(pid, appOverrides)])
      await page.evaluate((l) => (window as any).__store.getState().setGridPanels(l), panels(pid, a, b))
      await page.getByTestId('grid-button').click()
      await expect(page.getByTestId('grid')).toBeVisible()
      return { pid, a, b, app: `app:${pid}/slider` }
    }

    test('2×1 from the panel’s top bar widens it to two cells, its view follows, and it is still 2×1 after a reload', async ({
      page,
    }) => {
      const { pid, a, app } = await scene(page, {}, (pid, a) => [
        { kind: 'session', sessionId: a },
        { kind: 'app', projectId: pid, appId: 'slider' },
      ])
      const panel = page.getByTestId(`grid-panel-${app}`)
      const button = page.getByTestId(`grid-span-${app}`)
      const viewKey = `grid:${pid}/slider`
      await expect(panel).toHaveAttribute('data-span', '1x1')
      await expect(button).toHaveText('1×1')
      await expect(button).not.toHaveAttribute('data-chosen')
      await expect(page.getByTestId(`pinned-app-${viewKey}`).getByTestId('app-frame')).toHaveAttribute('data-phase', 'ready')

      await pickSpan(page, `grid-span-${app}`, 2, 1)
      await expect(panel).toHaveAttribute('data-span', '2x1')
      await expect(button).toHaveText('2×1')
      await expect(button).toHaveAttribute('data-chosen', 'true')
      await expectCellsWide(page, `grid-panel-${app}`, `grid-panel-${a}`, 2)
      expect((await box(page, `grid-panel-${app}`)).y).toBeCloseTo((await box(page, `grid-panel-${a}`)).y, 0)
      await expectOverSlot(page, viewKey, page.getByTestId(`grid-slot-${app}`))
      expect(await stored(page)).toEqual([
        { kind: 'session', sessionId: a },
        { kind: 'app', projectId: pid, appId: 'slider', span: { cols: 2, rows: 1 } },
      ])

      await page.reload()
      await expect(page.getByTestId('session-view')).toBeVisible()
      await useFixtureViews(page)
      await page.getByTestId('grid-button').click()
      await setApps(page, [slider(pid)])
      await expect(panel).toHaveAttribute('data-span', '2x1')
      await expect(button).toHaveAttribute('data-chosen', 'true')
      await expectCellsWide(page, `grid-panel-${app}`, `grid-panel-${a}`, 2)
      await expect(page.getByTestId(`pinned-app-${viewKey}`).getByTestId('app-frame')).toHaveAttribute('data-phase', 'ready')
      await expectOverSlot(page, viewKey, page.getByTestId(`grid-slot-${app}`))
    })

    test('the app’s recommendation is the default; the Settings value overrides it and is the default for a new placement; the top bar overrides both', async ({
      page,
    }) => {
      const { pid, a, app } = await scene(page, { span: { cols: 2, rows: 1 } }, (_pid, a) => [{ kind: 'session', sessionId: a }])
      const panel = page.getByTestId(`grid-panel-${app}`)
      const button = page.getByTestId(`grid-span-${app}`)

      await dragRowToGrid(page, page.getByTestId(`app-row-${pid}/slider`), { panel: a, side: 'after' })
      await expect.poll(() => gridOrder(page)).toEqual([a, app])
      await expect(panel).toHaveAttribute('data-span', '2x1')
      await expect(button).not.toHaveAttribute('data-chosen')
      expect(await stored(page)).toEqual([
        { kind: 'session', sessionId: a },
        { kind: 'app', projectId: pid, appId: 'slider' },
      ])
      await page.getByTestId(`grid-remove-${app}`).click()
      await expect.poll(() => gridOrder(page)).toEqual([a])

      await page.getByTestId('open-settings').click()
      await page.getByTestId('settings-tab-apps').click()
      const row = page.getByTestId(`external-app-${pid}/slider`)
      await expect(row.getByTestId('external-app-span')).toHaveText('2×1')
      await expect(row.getByTestId('external-app-span')).not.toHaveAttribute('data-chosen')
      await row.getByTestId('external-app-span').click()
      await expect(page.getByTestId('external-app-span-default')).toBeDisabled()
      await expect(page.getByTestId('external-app-span-default')).toHaveText('Use the default: 2 × 1, as the mini app recommends')
      await page.getByTestId('external-app-span-cell-1x2').click()
      await expect(row.getByTestId('external-app-span')).toHaveText('1×2')
      await expect(row.getByTestId('external-app-span')).toHaveAttribute('data-chosen', 'true')
      await page.keyboard.press('Escape')
      await expect(page.getByTestId('settings')).toHaveCount(0)

      await dragRowToGrid(page, page.getByTestId(`app-row-${pid}/slider`), { panel: a, side: 'after' })
      await expect.poll(() => gridOrder(page)).toEqual([a, app])
      await expect(panel).toHaveAttribute('data-span', '1x2')
      await expect(button).toHaveText('1×2')
      await expect(button).not.toHaveAttribute('data-chosen')
      expect(await stored(page)).toEqual([
        { kind: 'session', sessionId: a },
        { kind: 'app', projectId: pid, appId: 'slider' },
      ])
      const s = await box(page, `grid-panel-${a}`)
      expect(Math.abs((await box(page, `grid-panel-${app}`)).height - (2 * s.height + 8))).toBeLessThanOrEqual(2)

      await page.reload()
      await expect(page.getByTestId('session-view')).toBeVisible()
      await useFixtureViews(page)
      await page.getByTestId('grid-button').click()
      await setApps(page, [slider(pid, { span: { cols: 2, rows: 1 } })])
      await expect(panel).toHaveAttribute('data-span', '1x2')
      await expect(button).not.toHaveAttribute('data-chosen')

      await pickSpan(page, `grid-span-${app}`, 2, 2)
      await expect(panel).toHaveAttribute('data-span', '2x2')
      await expect(button).toHaveAttribute('data-chosen', 'true')
      await button.click()
      await expect(page.getByTestId(`grid-span-${app}-default`)).toHaveText('Use the default: 1 × 2, from Settings')
      await page.keyboard.press('Escape')
      await pickDefault(page, `grid-span-${app}`)
      await expect(panel).toHaveAttribute('data-span', '1x2')
      await expect(button).not.toHaveAttribute('data-chosen')

      await page.getByTestId('open-settings').click()
      await page.getByTestId('settings-tab-apps').click()
      await pickDefault(page, 'external-app-span')
      await expect(row.getByTestId('external-app-span')).toHaveText('2×1')
      await page.keyboard.press('Escape')
      await expect(panel).toHaveAttribute('data-span', '2x1')
    })

    test('a spanning panel still moves by dragging, keeping its span, and the session panels stay one cell', async ({
      page,
    }) => {
      const { pid, a, b, app } = await scene(page, {}, (pid, a, b) => [
        { kind: 'session', sessionId: a },
        { kind: 'session', sessionId: b },
        { kind: 'app', projectId: pid, appId: 'slider', span: { cols: 2, rows: 1 } },
      ])
      const view = page.getByTestId(`pinned-app-grid:${pid}/slider`)
      await expect(view.getByTestId('app-frame')).toHaveAttribute('data-phase', 'ready')
      await expect(page.getByTestId(`grid-panel-${app}`)).toHaveAttribute('data-span', '2x1')
      await expect(page.getByTestId(`grid-panel-${a}`)).toHaveAttribute('data-span', '1x1')
      await expectCellsWide(page, `grid-panel-${app}`, `grid-panel-${a}`, 2)

      await dragGridPanel(page, app, a, 'before', view)
      expect(await gridOrder(page)).toEqual([app, a, b])
      expect(await stored(page)).toEqual([
        { kind: 'app', projectId: pid, appId: 'slider', span: { cols: 2, rows: 1 } },
        { kind: 'session', sessionId: a },
        { kind: 'session', sessionId: b },
      ])
      const top = await box(page, `grid-panel-${app}`)
      expect(top.y).toBeLessThan((await box(page, `grid-panel-${a}`)).y)
      await expectCellsWide(page, `grid-panel-${app}`, `grid-panel-${b}`, 2)
      await expectOverSlot(page, `grid:${pid}/slider`, page.getByTestId(`grid-slot-${app}`))

      await dragGridPanel(page, b, app, 'before')
      expect(await gridOrder(page)).toEqual([b, app, a])
      await expect(page.getByTestId(`grid-panel-${app}`)).toHaveAttribute('data-span', '2x1')
    })

    test('a span the window cannot hold is clamped, with a hint, and grows back when the window widens', async ({ page }) => {
      await page.setViewportSize({ width: 900, height: 800 })
      const { pid, a, app } = await scene(page, {}, (pid, a) => [
        { kind: 'session', sessionId: a },
        { kind: 'app', projectId: pid, appId: 'slider', span: { cols: 3, rows: 1 } },
      ])
      const panel = page.getByTestId(`grid-panel-${app}`)
      const button = page.getByTestId(`grid-span-${app}`)
      await expect(panel).toHaveAttribute('data-span', '1x1')
      await expectCellsWide(page, `grid-panel-${app}`, `grid-panel-${a}`, 1)
      expect((await box(page, `grid-panel-${app}`)).y).toBeGreaterThan((await box(page, `grid-panel-${a}`)).y)
      await expect(button).toHaveText('3×1')
      await expect(button).toHaveAttribute('data-clamped', 'true')
      await expect(button).toHaveAttribute('title', /This window fits 1 × 1, so it stands at that until there is room/)
      await button.click()
      await expect(page.getByTestId(`grid-span-${app}-room`)).toContainText('This window fits up to 1 × 1')
      await page.keyboard.press('Escape')
      expect(await gridOrder(page)).toEqual([a, app])
      expect(await stored(page)).toContainEqual({ kind: 'app', projectId: pid, appId: 'slider', span: { cols: 3, rows: 1 } })

      await page.setViewportSize({ width: 2000, height: 900 })
      await expect(panel).toHaveAttribute('data-span', '3x1')
      await expect(button).not.toHaveAttribute('data-clamped')
      await expectCellsWide(page, `grid-panel-${app}`, `grid-panel-${a}`, 3)
      await expectOverSlot(page, `grid:${pid}/slider`, page.getByTestId(`grid-slot-${app}`))
    })
  })
}
