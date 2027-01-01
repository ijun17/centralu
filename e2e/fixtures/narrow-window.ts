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
    expect(Math.abs(420 - box.x - box.width - box.x)).toBeLessThan(1)
    expect(box.width).toBeGreaterThan(400)
    await page.evaluate(() => (window as any).__store.setState({ update: { current: '0.0.1', latest: '99.9.9', newer: true, phase: 'idle', error: null } }))
    for (const width of [395, 420]) {
      await page.setViewportSize({ width, height: 700 })
      await expect.poll(async () => { const at = (await inbox.boundingBox())!; return Math.abs(width - at.width - 2 * at.x) }, `${width} px`).toBeLessThan(1)
    }
    for (const id of [`inbox-continue-${s}`, `inbox-done-${s}`]) await expectWhole(page, page.getByTestId(id), inbox)
    const row = page.getByTestId(`mail-waiting-${s}`)
    const text = page.getByTestId(`mail-waiting-text-${s}`)
    await expect(text).toContainText('stopped because Centralu quit or restarted')
    for (const part of [text, row.locator('.readout')]) await expectWhole(page, part, row)
    expect(await text.evaluate((el) => el.scrollHeight - el.clientHeight)).toBeLessThanOrEqual(0)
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

  test("a window made narrow has the panel's strip at its width at once, so the conversation is never squeezed (#3257)", async ({ page }) => {
    await setup(page, ['/tmp/alpha'])
    await newSession(page, 'alpha')
    await expect(page.getByTestId('evidence-panel')).toBeVisible()
    await page.evaluate(() => {
      const widths: number[] = ((window as any).__stripWidths = [])
      const look = () => {
        const strip = document.querySelector('[data-testid="evidence-rail-shell"]')
        if (strip) widths.push(strip.getBoundingClientRect().width)
        if (widths.length < 10) requestAnimationFrame(look)
      }
      requestAnimationFrame(look)
    })
    await page.setViewportSize({ width: 420, height: 800 })
    await expect.poll(() => page.evaluate(() => (window as any).__stripWidths.length)).toBe(10)
    expect(await page.evaluate(() => [...new Set((window as any).__stripWidths)])).toEqual([32])
  })

  for (const [system, capability] of [
    ['macOS', { windowControlsInset: 78 }],
    ['Windows', { windowControls: true }],
  ] as const)
    test(`the Inbox and Settings stay whole beside ${system}'s window buttons, donuts leave first, then the update's words, and the clock last (#3053, #3607)`, async ({ page }) => {
      await page.addInitScript((extra) => {
        let mock: { capabilities: object }
        Object.defineProperty(window, '__mock', {
          get: () => mock,
          set: (made) => {
            Object.assign(made.capabilities, extra)
            mock = made
          },
        })
      }, capability)
      await page.setViewportSize({ width: 1000, height: 700 })
      await setup(page, ['/tmp/alpha'])
      await page.evaluate(() => (window as any).__store.setState({ update: { current: '0.0.1', latest: '99.9.9', newer: true, phase: 'idle', error: null } }))
      const donuts = page.getByTestId('usage-donuts')
      const update = page.getByRole('button', { name: 'Update', exact: true })
      const clock = page.getByTestId('clock')
      const parts = ['sidebar-toggle', 'nav-back', 'nav-forward', 'clock', 'counter', 'update-line', 'open-settings']
      if (system === 'Windows') parts.push('window-controls')

      const barAt = async (textSize: number, width: number) => {
        await page.evaluate((size) => (window as any).__store.getState().setPrefs({ textSize: size }), textSize)
        await page.setViewportSize({ width, height: 700 })
        await expect
          .poll(async () => {
            const shown = (await clock.isVisible()) ? parts : parts.filter((id) => id !== 'clock')
            const boxes = await Promise.all(shown.map(async (id) => (await page.getByTestId(id).boundingBox())!))
            const cut = shown.filter((_, i) => boxes[i]!.x < (i ? boxes[i - 1]!.x + boxes[i - 1]!.width : 0) - 0.5)
            return boxes.at(-1)!.x + boxes.at(-1)!.width > width + 0.5 ? [...cut, 'past the window'] : cut
          }, `text ${textSize}, ${width} px`)
          .toEqual([])
        await expect(update).toBeVisible()
        await expect.poll(() => page.getByTestId('usage-slot').evaluate((el) => el.getAnimations().length)).toBe(0)
        return { donuts: await donuts.isVisible(), words: (await update.boundingBox())!.width > 45 * textSize, clock: await clock.isVisible() }
      }

      for (const textSize of [0.85, 1, 1.25]) {
        const steps = []
        for (const width of [1000, 640, 560, 480, 480, 560, 640, 1000]) steps.push(await barAt(textSize, width))
        expect(steps.filter((s) => (s.donuts && !s.words) || (s.words && !s.clock))).toEqual([])
        for (const wide of [steps.at(0), steps.at(-1)]) expect(wide).toEqual({ donuts: true, words: true, clock: true })
      }
      expect(await barAt(1, 380)).toEqual({ donuts: false, words: false, clock: system === 'macOS' })
      const takesFocus = (el: HTMLElement | SVGElement) => (el.focus(), document.activeElement === el)
      expect(await donuts.locator('button').first().evaluate(takesFocus)).toBe(false)
      expect(await clock.evaluate(takesFocus)).toBe(system === 'macOS')
    })
}
