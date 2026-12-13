import { expect, test, type Locator, type Page } from '@playwright/test'
import { setup as controlSetup } from './fixtures/control.js'
import { startSession } from './fixtures/new-session.js'
import { setup } from './fixtures/project-screen.js'

/*
 * Every scrollbar is hidden at rest and shows while the pointer is on the bar's own lane, never for the pointer over the
 * content, for a moment after the person scrolls, and while its thumb is dragged (owner, 2026-12-11 and 2026-12-13;
 * docs/design-system.md §7). The drawn bar (OverlayScrollbar)
 * is read in both engines; the native one needs Chromium with its classic bars, as WebView2 on Windows has them:
 * Playwright's Chromium hides every bar by default (`--hide-scrollbars`) and its WebKit forces overlay ones.
 */
test.use({ launchOptions: { ignoreDefaultArgs: ['--hide-scrollbars'] } })

const PARSER = { address: 'session:mock/s1', kind: 'session', sessionId: 's1', name: 'Parser', state: 'idle' }

/** The sidebar's list, grown past the window so it scrolls */
async function longSidebar(page: Page): Promise<Locator> {
  await page.setViewportSize({ width: 1200, height: 600 })
  await setup(page, ['/tmp/alpha'])
  await page.evaluate(() => {
    const store = (window as any).__store
    const projects: Record<string, unknown> = {}
    for (let i = 0; i < 20; i++) projects['p' + i] = { ...(Object.values(store.getState().projects)[0] as object), id: 'p' + i, name: 'extra-' + i, root: '/tmp/extra-' + i }
    store.setState((s: any) => ({ projects: { ...s.projects, ...projects } }))
  })
  const list = page.getByTestId('sidebar-projects')
  await expect.poll(() => list.evaluate((el) => el.scrollHeight > el.clientHeight)).toBe(true)
  return list
}

const opacity = (thumb: Locator) => thumb.evaluate((el) => getComputedStyle(el).opacity)

/** Somewhere off the sidebar: the middle of the main area */
const away = (page: Page) => page.mouse.move(900, 300)

test('the drawn bar: hidden at rest and over its list, shown on its lane, for a moment after a scroll, and while dragged; never for a scroll the code made', async ({ page }) => {
  const list = await longSidebar(page)
  const thumb = page.getByTestId('sidebar-scrollbar')
  await away(page)
  await expect(thumb).not.toHaveAttribute('data-shown')
  await expect.poll(() => opacity(thumb)).toBe('0')

  // Over the content: still hidden, after the frame the pointer is looked at in
  const box = (await list.boundingBox())!
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2)
  await page.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))))
  expect(await list.evaluate((el) => el.hasAttribute('data-bar-over'))).toBe(false)
  await expect(thumb).not.toHaveAttribute('data-shown')

  // On its lane, below the thumb where the content is under the pointer: shown
  const lane = (await thumb.boundingBox())!
  await page.mouse.move(lane.x + lane.width / 2, box.y + box.height - 8)
  await expect(thumb).toHaveAttribute('data-shown')
  await expect.poll(() => opacity(thumb)).toBe('1')
  // And back over the content: hidden again
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2)
  await expect(thumb).not.toHaveAttribute('data-shown')
  await page.mouse.move(lane.x + lane.width / 2, box.y + box.height - 8)
  await expect(thumb).toHaveAttribute('data-shown')

  // Scrolled, then the pointer leaves: still shown for a moment, then hidden
  await page.mouse.wheel(0, 200)
  await away(page)
  await expect(thumb).toHaveAttribute('data-shown')
  await expect(thumb).not.toHaveAttribute('data-shown', { timeout: 5_000 })
  await expect.poll(() => opacity(thumb)).toBe('0')

  // The code scrolls with no input from the person (more than INPUT_MS after the wheel): it stays hidden
  /** Whether a scroll the code makes to `top` is marked, read as it lands */
  const codeScroll = (top: number) =>
    list.evaluate(
      (el, to) =>
        new Promise<boolean>((resolve) => {
          // After the window's own listener (capture, on the document) has seen this scroll
          el.addEventListener('scroll', () => resolve(el.hasAttribute('data-scrolling')), { once: true })
          el.scrollTop = to
        }),
      top,
    )
  expect(await codeScroll(0)).toBe(false)
  await expect(thumb).not.toHaveAttribute('data-shown')
  // Typing into a field is no input to a scroller: the code's scroll right after it stays hidden too
  // Any text field: one of the test's own, as the screen here has none in reach
  await page.evaluate(() => document.body.append(Object.assign(document.createElement('input'), { id: 'field' })))
  await page.locator('#field').focus()
  await page.keyboard.type('x')
  expect(await codeScroll(120)).toBe(false)
  // A key pressed outside a field is: the scroll right after it shows
  await page.locator('#field').blur()
  await page.keyboard.press('Shift')
  expect(await codeScroll(0)).toBe(true)

  // Dragged off its list, it stays shown until let go
  const t = (await thumb.boundingBox())!
  await page.mouse.move(t.x + t.width / 2, t.y + 4)
  await page.mouse.down()
  await page.mouse.move(900, t.y + 60, { steps: 4 })
  await expect(thumb).toHaveAttribute('data-shown')
  await page.mouse.up()
  await expect(thumb).not.toHaveAttribute('data-shown', { timeout: 5_000 })
})

