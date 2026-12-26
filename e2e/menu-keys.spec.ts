import { expect, test, type Locator, type Page } from '@playwright/test'
import { assistantSessionNow, assistantSessionRow, assistantWith } from './fixtures/assistant-sessions.js'
import { newSession, setup } from './fixtures/control.js'
import { startSession } from './fixtures/new-session.js'

const contextMenuOnFocus = (page: Page) =>
  page.evaluate(() => {
    const event = new MouseEvent('contextmenu', { bubbles: true, cancelable: true, button: 2, clientX: 5, clientY: 5 })
    document.activeElement!.dispatchEvent(event)
    return event.defaultPrevented
  })

const KEYS = {
  'Control and Return': (page: Page) => page.keyboard.press('Control+Enter'),
  'the system asking after a key': async (page: Page) => {
    await page.keyboard.press('Shift')
    expect(await contextMenuOnFocus(page)).toBe(true)
  },
  'both of them, the key first': async (page: Page) => {
    await page.keyboard.press('Control+Enter')
    expect(await contextMenuOnFocus(page)).toBe(true)
  },
  'both of them, the system first': async (page: Page) => {
    await page.keyboard.down('Control')
    expect(await contextMenuOnFocus(page)).toBe(true)
    await page.keyboard.press('Enter')
    await page.keyboard.up('Control')
  },
}

const items = (page: Page) => page.getByRole('menu').getByRole('menuitem')

async function expectKeyboardIsInside(page: Page, row: Locator) {
  await expect(page.getByRole('menu')).toHaveCount(1)
  await expect(items(page).first()).toBeFocused()
  await page.keyboard.press('ArrowDown')
  await expect(items(page).nth(1)).toBeFocused()
  await page.keyboard.press('Escape')
  await expect(page.getByRole('menu')).toHaveCount(0)
  await expect(row).toBeFocused()
}

async function twoSessions(page: Page) {
  await setup(page, { projects: ['/tmp/alpha'] })
  const first = await newSession(page, 'alpha', 'First')
  await newSession(page, 'alpha', 'In front')
  return first
}

async function aWorkingSessionOfTheAssistant(page: Page) {
  await assistantWith(page, 'alpha')
  await assistantSessionNow(page, 'alpha', 'working')
  await expect(assistantSessionRow(page, 'alpha')).toContainText('Working')
  return assistantSessionRow(page, 'alpha')
}

const ROWS = {
  "a session row's menu": async (page: Page) => page.getByTestId(`session-row-${await twoSessions(page)}`),
  "the menu of a row in the Assistant's panel": aWorkingSessionOfTheAssistant,
}

for (const [menu, rowOf] of Object.entries(ROWS))
  for (const [name, press] of Object.entries(KEYS))
    test(`the keyboard opens ${menu}, goes into it and comes back: ${name} (#3236)`, async ({ page }) => {
      const row = await rowOf(page)
      await row.focus()
      await press(page)
      await expectKeyboardIsInside(page, row)
      await press(page)
      await expectKeyboardIsInside(page, row)
      await expect(row).not.toHaveAttribute('aria-current')
    })

test("the archive question a key opened in the Assistant's panel gives its row the keyboard back (#3236)", async ({ page }) => {
  const row = await aWorkingSessionOfTheAssistant(page)
  await row.focus()
  await page.keyboard.press('Control+Enter')
  await expect(items(page).first()).toBeFocused()
  await page.keyboard.press('ArrowDown')
  await page.keyboard.press('Enter')
  await expect(page.getByTestId('confirm-delete')).toBeVisible()
  await expect(page.getByRole('menu')).toHaveCount(0)
  await page.keyboard.press('Escape')
  await expect(page.getByTestId('confirm-delete')).toHaveCount(0)
  await expect(row).toBeFocused()
})

test('the key held down opens the menu and presses nothing in it (#3236)', async ({ page }) => {
  const id = await twoSessions(page)
  const row = page.getByTestId(`session-row-${id}`)
  await row.focus()
  await page.keyboard.down('Control')
  await page.keyboard.down('Enter')
  await expect(items(page).first()).toBeFocused()
  await page.keyboard.down('Enter')
  await page.keyboard.up('Control')
  await page.keyboard.down('Enter')
  await page.keyboard.up('Enter')
  await expectKeyboardIsInside(page, row)
})

