import { expect, test, type Page } from '@playwright/test'
import { TEXT_SIZES } from '@cc/protocol'
import { setup } from './fixtures/control.js'
import { startSession } from './fixtures/new-session.js'

test.use({ launchOptions: { ignoreDefaultArgs: ['--hide-scrollbars'] } })

const LONG_NOTE = 'a description that is longer than the whole row of the menu it stands in'

async function cutNames(page: Page, within: string, where: string): Promise<{ read: number; cut: string[] }> {
  const box = page.getByTestId(within)
  await expect(box).toBeVisible()
  await expect.poll(() => box.evaluate((el) => el.getAnimations({ subtree: true }).filter((a) => a.effect?.getTiming().iterations !== Infinity).length)).toBe(0)
  return box.evaluate((root, screen) => {
    const cut: string[] = []
    let read = 0
    for (const el of root.querySelectorAll<HTMLElement>('*')) {
      const style = getComputedStyle(el)
      if (style.textOverflow !== 'ellipsis' || !el.checkVisibility() || el.matches('[data-name-and-note] > :not(:first-child)')) continue
      const words = document.createRange()
      words.selectNodeContents(el)
      const row = el.closest<HTMLElement>('[data-name-and-note]') ?? el.parentElement!
      const lost = words.getBoundingClientRect().width - el.getBoundingClientRect().width + parseFloat(style.paddingLeft) + parseFloat(style.paddingRight)
      read++
      if (lost > 0.02) cut.push(`${screen}: "${el.textContent}" is cut by ${lost.toFixed(2)} px in the row "${row.innerText.replace(/\s*\n\s*/g, ' | ')}"`)
    }
    return { read, cut }
  }, where)
}

for (const textSize of [TEXT_SIZES[0], TEXT_SIZES.at(-1)!])
  test(`no name of ours is cut in the menus and Settings at text size ${textSize} (#3046)`, async ({ page }) => {
    await setup(page, { projects: ['/tmp/alpha'] })
    await startSession(page, 'alpha')
    await page.evaluate((size) => (window as any).__store.getState().setPrefs({ textSize: size }), textSize)
    await expect.poll(() => page.evaluate(() => Number(getComputedStyle(document.documentElement).zoom))).toBeCloseTo(textSize)
    const found: { read: number; cut: string[] }[] = []
    const look = async (within: string, where = within) => found.push(await cutNames(page, within, where))

    await page.getByTestId('settings-open').click()
    await page.getByTestId('settings-model-opus').click()
    const menu = page.getByTestId('settings-menu')
    await expect.poll(() => menu.locator('.overflow-y-auto').evaluate((el) => (el as HTMLElement).offsetWidth - el.clientWidth)).toBeGreaterThan(0)
    await look('settings-menu')
    await menu.evaluate((el, note) => el.querySelectorAll('[data-name-and-note] > :nth-child(2)').forEach((n) => (n.textContent = note)), LONG_NOTE)
    await look('settings-menu', 'settings-menu with long notes')
    await page.keyboard.press('Escape')

    const openShortcuts = async () => {
      await page.keyboard.press('ControlOrMeta+k')
      await look('palette-panel')
      await page.getByTestId('palette-input').fill('Keyboard shortcuts')
      await page.getByTestId('palette-item-action').first().click()
    }
    await openShortcuts()
    await look('palette-shortcuts')
    await page.getByTestId('palette-shortcuts-back').click()
    await page.getByTestId('palette-input').press('Escape')

    await page.getByTestId('open-settings').click()
    const tabs = page.getByTestId('settings-nav').getByTestId(/^settings-tab-/)
    await expect(tabs.first()).toBeVisible()
    for (const tab of await tabs.all()) {
      await tab.click()
      await look('settings-panel', (await tab.getAttribute('data-testid'))!)
    }

    await page.setViewportSize({ width: 420, height: 700 })
    await page.getByTestId('settings-tab-agents').click()
    await look('settings-panel', 'settings-tab-agents in a narrow window')
    await page.keyboard.press('Escape')
    await openShortcuts()
    await look('palette-shortcuts', 'palette-shortcuts in a narrow window')

    expect(found.flatMap((f) => f.cut)).toEqual([])
    expect(found.slice(0, 3).every((f) => f.read > 2), JSON.stringify(found.map((f) => f.read))).toBe(true)
  })
