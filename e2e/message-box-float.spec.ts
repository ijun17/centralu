import { expect, test, type Page } from '@playwright/test'
import { distanceFromBottom, newSession, nextFrames, seedLongChat, setup } from './fixtures/control.js'
import { openGrid } from './fixtures/panel.js'

const stream = (page: Page) => page.getByTestId('chat-stream')
const card = (page: Page) => page.getByTestId('input-dropzone')

const lastRowAboveCard = (page: Page) =>
  page.evaluate(() => {
    const rows = [...document.querySelectorAll('[data-testid=chat-stream] [data-index]')]
    const last = Math.max(...rows.map((r) => r.getBoundingClientRect().bottom))
    return last <= document.querySelector('[data-testid=input-dropzone]')!.getBoundingClientRect().top
  })

const LINES = Array.from({ length: 6 }, (_, i) => `line ${i + 1}`).join('\n')

async function longChat(page: Page) {
  await setup(page, { projects: ['/tmp/alpha'] })
  const sid = await newSession(page, 'alpha')
  await seedLongChat(page, sid)
  await expect.poll(() => distanceFromBottom(stream(page))).toBeLessThan(2)
  return sid
}

test('at the end, the last row stays above the message box while the box grows and shrinks (#3086)', async ({ page }) => {
  await longChat(page)
  await expect.poll(() => lastRowAboveCard(page)).toBe(true)
  const low = (await card(page).boundingBox())!.height

  await page.getByTestId('prompt-input').fill(LINES)
  await expect.poll(async () => (await card(page).boundingBox())!.height).toBeGreaterThan(low + 80)
  await nextFrames(page)
  expect(await distanceFromBottom(stream(page))).toBeLessThan(2)
  expect(await lastRowAboveCard(page)).toBe(true)

  await page.getByTestId('prompt-input').fill('')
  await expect.poll(async () => (await card(page).boundingBox())!.height).toBe(low)
  await nextFrames(page)
  expect(await distanceFromBottom(stream(page))).toBeLessThan(2)
  expect(await lastRowAboveCard(page)).toBe(true)
})

test('beside the message box and under it, the conversation takes the wheel and the pointer; on the box, the box does (#3086)', async ({ page }) => {
  await longChat(page)
  const box = (await card(page).boundingBox())!
  const hits = (x: number, y: number, testId: string) =>
    page.evaluate(([px, py, id]) => !!document.elementFromPoint(px, py)?.closest(`[data-testid="${id}"]`), [x, y, testId] as const)
  const middle = box.y + box.height / 2
  expect(await hits(box.x - 8, middle, 'chat-stream')).toBe(true)
  expect(await hits(box.x + box.width / 2, box.y + box.height + 6, 'chat-stream')).toBe(true)
  expect(await hits(box.x + box.width / 2, middle, 'input-dropzone')).toBe(true)

  await page.mouse.move(box.x + box.width / 2, middle)
  await page.mouse.wheel(0, -400)
  await nextFrames(page, 6)
  expect(await distanceFromBottom(stream(page))).toBeLessThan(2)
  await page.mouse.move(box.x - 8, middle)
  await page.mouse.wheel(0, -400)
  await expect.poll(() => distanceFromBottom(stream(page))).toBeGreaterThan(200)
})

test('Page Down leaves no row unseen behind the message box (#3086)', async ({ page }) => {
  await longChat(page)
  await page.setViewportSize({ width: 900, height: 600 })
  await stream(page).evaluate((el) => (el.scrollTop = 0))
  await stream(page).click({ position: { x: 4, y: 200 } })
  await nextFrames(page, 6)
  const before = await stream(page).evaluate((el) => el.scrollTop)
  const seen = await page.evaluate(() => {
    const at = (id: string) => document.querySelector(`[data-testid="${id}"]`)!.getBoundingClientRect()
    return at('input-dropzone').top - at('chat-stream').top
  })
  await page.keyboard.press('PageDown')
  let was = -1
  await expect.poll(async () => { const now = await stream(page).evaluate((el) => el.scrollTop); const still = now === was && now > before; was = now; return still }).toBe(true)
  expect(was - before).toBeLessThanOrEqual(seen)
})

test('in the narrowest grid panel every control stays whole in the one row, and the model gives way (#3086)', async ({ page }) => {
  await setup(page, { projects: ['/tmp/alpha'] })
  const a = await newSession(page, 'alpha')
  const b = await newSession(page, 'alpha')
  await openGrid(page, [a, b])
  await page.setViewportSize({ width: 380, height: 800 })
  await page.evaluate(
    ([id]) => {
      const store = (window as any).__store
      const s = store.getState().sessions
      const context = { used: 230_000, window: 1_000_000, exactness: 'exact' }
      store.setState({ sessions: { ...s, [id]: { ...s[id], context, model: 'a-model-with-a-rather-long-name', worktree: { path: '/tmp/w', branch: 'feature/a-long-branch-name' } } } })
    },
    [a] as const,
  )
  const panel = page.getByTestId(`grid-panel-${a}`)
  await expect.poll(() => panel.evaluate((el) => innerWidth - el.getBoundingClientRect().width)).toBeLessThan(20)
  await expect(panel.getByTestId('context-gauge')).toContainText('23%')
  const { outer, row } = await panel.evaluate((el) => {
    const at = (id: string) => {
      const r = el.querySelector(`[data-testid="${id}"]`)!.getBoundingClientRect()
      return { id, left: r.left, right: r.right, middle: r.top + r.height / 2 }
    }
    return { outer: at('input-dropzone'), row: ['settings-open', 'context-gauge', 'attach-open', 'send'].map(at) }
  })
  let left = outer.left
  for (const r of row) {
    expect(r.right - r.left, r.id).toBeGreaterThanOrEqual(20)
    expect(r.left, r.id).toBeGreaterThanOrEqual(left)
    expect(Math.abs(r.middle - row[3]!.middle), r.id).toBeLessThan(4)
    left = r.right
  }
  expect(left).toBeLessThanOrEqual(outer.right)
})

test('a tall message box in a short grid panel stays under the panel’s header, whose buttons take the press (#3086)', async ({ page }) => {
  await setup(page, { projects: ['/tmp/alpha'] })
  const a = await newSession(page, 'alpha')
  const b = await newSession(page, 'alpha')
  await openGrid(page, [a, b])
  await page.setViewportSize({ width: 1280, height: 320 })
  const panel = page.getByTestId(`grid-panel-${a}`)
  await panel.getByTestId('prompt-input').fill(`${LINES}\n${LINES}`)
  await page.evaluate((id) => {
    const m = (window as any).__mock
    m.emit({ type: 'state_change', sessionId: id, state: 'working' })
    m.emit({ type: 'error', sessionId: id, error: { code: 'internal', message: 'boom', retryable: true } })
  }, a)
  await expect(panel.getByTestId('stop-note')).toBeVisible()
  await nextFrames(page, 30)
  const header = (await panel.getByTestId('pane-header').boundingBox())!
  expect((await panel.getByTestId('stop-note').boundingBox())!.y).toBeGreaterThanOrEqual(header.y + header.height - 1)
  await panel.getByTestId('restart-session').click({ trial: true, timeout: 2000 })
})
