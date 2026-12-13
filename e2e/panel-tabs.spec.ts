import { expect, test, type Page } from '@playwright/test'
import { setup, newSession } from './fixtures/panel.js'
import { entrancesOver } from './fixtures/motion.js'
import { openMock } from './fixtures/mock-page.js'

async function tabOrder(page: Page): Promise<string[]> {
  return page.evaluate(() =>
    [...document.querySelectorAll<HTMLElement>('[data-testid^="evidence-tab-"]')].map((el) =>
      el.dataset.testid!.slice('evidence-tab-'.length),
    ),
  )
}

async function startTabDrag(page: Page, tab: string) {
  await page.evaluate((t: string) => {
    const w = window as never as { __dt?: DataTransfer }
    w.__dt = new DataTransfer()
    document
      .querySelector(`[data-testid="evidence-tab-${t}"]`)!
      .dispatchEvent(new DragEvent('dragstart', { dataTransfer: w.__dt, bubbles: true }))
  }, tab)
}

async function dropOnTab(page: Page, target: string, side: 'left' | 'right') {
  await page.evaluate(
    ({ to, where }: { to: string; where: string }) => {
      const dt = (window as never as { __dt?: DataTransfer }).__dt
      const el = document.querySelector(`[data-testid="evidence-tab-${to}"]`)!
      const r = el.getBoundingClientRect()
      const opts = {
        dataTransfer: dt,
        bubbles: true,
        cancelable: true,
        clientX: where === 'left' ? r.left + r.width * 0.2 : r.left + r.width * 0.8,
        clientY: r.top + r.height / 2,
      }
      el.dispatchEvent(new DragEvent('dragover', opts))
      el.dispatchEvent(new DragEvent('drop', opts))
    },
    { to: target, where: side },
  )
}

async function dropOnBodyBottom(page: Page) {
  await page.evaluate(() => {
    const dt = (window as never as { __dt?: DataTransfer }).__dt
    const el = document.querySelector('[data-testid="evidence-body-0"]')!
    const r = el.getBoundingClientRect()
    const opts = {
      dataTransfer: dt,
      bubbles: true,
      cancelable: true,
      clientX: r.left + r.width / 2,
      clientY: r.top + r.height * 0.8,
    }
    el.dispatchEvent(new DragEvent('dragover', opts))
    el.dispatchEvent(new DragEvent('drop', opts))
  })
}

test('the active tab\'s controls live in the tab strip, not in a second header', async ({ page }) => {
  await setup(page)
  await newSession(page, 'alpha', 'claude', 'task')

  const actions = page.getByTestId('evidence-actions')
  await page.getByTestId('evidence-tab-terminal').click()
  await expect(actions.getByTestId('terminal-add')).toBeVisible()

  await page.getByTestId('evidence-tab-files').click()
  await expect(actions.getByTestId('toggle-ignored')).toBeVisible()
  await expect(actions.getByTestId('terminal-add')).toHaveCount(0)
})

test('when the strip runs out of room the extra tabs fold into a … menu', async ({ page }) => {
  await setup(page)
  await newSession(page, 'alpha', 'claude', 'task')
  await page.getByTestId('evidence-tab-files').click()
  await expect(page.getByTestId('evidence-tab-terminal')).toBeVisible()

  await page.evaluate(() => (window as never as { __store: any }).__store.getState().setPanelWidth(280))

  const more = page.getByTestId('evidence-tabs-more')
  await expect(more).toBeVisible()
  await expect(page.getByTestId('evidence-tab-terminal')).toHaveCount(0)
  await expect(page.getByTestId('evidence-tab-files')).toBeVisible()

  await more.click()
  await page.getByTestId('evidence-overflow-tab-terminal').click()
  await expect(page.getByTestId('evidence-tab-terminal')).toBeVisible()
  await expect(page.getByTestId('evidence-actions').getByTestId('terminal-add')).toBeVisible()
})

test('the … menu hangs under its button in the body, moves by ↑ and ↓, and closes by a press outside or Escape', async ({ page }) => {
  await setup(page)
  await newSession(page, 'alpha', 'claude', 'task')
  await page.getByTestId('evidence-tab-files').click()
  await page.evaluate(() => (window as never as { __store: any }).__store.getState().setPanelWidth(240))
  const more = page.getByTestId('evidence-tabs-more')
  const list = page.getByTestId('evidence-tabs-overflow')

  await more.click()
  await expect(list).toBeVisible()
  await entrancesOver(list)
  expect(await list.evaluate((el) => el.parentElement === document.body)).toBe(true)
  const holder = await more.evaluate((el) => {
    const r = el.closest('div')!.getBoundingClientRect()
    return { bottom: r.bottom, left: r.left }
  })
  const box = (await list.boundingBox())!
  expect(Math.round(box.y - holder.bottom)).toBe(4)
  expect(Math.round(box.x)).toBe(Math.round(holder.left))

  await page.mouse.click(5, 5)
  await expect(list).toBeHidden()

  await more.focus()
  await page.keyboard.press('Enter')
  await expect(list).toBeVisible()
  await page.keyboard.press('Tab')
  const items = await list.getByRole('menuitem').evaluateAll((els) => els.map((el) => el.getAttribute('data-testid')))
  const focused = () => page.evaluate(() => document.activeElement?.getAttribute('data-testid'))
  expect(await focused()).toBe(items[0])
  await page.keyboard.press('ArrowUp')
  expect(await focused()).toBe(items.at(-1))
  await page.keyboard.press('Escape')
  await expect(list).toBeHidden()
  expect(await focused()).toBe('evidence-tabs-more')
})

