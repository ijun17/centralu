import { test, expect } from '@playwright/test'
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { setup, newSession } from './fixtures/control.js'
import { openSessionDialog } from './fixtures/new-session.js'

function windowButtonsBar(): number {
  const rust = readFileSync(fileURLToPath(new URL('../apps/desktop/src-tauri/src/traffic_lights.rs', import.meta.url)), 'utf8')
  return Number(/const HEADER_H: f64 = ([\d.]+);/.exec(rust)![1])
}

test('The layout does not break even in a narrow window (L4-4)', async ({ page }) => {
  await page.setViewportSize({ width: 1024, height: 700 })
  await setup(page, { projects: ['/tmp/alpha'] })
  await newSession(page, 'alpha', 'task')

  const overflow = await page.evaluate(() => document.documentElement.scrollWidth > window.innerWidth)
  expect(overflow).toBe(false)
  await expect(page.getByTestId('sidebar')).toBeVisible()
  await expect(page.getByTestId('prompt-input')).toBeVisible()
})

for (const [width, session] of [
  [360, 180],
  [480, 300],
  [900, 320],
  [1280, 700],
] as const) {
  const narrow = width <= 480
  test(`At ${width} px wide the session pane is ${narrow ? 'still usable' : 'beside the sidebar'} (#1561, #2362, #2455)`, async ({ page }) => {
    await page.setViewportSize({ width, height: 700 })
    await setup(page, { projects: ['/tmp/alpha'] })
    await newSession(page, 'alpha', 'task')
    await page.getByTestId('prompt-input').fill('still typing')
    await expect(page.getByTestId('prompt-input')).toHaveValue('still typing')
    const pane = (await page.getByTestId('session-view').boundingBox())!
    expect(Math.round(pane.width)).toBeGreaterThanOrEqual(session)
    expect(pane.x + pane.width).toBeLessThanOrEqual(width)
    if (narrow) {
      await expect(page.getByTestId('sidebar')).toHaveAttribute('data-shown', 'false')
    } else {
      const sidebar = (await page.getByTestId('sidebar').boundingBox())!
      expect(sidebar.x).toBeGreaterThanOrEqual(0)
      expect(sidebar.width).toBeGreaterThanOrEqual(180)
    }
    const overflow = await page.evaluate(() => document.documentElement.scrollWidth > window.innerWidth)
    expect(overflow).toBe(false)
  })
}

test('⌘B hides the sidebar completely and the session takes its room; the header button brings it back, and the choice is kept (#2985)', async ({ page }) => {
  await setup(page, { projects: ['/tmp/alpha'] })
  await newSession(page, 'alpha', 'task')
  const sidebar = page.getByTestId('sidebar')
  const paneX = async () => (await page.getByTestId('session-view').boundingBox())!.x
  const before = await paneX()
  expect(before).toBeGreaterThanOrEqual(180)

  await page.keyboard.press('ControlOrMeta+b')
  await expect(sidebar).toHaveAttribute('data-shown', 'false')
  await expect.poll(async () => (await sidebar.boundingBox())?.width ?? 0).toBeLessThan(1)
  await expect.poll(paneX).toBeLessThan(1)
  expect(await sidebar.evaluate((el) => (el as HTMLElement).inert)).toBe(true)
  await expect(page.getByTestId('evidence-panel')).toBeVisible()
  await expect.poll(() => page.evaluate(() => (window as any).__mock.workspaceSnapshot?.sidebarHidden)).toBe(true)

  await page.getByTestId('sidebar-toggle').click()
  await expect(sidebar).toHaveAttribute('data-shown', 'true')
  await expect.poll(paneX).toBe(before)
  await expect.poll(() => page.evaluate(() => (window as any).__mock.workspaceSnapshot?.sidebarHidden)).toBe(false)
})

