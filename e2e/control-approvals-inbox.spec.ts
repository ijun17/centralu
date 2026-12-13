import { test, expect, type Page } from '@playwright/test'
import { setup, newSession, injectApproval, emitEvent } from './fixtures/control.js'

async function finishTurnUnread(page: Page, sessionIdx: number) {
  await emitEvent(page, sessionIdx, { type: 'message_delta', role: 'assistant', text: 'done, over to you' })
  await emitEvent(page, sessionIdx, { type: 'turn_complete' })
}

test('Approval: pressing y on the card approves it (T5-4)', async ({ page }) => {
  await setup(page, { projects: ['/tmp/alpha'] })
  await newSession(page, 'alpha', 'x')
  await injectApproval(page, 0, { kind: 'command', command: 'npm run build', cwd: '/tmp/alpha' })

  await expect(page.getByTestId('approval-card')).toBeVisible()
  await expect(page.getByTestId('approval-detail')).toContainText('npm run build')
  await page.locator('body').click()
  await page.keyboard.press('y')
  await expect(page.getByTestId('approval-card')).toBeHidden()
})

test('Approval: "always allow" states its scope (T5-4)', async ({ page }) => {
  await setup(page, { projects: ['/tmp/alpha'] })
  await newSession(page, 'alpha', 'x')
  await injectApproval(page, 0, { kind: 'command', command: 'npm test --watch', cwd: '/tmp/alpha' })
  await page.getByTestId('approve-always').click()
  await expect(page.getByTestId('toast')).toContainText('this session')
  await expect(page.getByTestId('toast')).toContainText('npm test --watch')
})

test('An approval from another session is answered on that session card via the inbox', async ({ page }) => {
  await setup(page, { projects: ['/tmp/alpha', '/tmp/beta'] })
  await newSession(page, 'alpha', 'A task')
  await newSession(page, 'beta', 'B task')

  await injectApproval(page, 0, { kind: 'command', command: 'ls -la', cwd: '/tmp/alpha' })

  await expect(page.getByTestId('approval-banner')).toHaveCount(0)
  await page.getByTestId('counter').click()
  await page.locator('[data-testid^="inbox-item-"]').first().click()

  await expect(page.getByTestId('approval-card')).toBeVisible()
  await expect(page.getByTestId('approval-detail')).toContainText('ls -la')
  await page.getByTestId('approve-allow').click()
  await expect(page.getByTestId('approval-card')).toBeHidden()
})

test('The waiting list drops down below the top-bar count', async ({ page }) => {
  await setup(page, { projects: ['/tmp/alpha'] })
  await newSession(page, 'alpha', 'A')
  await emitEvent(page, 0, { type: 'turn_complete' })

  await page.getByTestId('counter').click()
  const panel = page.getByTestId('inbox')
  await expect(panel).toBeVisible()

  const gap = async () => {
    const c = (await page.getByTestId('counter').boundingBox())!
    const d = (await panel.boundingBox())!
    return { below: Math.round(d.y - (c.y + c.height)), dx: Math.round(Math.abs(d.x - c.x)) }
  }
  await expect.poll(async () => (await gap()).below).toBeGreaterThanOrEqual(0)
  const g = await gap()
  expect(g.below).toBeLessThan(24)
  expect(g.dx).toBeLessThan(24)
})

test('The global counter counts everything waiting as one, and brightness signals urgency', async ({
  page,
}) => {
  await setup(page, { projects: ['/tmp/alpha'] })
  await newSession(page, 'alpha', 'A')
  await newSession(page, 'alpha', 'B')

  await injectApproval(page, 0, { kind: 'command', command: 'x', cwd: '/tmp' })
  await finishTurnUnread(page, 1)

  await expect(page.getByTestId('count-waiting')).toHaveText('2')
  const capsule = page.getByTestId('counter-capsule')
  await expect(capsule).toHaveClass(/(^|\s)signal(\s|$)/)
  await expect(page.getByTestId('counter')).toHaveAttribute('data-edge', 'approval')
})

