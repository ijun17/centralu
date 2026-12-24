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
      if (style.textOverflow !== 'ellipsis' || !el.checkVisibility() || el.matches('[data-name-and-note] > :not(:first-child), [data-name-and-note="any-length"] *')) continue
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

test('two rows with one long title keep the notes that tell them apart, and the name is cut (#3046)', async ({ page }) => {
  await setup(page, { projects: ['/tmp/alpha', '/tmp/a-project-with-a-name-longer-than-its-share'] })
  const sessions = [await startSession(page, 'alpha'), await startSession(page, 'a-project-with-a-name-longer-than-its-share')]
  await page.evaluate((ids) => {
    const store = (window as any).__store
    const all = store.getState().sessions
    store.setState({ sessions: { ...all, ...Object.fromEntries(ids.map((id) => [id, { ...all[id], name: 'Find out why the nightly import stops halfway and says nothing about it in the log' }])) } })
  }, sessions)
  await page.keyboard.press('ControlOrMeta+k')
  await page.getByTestId('palette-input').fill('nightly import')
  const rows = page.getByTestId('palette-item-session')
  await expect(rows).toHaveCount(2)
  const widths = () =>
    rows.evaluateAll((all) =>
      all.map((row) => {
        const [name, share] = row.querySelector('[data-name-and-note]')!.children as unknown as HTMLElement[]
        const note = share!.firstElementChild as HTMLElement
        return { project: note.textContent, share: Math.round(share!.offsetWidth), whole: note.scrollWidth <= note.clientWidth, nameCut: name!.scrollWidth > name!.clientWidth, inside: share!.getBoundingClientRect().right <= row.getBoundingClientRect().right }
      }).sort((a, b) => a.share - b.share),
    )
  for (const width of [600, 420]) {
    await page.setViewportSize({ width, height: 700 })
    await expect.poll(widths, `${width} px`).toEqual([
      { project: 'alpha', share: expect.any(Number), whole: true, nameCut: true, inside: true },
      { project: 'a-project-with-a-name-longer-than-its-share', share: 144, whole: false, nameCut: true, inside: true },
    ])
  }
})

test('the heads of the agent models stand over their columns, or leave with them (#3046)', async ({ page }) => {
  await setup(page, { projects: ['/tmp/alpha'] })
  await page.getByTestId('open-settings').click()
  await page.getByTestId('settings-tab-agents').click()
  const card = page.getByTestId('settings-agent-models-claude')
  const lines = () =>
    card.evaluate((el) => {
      const leftOf = (part: Element) => (part.checkVisibility() ? Math.round(part.getBoundingClientRect().left) : null)
      const [name, model, effort] = [...el.querySelectorAll('span')].slice(0, 3)
      return { heads: leftOf(model!), select: leftOf(el.querySelector('select')!), sameLine: Math.abs(name!.getBoundingClientRect().top - effort!.getBoundingClientRect().top) < 10 }
    })
  for (const [width, together] of [[1000, true], [800, true], [720, false], [560, false], [420, false]] as const) {
    await page.setViewportSize({ width, height: 700 })
    await expect.poll(async () => { const { heads, select, sameLine } = await lines(); return together ? heads === select && sameLine : heads === null }, `${width} px`).toBe(true)
  }
})