test('In a narrow window the sidebar and the evidence panel open over the session, which keeps its size, and close on a pick or a press outside (#2985)', async ({ page }) => {
  await page.setViewportSize({ width: 420, height: 720 })
  await setup(page, { projects: ['/tmp/alpha'] })
  const first = await newSession(page, 'alpha', 'first')
  await newSession(page, 'alpha', 'second')
  const sidebar = page.getByTestId('sidebar')
  const pane = async () => {
    const box = (await page.getByTestId('session-view').boundingBox())!
    return { x: Math.round(box.x), width: Math.round(box.width) }
  }
  await expect.poll(async () => (await pane()).x).toBe(0)
  const view = (await page.getByTestId('session-view').boundingBox())!
  const docked = await pane()
  await expect(sidebar).toHaveAttribute('data-shown', 'false')

  await page.getByTestId('sidebar-toggle').click()
  await expect(sidebar).toHaveAttribute('data-shown', 'true')
  await expect.poll(async () => (await sidebar.boundingBox())!.x).toBe(0)
  expect(await pane()).toEqual(docked)
  await page.getByTestId(`session-row-${first}`).click()
  await expect(sidebar).toHaveAttribute('data-shown', 'false')
  await expect(page.getByTestId('chat-stream')).toContainText('first')

  await page.keyboard.press('ControlOrMeta+b')
  await expect(sidebar).toHaveAttribute('data-shown', 'true')
  await page.mouse.click(view.x + view.width - 20, view.y + view.height / 2)
  await expect(sidebar).toHaveAttribute('data-shown', 'false')

  await page.getByTestId('evidence-open').click()
  await expect(page.getByTestId('evidence-panel')).toBeVisible()
  expect(await pane()).toEqual(docked)
  await page.mouse.click(view.x + 20, view.y + view.height / 2)
  await expect(page.getByTestId('evidence-panel')).toHaveCount(0)
  expect(await page.evaluate(() => (window as any).__mock.workspaceSnapshot?.sidebarHidden ?? false)).toBe(false)
})

test('Window drag regions and blocked overscroll (M2.5 window issue)', async ({ page }) => {
  await setup(page, { projects: ['/tmp/alpha'] })
  await newSession(page, 'alpha', 'task')

  await expect(page.locator('[data-tauri-drag-region]')).toHaveCount(4)

  const overscroll = await page.evaluate(() => getComputedStyle(document.body).overscrollBehaviorY)
  expect(overscroll).toBe('none')
  const bodyOverflow = await page.evaluate(() => getComputedStyle(document.body).overflow)
  expect(bodyOverflow).toBe('hidden')
})

test('Resizing the left and right panels does not push the screen sideways', async ({ page }) => {
  await setup(page, { projects: ['/tmp/alpha'] })
  await newSession(page, 'alpha', 'task')

  const sidebar = page.getByTestId('sidebar')
  const before = (await sidebar.boundingBox())!.width
  const handle = page.getByTestId('sidebar-resize')
  const hb = (await handle.boundingBox())!
  await page.mouse.move(hb.x + 1, hb.y + 200)
  await page.mouse.down()
  await page.mouse.move(hb.x + 120, hb.y + 200, { steps: 8 })
  await page.mouse.up()
  expect((await sidebar.boundingBox())!.width).toBeGreaterThan(before + 60)

  const panelHandle = page.getByTestId('evidence-resize')
  const pb = (await panelHandle.boundingBox())!
  await page.mouse.move(pb.x + 1, pb.y + 200)
  await page.mouse.down()
  await page.mouse.move(10, pb.y + 200, { steps: 12 })
  await page.mouse.up()

  const overflow = await page.evaluate(() => ({
    scroll: document.documentElement.scrollWidth,
    client: document.documentElement.clientWidth,
  }))
  expect(overflow.scroll).toBeLessThanOrEqual(overflow.client)

  expect((await page.getByTestId('chat-stream').boundingBox())!.width).toBeGreaterThan(200)
})