test('Control loop: clearing five waiting items using only the keyboard (T5-5 core scenario)', async ({
  page,
}) => {
  await setup(page, { projects: ['/tmp/alpha', '/tmp/beta'] })
  for (const [proj, name] of [
    ['alpha', 'A1'],
    ['alpha', 'A2'],
    ['alpha', 'A3'],
    ['beta', 'B1'],
    ['beta', 'B2'],
  ] as const) {
    await newSession(page, proj, name)
  }

  for (const idx of [1, 2, 4]) await finishTurnUnread(page, idx)
  await injectApproval(page, 0, { kind: 'command', command: 'npm run build', cwd: '/tmp/alpha' })
  await injectApproval(page, 3, { kind: 'command', command: 'pytest', cwd: '/tmp/beta' })

  await expect(page.getByTestId('count-waiting')).toHaveText('5')

  await page.keyboard.press('Meta+i')
  await expect(page.getByTestId('inbox')).toBeVisible()
  const rows = page.locator('[data-testid^="inbox-item-"]')
  await expect(rows).toHaveCount(5)
  await expect(rows.first()).toContainText('Needs approval')

  for (let i = 0; i < 2; i++) {
    await page.keyboard.press('Enter')
    await expect(page.getByTestId('inbox')).toBeHidden()
    await expect(page.getByTestId('approval-card')).toBeVisible()
    await page.locator('body').click()
    await page.keyboard.press('y')
    await expect(page.getByTestId('approval-card')).toBeHidden()
    await page.keyboard.press('Meta+i')
  }
  await expect(page.getByTestId('counter-capsule')).not.toHaveClass(/(^|\s)signal(\s|$)/)

  for (let i = 0; i < 5; i++) {
    const remaining = await page.locator('[data-testid^="inbox-item-"]').count()
    if (remaining === 0) break
    await page.keyboard.press('Enter')
    await expect(page.getByTestId('inbox')).toBeHidden()
    await page.getByTestId('prompt-input').fill('keep going')
    await page.getByTestId('prompt-input').press('Enter')
    await page.keyboard.press('Meta+i')
  }
  await expect(page.getByTestId('inbox-empty')).toContainText('Nothing waiting')
})

test('Inbox: a newer wait arriving above the cursor does not move the cursor to another session', async ({ page }) => {
  await setup(page, { projects: ['/tmp/alpha'] })
  for (const name of ['First task', 'Second task', 'Third task']) await newSession(page, 'alpha', name)
  await finishTurnUnread(page, 0)
  await finishTurnUnread(page, 1)
  await page.keyboard.press('Meta+i')
  const rows = page.locator('[data-testid^="inbox-item-"]')
  await expect(rows).toHaveCount(2)
  await expect(rows.first()).toContainText('Second task')
  await page.keyboard.press('ArrowDown')
  await finishTurnUnread(page, 2)
  await expect(rows).toHaveCount(3)
  await expect(rows.first()).toContainText('Third task')
  await page.keyboard.press('d')
  await expect(rows).toHaveCount(2)
  await expect(page.getByTestId('inbox-list')).not.toContainText('First task')
  await expect(page.getByTestId('inbox-list')).toContainText('Second task')
  await expect(page.getByTestId('inbox-list')).toContainText('Third task')
})

test('The "jump to next waiting" shortcut goes from a session that waits for nothing to the one that waits (T5-5, FR-17; the order among several is in core inbox.test.ts)', async ({ page }) => {
  await setup(page, { projects: ['/tmp/alpha'] })
  await newSession(page, 'alpha', 'Awaiting-reply session')
  await newSession(page, 'alpha', 'Awaiting-approval session')
  await emitEvent(page, 0, { type: 'turn_complete' })
  await injectApproval(page, 1, { kind: 'command', command: 'x', cwd: '/tmp' })

  const firstId = await page.evaluate(() => {
    const m = (window as any).__mock
    return [...(m as any).sessions.values()][0].id
  })
  await page.getByTestId(`session-row-${firstId}`).click()
  await expect(page.getByTestId('session-name')).toContainText('Awaiting-reply session')

  await page.locator('body').click()
  await page.keyboard.press('Meta+Shift+a')
  await expect(page.getByTestId('session-name')).toContainText('Awaiting-approval session')
})

test('The inbox shortcut works right after sending a message (regression: the composer was swallowing the key)', async ({
  page,
}) => {
  await setup(page, { projects: ['/tmp/alpha'] })
  await newSession(page, 'alpha', 'task one')
  await newSession(page, 'alpha', 'task two')
  for (const idx of [0, 1]) await finishTurnUnread(page, idx)

  await page.keyboard.press('Meta+i')
  await expect(page.getByTestId('inbox')).toBeVisible()
  await expect(page.locator('[data-testid^="inbox-item-"]')).toHaveCount(2)

  const composer = page.locator('[data-testid="prompt-input"]:not([data-testid="inbox"] *)')
  await page.keyboard.press('j')
  await expect(composer).toHaveValue('')

  await page.keyboard.press('d')
  await expect(page.locator('[data-testid^="inbox-item-"]')).toHaveCount(1)
  await expect(composer).toHaveValue('')
  expect(await page.evaluate(() => Object.keys((window as any).__store.getState().sessions).length)).toBe(2)
})

