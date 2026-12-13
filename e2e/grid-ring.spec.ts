import { expect, test, type Page } from '@playwright/test'
import { channels, tokenColor } from './fixtures/tokens.js'
import { newSession, setup } from './fixtures/control.js'

test.use({ browserName: 'webkit', deviceScaleFactor: 1 })

const WIDTHS = [1280, 1281, 1333, 1366, 1401, 1404, 1437, 1500]

async function litThreshold(page: Page): Promise<number> {
  return channels(await tokenColor(page, '--color-ink-muted'))[0] - 8
}

const EDGES = ['top', 'right', 'bottom', 'left'] as const
type Dim = { width: number; panel: number; edge: (typeof EDGES)[number]; peak: number }

async function workingGrid(page: Page): Promise<string[]> {
  await page.setViewportSize({ width: 1280, height: 800 })
  await setup(page, { projects: ['/tmp/alpha'] })
  const ids = [await newSession(page, 'alpha', 'one', { tool: 'claude' }), await newSession(page, 'alpha', 'two', { tool: 'claude' }), await newSession(page, 'alpha', 'three', { tool: 'claude' })]
  await page.evaluate((l: string[]) => {
    const store = (window as never as { __store: any }).__store
    store.getState().setGridPanels(l.map((sessionId: string) => ({ kind: 'session', sessionId })))
    store.setState((s: any) => {
      const sessions = { ...s.sessions }
      for (const id of l) sessions[id] = { ...sessions[id], state: 'working' }
      return { sessions }
    })
  }, ids)
  await page.getByTestId('grid-button').click()
  for (const id of ids) await expect(page.getByTestId(`grid-panel-${id}`)).toHaveAttribute('data-look', 'answering')
  await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur())
  await page.mouse.move(1, 1)
  return ids
}

async function edgePeaks(page: Page, ids: string[]) {
  const boxes = await page.evaluate(
    (l: string[]) =>
      l.map((id) => {
        const r = document.querySelector(`[data-testid="grid-panel-${id}"]`)!.getBoundingClientRect()
        return { left: r.left, top: r.top, right: r.right, bottom: r.bottom }
      }),
    ids,
  )
  const png = await page.screenshot({ animations: 'disabled', caret: 'hide' })
  const peaks = await page.evaluate(
    async ([b64, bs]: [string, typeof boxes]) => {
      const img = new Image()
      img.src = `data:image/png;base64,${b64}`
      await img.decode()
      const canvas = document.createElement('canvas')
      canvas.width = img.width
      canvas.height = img.height
      const g = canvas.getContext('2d')!
      g.drawImage(img, 0, 0)
      const px = g.getImageData(0, 0, img.width, img.height).data
      const at = (x: number, y: number) => {
        const i = (y * img.width + x) * 4
        return Math.max(px[i]!, px[i + 1]!, px[i + 2]!)
      }
      const CORNER = 12
      const edge = (outer: number, dir: 1 | -1, from: number, to: number, horizontal: boolean) => {
        let low = 255
        for (let p = Math.ceil(from) + CORNER; p < Math.floor(to) - CORNER; p++) {
          let high = 0
          for (let k = 0; k < 4; k++) {
            const q = outer + dir * k
            high = Math.max(high, horizontal ? at(p, q) : at(q, p))
          }
          low = Math.min(low, high)
        }
        return low
      }
      return bs.map((b) => ({
        top: edge(Math.floor(b.top) - 1, 1, b.left, b.right, true),
        bottom: edge(Math.ceil(b.bottom), -1, b.left, b.right, true),
        left: edge(Math.floor(b.left) - 1, 1, b.top, b.bottom, false),
        right: edge(Math.ceil(b.right), -1, b.top, b.bottom, false),
      }))
    },
    [png.toString('base64'), boxes] as [string, typeof boxes],
  )
  return { boxes, peaks }
}

async function settle(page: Page) {
  await page.evaluate(async () => {
    const frame = () => new Promise((r) => requestAnimationFrame(() => r(null)))
    const read = () =>
      JSON.stringify(
        [...document.querySelectorAll('[data-testid^="grid-panel-"]')].map((el) => {
          const r = el.getBoundingClientRect()
          return [r.left, r.top, r.width, r.height]
        }),
      )
    let last = ''
    for (let i = 0; i < 30; i++) {
      await frame()
      await frame()
      const now = read()
      if (now === last) return
      last = now
    }
  })
}

async function dimEdges(page: Page, ids: string[], before?: () => Promise<void>) {
  const dim: Dim[] = []
  const boxes: { width: number; left: number; top: number; right: number; bottom: number }[] = []
  const lit = await litThreshold(page)
  for (const width of WIDTHS) {
    await page.setViewportSize({ width, height: 800 })
    await settle(page)
    if (before) {
      await before()
      await settle(page)
    }
    const m = await edgePeaks(page, ids)
    m.peaks.forEach((p, panel) => {
      for (const edge of EDGES) if (p[edge] < lit) dim.push({ width, panel, edge, peak: p[edge] })
    })
    for (const b of m.boxes) boxes.push({ width, ...b })
  }
  return { dim, boxes }
}

const offPixel = (b: { left: number; top: number; right: number; bottom: number }) =>
  [b.left, b.top, b.right, b.bottom].some((v) => v % 1 !== 0)

test("an answering panel's border shows on all four sides no matter the window width — even when the panel lands on a fractional pixel", async ({
  page,
}) => {
  test.setTimeout(60_000)
  const ids = await workingGrid(page)

  expect((await dimEdges(page, ids)).dim).toEqual([])

  const evenTracks = async () => {
    await page.evaluate(() => {
      const grid = document.querySelector('[data-testid="grid"] > .grid') as HTMLElement
      const n = (v: string) => v.trim().split(/\s+/).length
      const cols = n(getComputedStyle(grid).gridTemplateColumns)
      const rows = n(getComputedStyle(grid).gridTemplateRows)
      let tag = document.getElementById('even-tracks')
      if (!tag) {
        tag = document.createElement('style')
        tag.id = 'even-tracks'
        document.head.append(tag)
      }
      tag.textContent = `[data-testid="grid"] > .grid {
        grid-template-columns: repeat(${cols}, minmax(0, 1fr)) !important;
        grid-template-rows: repeat(${rows}, minmax(0, 1fr)) !important;
      }`
    })
  }
  const forced = await dimEdges(page, ids, async () => {
    await page.evaluate(() => document.getElementById('even-tracks')?.remove())
    await settle(page)
    await evenTracks()
  })
  expect(forced.boxes.some(offPixel)).toBe(true)
  expect(forced.dim).toEqual([])
})