test('A modal is not trapped inside the sidebar', async ({ page }) => {
  await setup(page, { projects: ['/tmp/alpha'] })

  const sidebarWidth = (await page.getByTestId('sidebar').boundingBox())!.width
  await openSessionDialog(page, 'alpha')
  const dialog = (await page.getByTestId('new-session-dialog').boundingBox())!
  const viewport = page.viewportSize()!
  expect(dialog.width).toBeGreaterThan(sidebarWidth * 2)
  expect(Math.round(dialog.width)).toBe(viewport.width)

  const parentIsBody = await page.evaluate(
    () => document.querySelector('[data-testid="new-session-dialog"]')?.parentElement === document.body,
  )
  expect(parentIsBody).toBe(true)
})

test("every icon in the top bar is centred on the window buttons' line", async ({ page }) => {
  await setup(page, { projects: ['/tmp/alpha'] })
  const headerH = windowButtonsBar()
  const centres = await page.getByTestId('app-header').evaluate((bar) => {
    const top = bar.getBoundingClientRect().top
    return [...bar.querySelectorAll('[data-testid="nav-back"] svg, [data-testid="nav-forward"] svg, [data-testid="counter"] svg, [data-testid="open-settings"] svg')].map((svg) => {
      const r = svg.getBoundingClientRect()
      return r.top - top + r.height / 2
    })
  })
  expect(centres).toHaveLength(4)
  expect(centres).toEqual(centres.map(() => headerH / 2))
})

test('a right-click on a resize handle does not start a drag that follows the pointer', async ({ page }) => {
  await setup(page, { projects: ['/tmp/alpha'] })
  await newSession(page, 'alpha', 'task')
  const sidebar = page.getByTestId('sidebar')
  const before = (await sidebar.boundingBox())!.width
  const hb = (await page.getByTestId('sidebar-resize').boundingBox())!
  await page.mouse.move(hb.x + 1, hb.y + 200)
  await page.mouse.down({ button: 'right' })
  await page.mouse.move(hb.x + 120, hb.y + 200, { steps: 8 })
  expect((await sidebar.boundingBox())!.width).toBe(before)
  await page.mouse.up({ button: 'right' })
})

test('closing the evidence panel in the middle of a drag gives its width animation back', async ({ page }) => {
  await setup(page, { projects: ['/tmp/alpha'] })
  await newSession(page, 'alpha', 'task')
  const panel = page.getByTestId('evidence-panel')
  await expect(panel).toHaveClass(/transition-\[width\]/)
  const pb = (await page.getByTestId('evidence-resize').boundingBox())!
  await page.mouse.move(pb.x + 1, pb.y + 200)
  await page.mouse.down()
  await page.mouse.move(pb.x - 40, pb.y + 200, { steps: 4 })
  await expect(panel).not.toHaveClass(/transition-\[width\]/)
  await page.evaluate(() => (window as any).__store.getState().togglePanel())
  await page.mouse.up()
  await expect(page.getByTestId('evidence-rail-shell')).toHaveClass(/transition-\[width\]/)
})

test('the keyboard resizes the sidebar from its handle', async ({ page }) => {
  await setup(page, { projects: ['/tmp/alpha'] })
  await newSession(page, 'alpha', 'task')
  const sidebar = page.getByTestId('sidebar')
  const before = (await sidebar.boundingBox())!.width
  await page.getByTestId('sidebar-resize').focus()
  await page.keyboard.press('ArrowRight')
  await expect.poll(async () => Math.round((await sidebar.boundingBox())!.width)).toBe(Math.round(before) + 16)
  await page.keyboard.press('ArrowLeft')
  await expect.poll(async () => Math.round((await sidebar.boundingBox())!.width)).toBe(Math.round(before))
  await expect(page.getByTestId('sidebar-resize')).toHaveAttribute('aria-valuenow', String(Math.round(before)))
})

test("The window's edge line moves nothing and takes no press", async ({ page }) => {
  await setup(page)
  const edge = page.getByTestId('app-edge')
  expect((await page.getByTestId('app-header').boundingBox())!.y).toBe(0)
  const pointer = await edge.locator('> span').evaluateAll((els) => els.map((e) => getComputedStyle(e).pointerEvents))
  expect(pointer).toEqual(['none', 'none', 'none', 'none'])
})