test('a native bar: no thumb at rest nor over its content, one on its track, and the scroller keeps its width either way', async ({ page, browserName }) => {
  test.skip(browserName === 'webkit', 'WebKit forces overlay scrollbars')
  await page.setViewportSize({ width: 1200, height: 700 })
  await setup(page, [])
  for (let i = 0; i < 30; i++) await page.evaluate((s) => (window as any).__mock.seedMail(s), { from: PARSER, body: `Question ${i}` })
  await page.getByTestId('counter').click()
  const list = page.getByTestId('inbox-list')
  await expect.poll(() => list.evaluate((el) => el.scrollHeight > el.clientHeight)).toBe(true)
  const gutter = () => list.evaluate((el) => (el as HTMLElement).offsetWidth - el.clientWidth)
  const b = (await list.boundingBox())!
  const track = async () => {
    const w = await gutter()
    return page.screenshot({ clip: { x: b.x + b.width - w, y: b.y, width: w, height: Math.min(b.height, 200) }, animations: 'disabled' })
  }

  // The pointer on the panel's header: over the panel, not over the list
  await page.mouse.move(b.x + 40, b.y - 20)
  const width = await gutter()
  expect(width).toBeGreaterThan(0)
  const rest = await track()
  // Over the rows: no thumb, after the frame the pointer is looked at in
  await page.mouse.move(b.x + b.width / 2, b.y + 100)
  await page.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))))
  expect(await list.evaluate((el) => el.hasAttribute('data-bar-over'))).toBe(false)
  expect((await track()).equals(rest)).toBe(true)
  // On the track: the thumb
  await page.mouse.move(b.x + b.width - width / 2, b.y + 100)
  await expect.poll(() => list.evaluate((el) => el.hasAttribute('data-bar-over'))).toBe(true)
  await expect.poll(async () => (await track()).equals(rest)).toBe(false)
  expect(await gutter()).toBe(width)
  // Off the track again: gone
  await page.mouse.move(b.x + b.width / 2, b.y + 100)
  await expect.poll(async () => (await track()).equals(rest)).toBe(true)
})