test('Scrubbing up and down through 10 inbox items never pushes the cursor out of the list (L4-3 repeated operation)', async ({
  page,
}) => {
  await setup(page, { projects: ['/tmp/alpha'] })
  for (let i = 0; i < 10; i++) await newSession(page, 'alpha', `task ${i}`)
  await page.evaluate(() => {
    const m = (window as any).__mock
    for (const id of m.sessions.keys()) {
      m.emit({ type: 'message_delta', sessionId: id, role: 'assistant', text: 'done, over to you' })
      m.emit({ type: 'turn_complete', sessionId: id })
    }
  })

  await page.keyboard.press('Meta+i')
  await expect(page.locator('[data-testid^="inbox-item-"]')).toHaveCount(10)

  for (let i = 0; i < 15; i++) await page.keyboard.press('j')
  for (let i = 0; i < 15; i++) await page.keyboard.press('k')
  await page.keyboard.press('Enter')
  await expect(page.getByTestId('inbox')).toBeHidden()
  await expect(page.getByTestId('prompt-input')).toBeVisible()
})

test('The arrow keys keep the inbox row and the palette row they are on in view (#1143)', async ({ page }) => {
  await page.setViewportSize({ width: 1100, height: 420 })
  await setup(page, { projects: ['/tmp/alpha'] })
  for (let i = 0; i < 10; i++) await newSession(page, 'alpha', `task ${i}`)
  await page.evaluate(() => {
    const m = (window as any).__mock
    for (const id of m.sessions.keys()) {
      m.emit({ type: 'message_delta', sessionId: id, role: 'assistant', text: 'done, over to you' })
      m.emit({ type: 'turn_complete', sessionId: id })
    }
  })
  const cursorInView = (panel: string) =>
    page.evaluate((testId) => {
      const row = document.querySelector(`[data-testid="${testId}"] [data-cursor]`)
      const list = row?.closest('ul')
      if (!row || !list) return false
      const r = row.getBoundingClientRect()
      const l = list.getBoundingClientRect()
      return r.top >= l.top - 1 && r.bottom <= l.bottom + 1
    }, panel)

  await page.keyboard.press('Meta+i')
  await expect(page.locator('[data-testid^="inbox-item-"]')).toHaveCount(10)
  for (let i = 0; i < 9; i++) await page.keyboard.press('j')
  await expect.poll(() => cursorInView('inbox')).toBe(true)
  await page.keyboard.press('Escape')
  await expect(page.getByTestId('inbox')).toBeHidden()

  await page.keyboard.press('Meta+k')
  await expect(page.getByTestId('palette-input')).toBeFocused()
  for (let i = 0; i < 12; i++) await page.keyboard.press('ArrowDown')
  await expect.poll(() => cursorInView('palette-panel')).toBe(true)
})

test('Top bar: the count is the signal, not a shortcut chip (#33)', async ({ page }) => {
  await setup(page, { projects: ['/tmp/alpha'] })
  await newSession(page, 'alpha', 'A')
  await injectApproval(page, 0, { kind: 'command', command: 'npm run build', cwd: '/tmp/alpha' })

  const bar = page.getByTestId('app-header')
  await expect(bar).not.toContainText('Waiting for input')
  await expect(bar).not.toContainText('Next item')
  await expect(bar).not.toContainText('List')
  const capsule = page.getByTestId('counter')
  await expect(capsule).toHaveAttribute('aria-label', '1 waiting')

  await expect(page.getByTestId('count-waiting')).toHaveText('1')
  await expect(page.getByTestId('counter-capsule')).toHaveClass(/(^|\s)signal(\s|$)/)

  await page.keyboard.press('Meta+i')
  await expect(page.getByTestId('inbox')).toBeVisible()
  await page.keyboard.press('Escape')
  await expect(page.getByTestId('inbox')).toBeHidden()

  await page.keyboard.press('Meta+k')
  await page.getByTestId('palette-input').fill('waiting')
  const actions = page.getByTestId('palette-item-action')
  await expect(actions.filter({ hasText: 'Waiting list' })).toContainText('⌘I')
  await expect(actions.filter({ hasText: 'Jump to next waiting' })).toContainText('⌘⇧A')

  await actions.filter({ hasText: 'Waiting list' }).click()
  await expect(page.getByTestId('inbox')).toBeVisible()
})

test('The capsule does not hop while a notice is written out of it, and hops again after', async ({ page }) => {
  await setup(page, { projects: ['/tmp/alpha'] })
  await newSession(page, 'alpha', 'A')
  await newSession(page, 'alpha', 'B')
  const motion = () => page.getByTestId('counter-capsule').evaluate((el) => getComputedStyle(el).animationName)
  await injectApproval(page, 0, { kind: 'command', command: 'x', cwd: '/tmp' })
  await expect(page.getByTestId('inbox-peek')).toHaveAttribute('data-open', 'true')
  await expect.poll(motion, { timeout: 4000 }).toBe('none')
  await expect(page.getByTestId('inbox-peek')).not.toHaveAttribute('data-open', 'true', { timeout: 10_000 })
  await expect.poll(motion, { timeout: 4000 }).toBe('cc-hop')
})
