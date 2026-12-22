import { expect, test, type Locator, type Page } from '@playwright/test'
import { newSession, setup } from './project-screen.js'

async function emit(page: Page, events: Record<string, unknown>[]) {
  await page.evaluate((list) => {
    const m = (window as any).__mock as { emit(e: Record<string, unknown>): void }
    for (const e of list) m.emit(e)
  }, events)
}

async function expectWhole(page: Page, el: Locator, within: Locator) {
  const vw = page.viewportSize()!.width
  const box = (await el.boundingBox())!
  const outer = (await within.boundingBox())!
  expect(box.x).toBeGreaterThanOrEqual(Math.max(0, outer.x))
  expect(box.x + box.width).toBeLessThanOrEqual(Math.min(vw, outer.x + outer.width))
  expect(await el.evaluate((e) => e.scrollWidth - e.clientWidth)).toBe(0)
}

const PROJECT = 'a-project-with-a-rather-long-name'

export function narrowWindowTests() {
  test('at 420 px the inbox fits the window, and a stopped row keeps Continue and Done whole (#2455)', async ({ page }) => {
    await page.setViewportSize({ width: 420, height: 800 })
    await setup(page, [`/tmp/${PROJECT}`])
    const s = await newSession(page, PROJECT)
    await newSession(page, PROJECT)
    await emit(page, [
      { type: 'notice', sessionId: s, level: 'warning', from: 'Centralu', label: 'stopped', text: 'Centralu quit or restarted while this turn was running, so it stopped before it finished.' },
      { type: 'interruption', sessionId: s, interruption: { reason: 'quit', at: Date.now() } },
    ])

    await page.getByTestId('counter').click()
    const inbox = page.getByTestId('inbox')
    await expect(inbox).toBeVisible()
    await expect.poll(() => inbox.evaluate((el) => el.getAnimations().every((a) => a.playState !== 'running'))).toBe(true)

    const box = (await inbox.boundingBox())!
    expect(box.x).toBeGreaterThanOrEqual(0)
    expect(box.x + box.width).toBeLessThanOrEqual(420)
    for (const id of [`inbox-continue-${s}`, `inbox-done-${s}`]) await expectWhole(page, page.getByTestId(id), inbox)
    const name = page.getByTestId(`inbox-item-${s}`)
    const dot = (await name.locator('[data-testid^="dot-"]').boundingBox())!
    for (const part of [name.getByText('Stopped: Centralu quit or restarted'), name.locator('.readout')]) {
      await expectWhole(page, part, name)
      expect((await part.boundingBox())!.y).toBeGreaterThan(dot.y + dot.height)
    }
    const project = (await name.getByText(PROJECT).boundingBox())!
    expect(project.y).toBeLessThan(dot.y + dot.height)
  })

  test('at 420 px the sidebar leaves the row to the conversation, which still takes a message (#2455, #2985)', async ({ page }) => {
    await page.setViewportSize({ width: 420, height: 800 })
    await setup(page, ['/tmp/alpha'])
    await newSession(page, 'alpha')
    await expect(page.getByTestId('sidebar')).toHaveAttribute('data-shown', 'false')
    expect((await page.getByTestId('session-view').boundingBox())!.x).toBeLessThan(1)

    const input = page.getByTestId('prompt-input')
    await input.fill('still typing')
    await expect(input).toHaveValue('still typing')
    const field = (await input.boundingBox())!
    expect(field.x + field.width).toBeLessThanOrEqual(420)
    expect(await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)).toBeLessThanOrEqual(0)
  })

  test('at 380 px a long notice in the capsule is cut, and the buttons beside it stay whole (#2985)', async ({ page }) => {
    await page.setViewportSize({ width: 380, height: 800 })
    await setup(page, ['/tmp/alpha'])
    const s = await newSession(page, 'alpha')
    await newSession(page, 'alpha')
    await emit(page, [{ type: 'session_title', sessionId: s, title: 'checkout-flow: payment retries and the declined-card message', auto: false }])
    await page.evaluate((id) => (window as any).__mock.requestApproval(id, { kind: 'command', command: 'ls', cwd: '/tmp/alpha' }, 'r1'), s)
    const peek = page.getByTestId('inbox-peek')
    await expect(peek).toHaveAttribute('data-open', 'true')
    await expect.poll(() => peek.evaluate((el) => el.getAnimations().length)).toBe(0)
    expect((await peek.boundingBox())!.width).toBeGreaterThan(20)
    const parts = ['sidebar-toggle', 'nav-back', 'nav-forward', 'counter', 'open-settings']
    const boxes = await Promise.all(parts.map(async (id) => (await page.getByTestId(id).boundingBox())!))
    boxes.forEach((box, i) => expect(box.x, parts[i]).toBeGreaterThanOrEqual(i ? boxes[i - 1]!.x + boxes[i - 1]!.width : 0))
    expect(boxes.at(-1)!.x + boxes.at(-1)!.width).toBeLessThanOrEqual(380)
  })
}
