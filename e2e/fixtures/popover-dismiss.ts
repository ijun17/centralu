import { expect, test, type Page } from '@playwright/test'
import { newSession, setup } from './project-screen.js'

/**
 * How popovers and menus go away (#428), now one rule (`useDismiss`): Escape closes the innermost open thing and
 * nothing behind it; the window losing focus closes it (a click into an app's view takes focus out of this document
 * without a mousedown); Escape gives focus back to the button that opened it.
 *
 * Before, each of seven popovers had its own copy: the sidebar's menu let Escape reach the inbox behind it, and only the
 * span picker closed on blur or gave focus back.
 *
 * A function because it runs in Chromium and in WebKit (popover-dismiss-webkit.spec.ts): the desktop app is WKWebView,
 * where a click does not focus a button.
 */

/** What the window does when focus goes into an app's view or to another application */
const leaveWindow = (page: Page) => page.evaluate(() => window.dispatchEvent(new Event('blur')))

const focusedTestId = (page: Page) => page.evaluate(() => document.activeElement?.getAttribute('data-testid') ?? null)

async function withBackgroundTask(page: Page) {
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
  await expect(page.getByTestId('background-badge')).toBeVisible()
}

export function popoverDismissTests(): void {
  test.describe('popover dismissal (#428)', () => {
    test('the inbox opening over the sidebar menu closes the menu, so Escape closes the inbox on top', async ({ page }) => {
      await setup(page, ['/tmp/alpha'])
      await page.getByTestId('project-menu-alpha').click()
      await expect(page.getByTestId('project-menu-open-alpha')).toBeVisible()
      // The inbox opens by key, since its backdrop would take a click meant for the sidebar
      await page.keyboard.press('ControlOrMeta+i')
      await expect(page.getByTestId('inbox')).toBeVisible()
      // A menu left open under it would take Escape first (store/layers.ts coveringLayerOpened)
      await expect(page.getByTestId('project-menu-open-alpha')).toHaveCount(0)

      await page.keyboard.press('Escape')
      await expect(page.getByTestId('inbox')).toHaveCount(0)
    })

    test('Escape gives focus back to the button that opened the sidebar menu', async ({ page }) => {
      await setup(page, ['/tmp/alpha'])
      await page.getByTestId('project-menu-alpha').click()
      await expect(page.getByTestId('project-menu-open-alpha')).toBeVisible()
      await page.keyboard.press('Escape')
      await expect(page.getByTestId('project-menu-open-alpha')).toBeHidden()
      expect(await focusedTestId(page)).toBe('project-menu-alpha')
    })

    test('Tab goes from the button into the sidebar menu, and Shift+Tab back (the menu is drawn into the body, #1531)', async ({ page }) => {
      await setup(page, ['/tmp/alpha'])
      await page.getByTestId('project-menu-alpha').focus()
      await page.keyboard.press('Enter')
      await expect(page.getByTestId('project-menu-open-alpha')).toBeVisible()
      await page.keyboard.press('Tab')
      expect(await focusedTestId(page)).toBe('new-session-alpha')
      await page.keyboard.press('Tab')
      expect(await focusedTestId(page)).not.toBe('project-menu-alpha')
      await page.keyboard.press('Shift+Tab')
      expect(await focusedTestId(page)).toBe('new-session-alpha')
      await page.keyboard.press('Shift+Tab')
      expect(await focusedTestId(page)).toBe('project-menu-alpha')
      await expect(page.getByTestId('project-menu-open-alpha')).toBeVisible()
    })

    test('↑ and ↓ move between the sidebar menu’s items, round at the ends (Menu)', async ({ page }) => {
      await setup(page, ['/tmp/alpha'])
      await page.getByTestId('project-menu-alpha').focus()
      await page.keyboard.press('Enter')
      await expect(page.getByTestId('project-menu-open-alpha')).toBeVisible()
      await page.keyboard.press('Tab')
      expect(await focusedTestId(page)).toBe('new-session-alpha')
      const items = await page.getByTestId('project-menu-open-alpha').getByRole('menuitem').evaluateAll((els) => els.map((el) => el.getAttribute('data-testid')))
      expect(items.length).toBeGreaterThan(2)
      for (const id of [...items.slice(1), items[0]]) {
        await page.keyboard.press('ArrowDown')
        expect(await focusedTestId(page)).toBe(id)
      }
      await page.keyboard.press('ArrowUp')
      expect(await focusedTestId(page)).toBe(items.at(-1))
      await page.keyboard.press('Escape')
      await expect(page.getByTestId('project-menu-open-alpha')).toBeHidden()
      expect(await focusedTestId(page)).toBe('project-menu-alpha')
    })

    test('the sidebar menu closes when the window loses focus', async ({ page }) => {
      await setup(page, ['/tmp/alpha'])
      await page.getByTestId('project-menu-alpha').click()
      await expect(page.getByTestId('project-menu-open-alpha')).toBeVisible()
      await leaveWindow(page)
      await expect(page.getByTestId('project-menu-open-alpha')).toBeHidden()
    })

    test('a window too short for the sidebar menu caps it and scrolls inside, instead of running off the bottom', async ({ page }) => {
      await page.setViewportSize({ width: 1100, height: 150 })
      await setup(page, ['/tmp/alpha'])
      await page.getByTestId('project-menu-alpha').click()
      const menu = page.getByTestId('project-menu-open-alpha')
      await expect(menu).toBeVisible()
      const box = (await menu.boundingBox())!
      expect(box.y).toBeGreaterThanOrEqual(0)
      expect(box.y + box.height).toBeLessThanOrEqual(150)
      expect(await menu.evaluate((el) => el.scrollHeight > el.clientHeight)).toBe(true)
    })

    test('the background list closes when the window loses focus, and Escape gives focus back to its button', async ({ page }) => {
      await withBackgroundTask(page)
      await page.getByTestId('background-badge').click()
      await expect(page.getByTestId('background-list')).toBeVisible()
      await leaveWindow(page)
      await expect(page.getByTestId('background-list')).toBeHidden()

      await page.getByTestId('background-badge').click()
      await expect(page.getByTestId('background-list')).toBeVisible()
      await page.keyboard.press('Escape')
      await expect(page.getByTestId('background-list')).toBeHidden()
      expect(await focusedTestId(page)).toBe('background-badge')
    })

    test('the session settings menu closes when the window loses focus, and Escape gives focus back to its button', async ({ page }) => {
      await setup(page, ['/tmp/alpha'])
      await newSession(page, 'alpha')
      await page.getByTestId('settings-open').click()
      await expect(page.getByTestId('settings-menu')).toBeVisible()
      await leaveWindow(page)
      await expect(page.getByTestId('settings-menu')).toBeHidden()

      await page.getByTestId('settings-open').click()
      await expect(page.getByTestId('settings-menu')).toBeVisible()
      await page.keyboard.press('Escape')
      await expect(page.getByTestId('settings-menu')).toBeHidden()
      expect(await focusedTestId(page)).toBe('settings-open')
    })

    test('Escape leaves the keyboard in the composer when that is where the person was typing', async ({ page }) => {
      await setup(page, ['/tmp/alpha'])
      await newSession(page, 'alpha')
      await page.getByTestId('settings-open').click()
      await expect(page.getByTestId('settings-menu')).toBeVisible()
      await page.getByTestId('prompt-input').focus()
      await page.keyboard.press('Escape')
      await expect(page.getByTestId('settings-menu')).toBeHidden()
      expect(await focusedTestId(page)).toBe('prompt-input')
    })
  })
}