test('only the scroller whose own bar is under the pointer shows its bar, not one it sits in', async ({ page }) => {
  await page.setViewportSize({ width: 800, height: 600 })
  await setup(page, [])
  // Two of the test's own scrollers, one inside the other's content, both with native bars
  await page.evaluate(() => {
    const outer = Object.assign(document.createElement('div'), { id: 'outer' })
    outer.style.cssText = 'position:fixed;left:100px;top:100px;width:300px;height:300px;overflow:auto;z-index:9999;background:#222'
    const inner = Object.assign(document.createElement('div'), { id: 'inner' })
    inner.style.cssText = 'width:200px;height:150px;overflow:auto'
    inner.append(Object.assign(document.createElement('div'), { style: 'height:600px' }))
    outer.append(inner, Object.assign(document.createElement('div'), { style: 'height:900px' }))
    document.body.append(outer)
  })
  const has = (id: string) => page.locator(id).evaluate((el) => el.hasAttribute('data-bar-over'))
  const bar = (id: string) => page.locator(id).evaluate((el) => ({ r: el.getBoundingClientRect().toJSON() as DOMRect, w: (el as HTMLElement).offsetWidth - el.clientWidth }))
  const inner = await bar('#inner')
  test.skip(inner.w === 0, 'this engine draws its bars over the content (WebKit forces overlay scrollbars)')
  await page.mouse.move(inner.r.right - inner.w / 2, inner.r.top + 40)
  await expect.poll(() => has('#inner')).toBe(true)
  expect(await has('#outer')).toBe(false)
  const outer = await bar('#outer')
  await page.mouse.move(outer.r.right - outer.w / 2, outer.r.top + 40)
  await expect.poll(() => has('#outer')).toBe(true)
  expect(await has('#inner')).toBe(false)
})

/*
 * Wide code and tables in a message scroll sideways only under the pointer or with focus inside (owner, 2026-12-13): a
 * box that can scroll is a composited layer in WebKit, with every row drawn over it (#2792). Clipped at rest, it keeps
 * where it was scrolled to when the pointer leaves.
 */
test('a wide code block and table scroll sideways only under the pointer, and keep where they were scrolled to', async ({ page }) => {
  await page.setViewportSize({ width: 1200, height: 800 })
  await controlSetup(page, { projects: ['/tmp/alpha'] })
  const id = await startSession(page, 'alpha')
  const wide = 'x'.repeat(400)
  await page.evaluate(
    ({ sid, text }) => {
      const store = (window as any).__store
      store.setState((s: any) => ({ chat: { ...s.chat, [sid]: [{ kind: 'assistant', seq: 1, text }] } }))
    },
    { sid: id, text: `\`\`\`\n${wide}\n\`\`\`\n\n| a | b |\n|---|---|\n| one | two |` },
  )
  const overflow = (box: Locator) => box.evaluate((el) => getComputedStyle(el).overflowX)
  const code = page.locator('.cc-md pre').first()
  const read = () => code.evaluate((el) => ({ overflow: getComputedStyle(el).overflowX, left: el.scrollLeft, wider: el.scrollWidth > el.clientWidth }))
  await expect(code).toBeVisible()
  const table = page.locator('.cc-md table').first()
  const below = async () => (await table.boundingBox())!.y
  await away(page)
  expect(await read()).toMatchObject({ overflow: 'hidden', wider: true })
  const rest = await below()
  await code.hover()
  // `scroll`, as one marked wide is (styles/index.css): an `auto` bar left what follows 10 px up over it in WebKit
  await expect.poll(async () => (await read()).overflow).toBe('scroll')
  // Its bar shows in room the block kept at rest: nothing under it moves (here, with bars that take room)
  expect(await below()).toBe(rest)
  await page.mouse.wheel(300, 0)
  await expect.poll(async () => (await read()).left).toBeGreaterThan(0)
  // Where the wheel's scroll ends, not where it is on the way: the same position over ten frames
  const left = await code.evaluate(
    (el) =>
      new Promise<number>((resolve) => {
        let last = -1
        let same = 0
        const frame = () => {
          same = el.scrollLeft === last ? same + 1 : 0
          last = el.scrollLeft
          if (same >= 10) resolve(last)
          else requestAnimationFrame(frame)
        }
        requestAnimationFrame(frame)
      }),
  )
  await away(page)
  expect(await read()).toEqual({ overflow: 'hidden', left, wider: true })
  // The keyboard reaches it too: a wide block takes focus and scrolls while focused
  await code.focus()
  await expect.poll(async () => (await read()).overflow).toBe('scroll')
  expect(await below()).toBe(rest)
  await code.blur()
  // A table wraps its words (`.cc-md`'s overflow-wrap), so it scrolls only past that; the same rule holds it
  expect(await overflow(table)).toBe('hidden')
  await table.hover()
  await expect.poll(() => overflow(table)).toBe('auto')
})