test('tab order is dragged, and survives a relaunch — one arrangement for the whole app (#20)', async ({
  page,
}) => {
  await setup(page)
  await newSession(page, 'alpha', 'claude', 'task')
  expect(await tabOrder(page)).toEqual(['git', 'history', 'files', 'terminal'])

  await startTabDrag(page, 'terminal')
  await dropOnTab(page, 'git', 'left')
  await expect.poll(() => tabOrder(page)).toEqual(['terminal', 'git', 'history', 'files'])

  await openMock(page)
  await expect(page.getByTestId('add-project')).toBeVisible()
  await page.evaluate((p: string) => {
    ;(window as never as { __mock: any }).__mock.nextPickedDirectory = p
  }, '/tmp/alpha')
  await page.getByTestId('add-project').click()
  await expect(page.getByTestId('project-alpha')).toBeVisible()
  await newSession(page, 'alpha', 'claude', 'again')
  await expect.poll(() => tabOrder(page)).toEqual(['terminal', 'git', 'history', 'files'])
})

test('dragging a tab to the bottom half splits the panel — two tabs visible at once (#20)', async ({
  page,
}) => {
  await setup(page)
  await newSession(page, 'alpha', 'claude', 'task')

  await startTabDrag(page, 'files')
  await dropOnBodyBottom(page)

  await expect(page.getByTestId('evidence-git')).toBeVisible()
  await expect(page.getByTestId('file-tree')).toBeVisible()
  await expect(page.getByTestId('evidence-tabs-1')).toBeVisible()
  await expect(page.getByTestId('evidence-tabs-1').getByTestId('evidence-tab-files')).toBeVisible()
  expect(await tabOrder(page)).toEqual(['git', 'history', 'terminal', 'files'])
})

test('the boundary between two split panels is dragged to move it — it survives a relaunch, and a double-click resets it to 50/50', async ({ page }) => {
  await setup(page)
  await newSession(page, 'alpha', 'claude', 'task')
  await startTabDrag(page, 'files')
  await dropOnBodyBottom(page)
  await expect(page.getByTestId('evidence-tabs-1')).toBeVisible()

  const topHeight = () =>
    page.getByTestId('evidence-body-0').evaluate((el) => el.getBoundingClientRect().height)
  const before = await topHeight()

  const handle = page.getByTestId('panel-split-handle')
  const hb = (await handle.boundingBox())!
  await page.mouse.move(hb.x + hb.width / 2, hb.y + hb.height / 2)
  await page.mouse.down()
  await page.mouse.move(hb.x + hb.width / 2, hb.y + 120, { steps: 4 })
  await page.mouse.up()
  const split = () => page.evaluate(() => (window as any).__store.getState().panelSplit as number)
  await expect.poll(topHeight).toBeGreaterThan(before + 80)
  await expect.poll(split).toBeGreaterThan(0.6)
  const saved = await split()

  await openMock(page)
  await expect(page.getByTestId('add-project')).toBeVisible()
  await expect.poll(split).toBeCloseTo(saved, 5)

  await page.evaluate((p: string) => {
    ;(window as never as { __mock: any }).__mock.nextPickedDirectory = p
  }, '/tmp/alpha')
  await page.getByTestId('add-project').click()
  await newSession(page, 'alpha', 'claude', 'again')
  await page.getByTestId('panel-split-handle').dblclick()
  expect(await page.evaluate(() => (window as any).__store.getState().panelSplit)).toBe(0.5)
})

test('a tall top group never paints over the bottom group‘s tab strip', async ({ page }) => {
  await setup(page)
  await page.evaluate(() => {
    const m = (window as any).__mock
    m.gitState.files = Array.from({ length: 80 }, (_, i) => ({
      path: `src/f${i}.ts`,
      staged: false,
      status: 'M',
    }))
  })
  await newSession(page, 'alpha', 'claude', 'task')

  await startTabDrag(page, 'files')
  await dropOnBodyBottom(page)
  await expect(page.getByTestId('evidence-tabs-1')).toBeVisible()

  const hit = await page.evaluate(() => {
    const el = document.querySelector('[data-testid="evidence-tabs-1"]')!
    const r = el.getBoundingClientRect()
    return el.contains(document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2))
  })
  expect(hit).toBe(true)
})

test('dragging the bottom group‘s last tab back to the top strip closes the split (#20)', async ({
  page,
}) => {
  await setup(page)
  await newSession(page, 'alpha', 'claude', 'task')
  await startTabDrag(page, 'files')
  await dropOnBodyBottom(page)
  await expect(page.getByTestId('evidence-tabs-1')).toBeVisible()

  await startTabDrag(page, 'files')
  await dropOnTab(page, 'terminal', 'right')

  await expect(page.getByTestId('evidence-tabs-1')).toBeHidden()
  await expect.poll(() => tabOrder(page)).toEqual(['git', 'history', 'terminal', 'files'])
  await expect(page.getByTestId('file-tree')).toBeVisible()
  await expect(page.getByTestId('evidence-git')).toBeHidden()
})

test('⌘⇧1–4 keeps working after a reorder — the digit follows the tab, not the seat (#20)', async ({
  page,
}) => {
  await setup(page)
  await newSession(page, 'alpha', 'claude', 'task')

  await startTabDrag(page, 'terminal')
  await dropOnTab(page, 'git', 'left')
  await expect.poll(() => tabOrder(page)).toEqual(['terminal', 'git', 'history', 'files'])

  await page.keyboard.press('ControlOrMeta+Shift+Digit3')
  await expect(page.getByTestId('file-tree')).toBeVisible()

  await page.keyboard.press('ControlOrMeta+Shift+Digit4')
  await expect(page.getByTestId('evidence-terminal')).toBeVisible()

  await page.keyboard.press('ControlOrMeta+Shift+Digit1')
  await expect(page.getByTestId('evidence-git')).toBeVisible()
})
