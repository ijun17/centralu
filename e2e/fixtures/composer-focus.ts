import { expect, test, type Locator, type Page } from '@playwright/test'
import { fixtureViewHtml, startFixtureHost, type FixtureHost } from './app-views.js'
import { slider, setApps } from './grid-apps.js'
import { newSession, setup } from './project-screen.js'
import { openMock } from './mock-page.js'

const box = (page: Page) => page.getByTestId('prompt-input')

async function typing(page: Page): Promise<Locator> {
  await setup(page, ['/tmp/alpha'])
  await newSession(page, 'alpha')
  await box(page).click()
  await page.keyboard.type('a')
  await expect(box(page)).toHaveValue('a')
  return box(page)
}

export function composerFocusTests(): void {
  test.describe('the composer keeps the keyboard (#115)', () => {
    test('after the inbox is opened and closed from the keyboard', async ({ page }) => {
      const input = await typing(page)
      await page.keyboard.press('ControlOrMeta+i')
      await expect(page.getByTestId('inbox')).toBeVisible()
      await page.keyboard.press('Escape')
      await expect(page.getByTestId('inbox')).toBeHidden()
      await page.keyboard.type('b')
      await expect(input).toHaveValue('ab')
    })

    test('after the command palette is opened and dismissed', async ({ page }) => {
      const input = await typing(page)
      await page.keyboard.press('ControlOrMeta+k')
      await expect(page.getByTestId('palette-input')).toBeFocused()
      await page.keyboard.type('zzz')
      await page.keyboard.press('Escape')
      await expect(page.getByTestId('command-palette')).toBeHidden()
      await page.keyboard.type('b')
      await expect(input).toHaveValue('ab')
    })

    test('after one layer opens another: Git from the palette, then closed', async ({ page }) => {
      const input = await typing(page)
      await page.keyboard.press('ControlOrMeta+k')
      await expect(page.getByTestId('palette-input')).toBeFocused()
      await page.keyboard.type('Open Git')
      await page.keyboard.press('Enter')
      const overlay = page.getByTestId('overlay')
      await expect(overlay).toBeVisible()
      await expect.poll(() => page.evaluate(() => document.activeElement === document.body)).toBe(true)
      await overlay.click({ position: { x: 40, y: 120 } })
      await expect(input).not.toBeFocused()
      await page.keyboard.press('Escape')
      await expect(overlay).toBeHidden()
      await page.keyboard.type('b')
      await expect(input).toHaveValue('ab')
    })

    test('after the settings screen is opened from the composer, clicked in, and closed', async ({ page }) => {
      const input = await typing(page)
      await page.keyboard.press('Backspace')
      await page.keyboard.type('/settings')
      await page.keyboard.press('Escape')
      await page.keyboard.press('Enter')
      const settings = page.getByTestId('settings')
      await expect(settings).toBeVisible()
      await settings.locator('button').first().click()
      await page.keyboard.press('Escape')
      await expect(settings).toBeHidden()
      await page.keyboard.type('b')
      await expect(input).toHaveValue('b')
    })

    test('after the window is moved by its top bar', async ({ page }) => {
      const input = await typing(page)
      const bar = (await page.getByTestId('app-header').boundingBox())!
      await page.mouse.move(bar.x + bar.width / 2, bar.y + bar.height / 2)
      await page.mouse.down()
      await page.mouse.up()
      expect(await page.evaluate(() => (window as any).__mock.windowDrags)).toBe(1)
      await page.keyboard.type('b')
      await expect(input).toHaveValue('ab')
    })

    test.describe('an app view', () => {
      let fx: FixtureHost
      test.beforeAll(async () => {
        fx = await startFixtureHost({ 'slider ui://slider/main': { html: fixtureViewHtml() } })
      })
      test.afterAll(async () => {
        await fx?.close()
      })

      test('put out of sight without a click lets go of the keyboard', async ({ page }) => {
        await page.exposeFunction('__viewFrame', (appId: string, instanceId: string, opts: { projectId?: string | null; hostOrigin: string }) =>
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
        await openMock(page)
        await page.evaluate(() => {
          const w = window as any
          w.__mock.viewFrameProvider = (a: string, i: string, o: unknown) => w.__viewFrame(a, i, o)
          w.__mock.openViewProvider = (a: string, p: string | null) => w.__openView(a, p)
          w.__mock.nextPickedDirectory = '/tmp/alpha'
        })
        await page.getByTestId('add-project').click()
        await page.getByTestId('trust-ask-yes-alpha').click()
        const pid = await page.evaluate(() => Object.keys((window as any).__store.getState().projects)[0] as string)
        await setApps(page, [slider(pid)])
        const s = await newSession(page, 'alpha')

        await page.getByTestId(`app-row-${pid}/slider`).click()
        const section = page.getByTestId(`pinned-app-${pid}/slider`)
        await expect(section.getByTestId('app-frame')).toHaveAttribute('data-phase', 'ready')
        const view = section.getByTestId('app-frame-iframe').contentFrame().locator('iframe').contentFrame()
        await view.locator('body').evaluate((b) => {
          const field = document.createElement('input')
          field.id = 'field'
          b.append(field)
        })
        await view.locator('#field').click()
        await page.keyboard.type('x')
        await expect(view.locator('#field')).toHaveValue('x')

        await page.evaluate((id) => (window as any).__store.getState().focusSession(id), s)
        await expect(section).toHaveAttribute('data-mode', 'hidden')
        await page.keyboard.type('y')
        await expect(view.locator('#field')).toHaveValue('x')
        await page.keyboard.press('ControlOrMeta+k')
        await expect(page.getByTestId('command-palette')).toBeVisible()
      })
    })
  })

  test.describe('the keyboard is where the next keystroke goes (#528)', () => {
    async function demo(page: Page): Promise<void> {
      await page.goto('/?demo')
      await expect(page.getByTestId('session-name')).toHaveText('Finish the collapsed composer')
      await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur())
    }

    async function pick(page: Page, query: string, name: string): Promise<void> {
      await page.keyboard.press('ControlOrMeta+k')
      await expect(page.getByTestId('palette-input')).toBeFocused()
      await page.keyboard.type(query)
      await expect(page.locator('[data-testid^="palette-item-"]').first()).toContainText(name)
      await page.keyboard.press('Enter')
      await expect(page.getByTestId('command-palette')).toBeHidden()
      await expect(page.getByTestId('session-name')).toHaveText(name)
    }

    test('a session just created: its composer', async ({ page }) => {
      await setup(page, ['/tmp/alpha'])
      await newSession(page, 'alpha')
      await page.keyboard.type('first')
      await expect(box(page)).toHaveValue('first')
    })

    test('a session picked in the command palette: its composer', async ({ page }) => {
      await demo(page)
      await pick(page, 'optim', 'Optimize images')
      await page.keyboard.type('x')
      await expect(box(page)).toHaveValue('x')
    })

    test('a session picked in the palette while waiting on an approval: the card keeps its keys', async ({ page }) => {
      await demo(page)
      await pick(page, 'leftover', 'Clean up leftover processes')
      await expect(page.getByTestId('approval-card')).toBeVisible()
      await expect(box(page)).not.toBeFocused()
      await page.keyboard.press('y')
      await expect(page.getByTestId('approval-card')).toBeHidden()
      await expect(box(page)).toHaveValue('')
    })

    test('the typed Add machine form: its first field', async ({ page }) => {
      await demo(page)
      await page.getByTestId('open-settings').click()
      await page.getByTestId('settings-tab-machines').click()
      const name = page.getByTestId('machines-add-name')
      await expect(name).toBeVisible()
      await page.keyboard.type('Build box')
      await expect(name).toHaveValue('Build box')
    })
  })
}
