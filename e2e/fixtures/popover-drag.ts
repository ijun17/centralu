import { expect, test, type Locator, type Page } from '@playwright/test'
import { newSession, setup } from './project-screen.js'

const drags = (page: Page) => page.evaluate(() => (window as any).__mock.windowDrags as number)
const resetDrags = (page: Page) => page.evaluate(() => ((window as any).__mock.windowDrags = 0))

async function pressOutside(page: Page) {
  const win = page.viewportSize()!
  await page.mouse.move(win.width / 2, win.height / 2)
  await page.mouse.down()
}

async function pressOn(page: Page, el: Locator) {
  const box = (await el.boundingBox())!
  await page.mouse.move(box.x + 4, box.y + box.height / 2)
  await page.mouse.down()
}

async function withUsage(page: Page) {
  await setup(page, ['/tmp/alpha'])
  await page.evaluate(() => {
    ;(window as any).__mock.usageState = {
      supported: true,
      usage: { plan: 'max', windows: [{ id: 'weekly_all', label: 'Weekly', percent: 41, resetsAt: null, scope: null }], daily: [] },
    }
  })
  await newSession(page, 'alpha')
  await expect(page.getByTestId('usage-donut-claude')).toBeVisible()
}

export function popoverDragTests(): void {
  test.describe('popovers inside a window drag region (#365)', () => {
    test('a press outside the usage dropdown closes it on the press and does not move the window', async ({ page }) => {
      await withUsage(page)
      await page.getByTestId('usage-donut-claude').click()
      await expect(page.getByTestId('usage-drop')).toBeVisible()
      await resetDrags(page)

      await pressOutside(page)
      await expect(page.getByTestId('usage-drop')).toBeHidden()
      expect(await drags(page)).toBe(0)
      await page.mouse.up()
    })

    test('a press inside the usage dropdown neither moves the window nor closes it', async ({ page }) => {
      await withUsage(page)
      await page.getByTestId('usage-donut-claude').click()
      const drop = page.getByTestId('usage-drop')
      await expect(drop).toBeVisible()
      await resetDrags(page)

      await pressOn(page, drop.locator('header h2'))
      await page.mouse.up()
      expect(await drags(page)).toBe(0)
      await expect(drop).toBeVisible()
    })

    test('the usage dropdown keeps switching donuts in one click and closing on Esc', async ({ page }) => {
      await withUsage(page)
      await expect(page.getByTestId('usage-donut-codex')).toBeVisible()
      await page.getByTestId('usage-donut-codex').click()
      await expect(page.getByTestId('usage-drop')).toContainText('Codex')
      await page.getByTestId('usage-donut-claude').click()
      await expect(page.getByTestId('usage-drop')).toContainText('Claude Code')
      await page.keyboard.press('Escape')
      await expect(page.getByTestId('usage-drop')).toBeHidden()
    })

    test('a press outside the inbox closes it on the press and does not move the window', async ({ page }) => {
      await setup(page, ['/tmp/alpha'])
      await page.getByTestId('counter').click()
      await expect(page.getByTestId('inbox')).toBeVisible()
      await resetDrags(page)

      await pressOutside(page)
      await expect(page.getByTestId('inbox')).toBeHidden()
      expect(await drags(page)).toBe(0)
      await page.mouse.up()
    })

    test('a press inside the inbox neither moves the window nor closes it, and Esc still closes it', async ({ page }) => {
      await setup(page, ['/tmp/alpha'])
      await page.getByTestId('counter').click()
      const inbox = page.getByTestId('inbox')
      await expect(inbox).toBeVisible()
      await resetDrags(page)

      await pressOn(page, page.getByTestId('inbox-empty'))
      await page.mouse.up()
      expect(await drags(page)).toBe(0)
      await expect(inbox).toBeVisible()
      await page.keyboard.press('Escape')
      await expect(inbox).toBeHidden()
    })

    test('the empty top bar still moves the window when no dropdown is open', async ({ page }) => {
      await setup(page, ['/tmp/alpha'])
      await resetDrags(page)
      const bar = (await page.getByTestId('app-header').boundingBox())!
      await page.mouse.move(bar.x + bar.width / 2, bar.y + bar.height / 2)
      await page.mouse.down()
      await page.mouse.up()
      expect(await drags(page)).toBe(1)
    })

    test('a press in the background task list does not move the window through the session header', async ({ page }) => {
      await setup(page, ['/tmp/alpha'])
      const id = await newSession(page, 'alpha')
      await page.evaluate(
        (sid) =>
          (window as any).__mock.emit({
            type: 'background_tasks',
            sessionId: sid,
            live: [{ id: 'bzztskv5d', kind: 'shell', description: 'sleep 191', stopsWithTurn: false, stoppable: true }],
          }),
        id,
      )
      await page.getByTestId('background-badge').click()
      const list = page.getByTestId('background-list')
      await expect(list).toBeVisible()
      await resetDrags(page)

      await pressOn(page, list.getByText('Background', { exact: true }))
      await page.mouse.up()
      expect(await drags(page)).toBe(0)
      await expect(list).toBeVisible()
    })
  })
}