test('a press on the row closes the menu a key opened, and a later request without a key is heard (#3236)', async ({ page }) => {
  const id = await twoSessions(page)
  const row = page.getByTestId(`session-row-${id}`)
  await row.focus()
  await page.keyboard.press('Control+Enter')
  await expect(items(page).first()).toBeFocused()
  await row.click()
  await expect(page.getByRole('menu')).toHaveCount(0)
  await expect(page.getByTestId('session-name')).toHaveText('First')
  await row.focus()
  await page.keyboard.press('Control+Enter')
  await expect(items(page).first()).toBeFocused()
  await page.getByTestId('prompt-input').click()
  await expect(page.getByRole('menu')).toHaveCount(0)
  await row.focus()
  expect(await contextMenuOnFocus(page)).toBe(true)
  await expectKeyboardIsInside(page, row)
})

test("a project's name has the same key (#3236)", async ({ page }) => {
  await twoSessions(page)
  const project = page.getByTestId('project-header-alpha')
  await project.focus()
  await page.keyboard.press('Control+Enter')
  await expect(page.getByTestId('project-menu-open-alpha')).toBeVisible()
  await expectKeyboardIsInside(page, project)
})

test('a name field an item opens keeps the keyboard (#3236)', async ({ page }) => {
  const id = await twoSessions(page)
  const row = page.getByTestId(`session-row-${id}`)
  await row.focus()
  await page.keyboard.press('Control+Enter')
  await expect(items(page).first()).toBeFocused()
  await page.getByTestId(`rename-session-${id}`).focus()
  await page.keyboard.press('Enter')
  const field = page.getByTestId(`session-name-input-${id}`)
  await expect(field).toBeFocused()
  await expect(page.getByRole('menu')).toHaveCount(0)
  await expect(field).toBeFocused()
  await page.keyboard.press('Control+Enter')
  await expect(page.getByRole('menu')).toHaveCount(0)
})

test('a dialog an item opens has the keyboard, and the row has it back afterwards (#3236)', async ({ page }) => {
  const id = await twoSessions(page)
  const row = page.getByTestId(`session-row-${id}`)
  await row.focus()
  await page.keyboard.press('Control+Enter')
  await expect(items(page).first()).toBeFocused()
  await page.getByTestId(`handoff-session-${id}`).focus()
  await page.keyboard.press('Enter')
  const dialog = page.getByRole('dialog')
  await expect(dialog).toBeVisible()
  await expect(page.getByRole('menu')).toHaveCount(0)
  await expect.poll(() => dialog.evaluate((el) => el.contains(document.activeElement))).toBe(true)
  await page.keyboard.press('Escape')
  await expect(dialog).toHaveCount(0)
  await expect(row).toBeFocused()
})

test('the pointer still opens the menu where it is, and leaves the keyboard alone (#3236)', async ({ page }) => {
  const id = await twoSessions(page)
  const row = page.getByTestId(`session-row-${id}`)
  await row.focus()
  await page.keyboard.press('Shift')
  const box = (await row.boundingBox())!
  await page.mouse.click(box.x + 40, box.y + 5, { button: 'right' })
  const menu = page.getByTestId(`session-menu-open-${id}`)
  await expect(menu).toBeVisible()
  await expect(items(page).first()).not.toBeFocused()
  await expect.poll(async () => Math.round((await menu.boundingBox())!.x - box.x)).toBe(40)
})

test("the file tree's rows have the same key (#3236)", async ({ page }) => {
  await setup(page, { projects: ['/tmp/alpha'] })
  await page.evaluate(() => {
    ;(window as any).__mock.fsState.entries[''] = [{ name: 'a.ts', path: 'a.ts', isDir: false, ignored: false }]
  })
  await startSession(page, 'alpha')
  await page.getByTestId('evidence-tab-files').click()
  const file = page.getByTestId('file-a.ts')
  await file.focus()
  await page.keyboard.press('Control+Enter')
  await expect(page.getByTestId('file-menu')).toBeVisible()
  await expectKeyboardIsInside(page, file)
})
