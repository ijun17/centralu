import { expect, test, type Page } from '@playwright/test'
import { newSession, setup } from './project-screen.js'

const leaveWindow = (page: Page) => page.evaluate(() => window.dispatchEvent(new Event('blur')))

const focusedTestId = (page: Page) => page.evaluate(() => document.activeElement?.getAttribute('data-testid') ?? null)

const pressesFocusNoButton = (page: Page) =>
  page.evaluate(() => {
    window.addEventListener('mousedown', (e) => {
      if (!(e.target as Element).closest('button')) return
      e.preventDefault()
      ;(document.activeElement as HTMLElement).blur()
    })
  })

const windowLeavesAndReturns = (page: Page) =>
  page.evaluate(() => {
    const holder = document.activeElement!
    holder.dispatchEvent(new FocusEvent('focusout', { bubbles: true }))
    holder.dispatchEvent(new FocusEvent('focusin', { bubbles: true }))
  })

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
      await page.keyboard.press('ControlOrMeta+i')
      await expect(page.getByTestId('inbox')).toBeVisible()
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
      await expect(page.getByTestId('background-list')).toBeFocused()
      await leaveWindow(page)
      await expect(page.getByTestId('background-list')).toBeHidden()
      expect(await focusedTestId(page)).toBe('background-badge')

      await page.getByTestId('background-badge').click()
      await expect(page.getByTestId('background-list')).toBeVisible()
      await page.keyboard.press('Escape')
      await expect(page.getByTestId('background-list')).toBeHidden()
      expect(await focusedTestId(page)).toBe('background-badge')
    })

    test('the background list gives focus back to its button where a click does not focus one, as on a Mac (#2953)', async ({ page }) => {
      await withBackgroundTask(page)
      await page.getByTestId('prompt-input').focus()
      await pressesFocusNoButton(page)
      await page.getByTestId('background-badge').click()
      await expect(page.getByTestId('background-list')).toBeFocused()
      await leaveWindow(page)
      await expect(page.getByTestId('background-list')).toBeHidden()
      expect(await focusedTestId(page)).toBe('background-badge')
    })

    test('focus that a closing layer gives back opens no tooltip, and Tab to the same button does (#3117)', async ({ page }) => {
      await setup(page, ['/tmp/alpha'])
      await newSession(page, 'alpha')
      await page.getByTestId('prompt-input').focus()
      await pressesFocusNoButton(page)
      const ring = page.getByTestId('usage-donut-claude')
      const usage = page.getByTestId('usage-drop')
      const beside = [690, 300] as const

      await ring.click()
      await expect(usage).toBeFocused()
      await page.mouse.click(...beside)
      await expect(usage).toBeHidden()

      await page.getByTestId('search-button').click()
      await expect(page.getByTestId('palette-input')).toBeFocused()
      await page.mouse.click(...beside)
      await expect(page.getByTestId('command-palette')).toBeHidden()
      await expect(page.getByTestId('prompt-input')).toBeFocused()
      await expect(page.getByRole('tooltip')).toHaveCount(0)

      await ring.click()
      await expect(usage).toBeFocused()
      await page.mouse.move(...beside)
      await page.keyboard.press('Escape')
      await expect(usage).toBeHidden()
      await expect(ring).toBeFocused()
      await expect(page.getByRole('tooltip')).toHaveCount(0)

      await page.keyboard.press('Tab')
      await page.keyboard.press('Shift+Tab')
      await expect(ring).toBeFocused()
      await expect(page.getByTestId('usage-donut-tip-claude')).toBeVisible()

      await windowLeavesAndReturns(page)
      await expect(ring).toBeFocused()
      await expect(page.getByRole('tooltip')).toHaveCount(0)
    })

    test('where touch is the main pointer, closing the search puts the keyboard on no text field (#3119)', async ({ page }) => {
      await setup(page, ['/tmp/alpha'])
      await newSession(page, 'alpha')
      await page.getByTestId('prompt-input').focus()
      await pressesFocusNoButton(page)
      await page.evaluate(() => {
        const asked = window.matchMedia.bind(window)
        window.matchMedia = (query) => asked(query === '(pointer: coarse)' ? 'all' : query)
      })
      const searchClosesOnNothing = async () => {
        await page.getByTestId('search-button').click()
        await expect(page.getByTestId('palette-input')).toBeFocused()
        await page.mouse.click(690, 300)
        await expect(page.getByTestId('command-palette')).toBeHidden()
        expect(await page.evaluate(() => document.activeElement === document.body)).toBe(true)
      }
      await searchClosesOnNothing()

      await page.getByTestId('prompt-input').focus()
      await page.evaluate(() => {
        const pressed = document.body.appendChild(document.createElement('button'))
        pressed.focus()
        pressed.remove()
      })
      await searchClosesOnNothing()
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
