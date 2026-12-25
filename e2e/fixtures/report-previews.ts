import { expect, test, type FrameLocator, type Page } from '@playwright/test'
import { captureOnly } from '../../packages/agent-host/src/reports/report-scripts.js'
import { openMock } from './mock-page.js'
import { inMode } from '../../packages/agent-host/src/reports/report-styles.js'
import { serveReportPage, type ShownMode } from './report-page.js'

type Rgb = [number, number, number]

const CAPTURE_MS = 8000
const RED: Rgb = [200, 30, 30]
const GREEN: Rgb = [30, 150, 50]
const BLUE: Rgb = [30, 60, 210]

const photo = (page: Page, width: number, height: number, color: Rgb): Promise<string> =>
  page.evaluate(
    ([width, height, color]) => {
      const c = document.createElement('canvas')
      c.width = width
      c.height = height
      const x = c.getContext('2d')!
      const px = x.createImageData(width, height)
      let seed = 7
      for (let i = 0; i < px.data.length; i++) {
        seed = (seed * 48271) % 2147483647
        px.data[i] = i % 4 === 3 ? 255 : color[i % 4]! + (seed % 40) - 20
      }
      x.putImageData(px, 0, 0)
      return c.toDataURL('image/png')
    },
    [width, height, color] as const,
  )

const at = (left: number, top: number, more = '') => `style="position:absolute;left:${left}px;top:${top}px;width:200px;height:120px;${more}"`

async function showReport(page: Page, html: string): Promise<void> {
  await serveReportPage(page, (capture, mode) => (capture ? captureOnly(inMode(html, mode), 'n') : inMode(html, mode)))
  await page.evaluate(() => {
    const m = (window as any).__mock
    m.mockReports.write({ id: '2026-12-15-photos', title: 'Photos', modifiedAt: Date.now(), path: '/Users/you/Centralu/reports/2026-12-15-photos', sessionId: null, projectId: null, machine: null, html: '' })
  })
  await page.getByTestId('report-button').click()
  await expect(page.getByTestId('report-preview')).toBeVisible({ timeout: CAPTURE_MS })
}

const previewAt = (page: Page, places: readonly (readonly [number, number])[]): Promise<Rgb[]> =>
  page.getByTestId('report-preview').evaluate((img: HTMLImageElement, places) => {
    const c = document.createElement('canvas')
    c.width = img.naturalWidth
    c.height = img.naturalHeight
    const x = c.getContext('2d')!
    x.drawImage(img, 0, 0)
    return places.map(([left, top]) => [...x.getImageData(left / 2, top / 2, 1, 1).data].slice(0, 3) as [number, number, number])
  }, places)

function expectNear(seen: Rgb, wanted: Rgb, what: string): void {
  const off = Math.max(...seen.map((v, i) => Math.abs(v - wanted[i]!)))
  expect(off, `${what} is rgb(${seen.join()}), wanted about rgb(${wanted.join()})`).toBeLessThan(30)
}

const showCentraluIn = (page: Page, mode: ShownMode): Promise<void> =>
  page.evaluate((themeMode) => (window as any).__store.getState().setPrefs({ themeMode }), mode)

async function openedReport(page: Page): Promise<FrameLocator> {
  await page.getByTestId('report-card').getByRole('button', { name: /Photos/ }).click()
  return page.frameLocator('[data-testid="report-frame"]').frameLocator('iframe')
}

const backgroundOf = (report: FrameLocator, selector: string): Promise<Rgb> =>
  report.locator(selector).evaluate((el) => getComputedStyle(el).backgroundColor.match(/\d+/g)!.slice(0, 3).map(Number) as [number, number, number])

export function reportPreviewTests(): void {
  test("a card's preview shows the images of its report: several, a large one, a lazy one and one sized by itself (#3131)", async ({ page }) => {
    await openMock(page)
    await page.getByTestId('intro-card-claude').click()
    const small = await photo(page, 200, 120, GREEN)
    const wide = await photo(page, 600, 120, BLUE)
    const large = await photo(page, 1200, 800, RED)
    await showReport(
      page,
      `<!doctype html><title>Photos</title><body style="margin:0;background:#fff">
      <img ${at(20, 20)} src="${small}"><img ${at(240, 20, 'object-fit:cover;border:4px solid #000;border-radius:20px')} src="${wide}">
      <img ${at(460, 20)} loading="lazy" src="${large}"><img ${at(680, 20)} src="${large}">
      <div style="position:absolute;left:20px;top:200px"><img style="width:200px;display:block" src="${large}"><p style="margin:0;width:200px;height:100px;background:rgb(30,60,210)"></p></div>
      </body>`,
    )
    const [first, bordered, late, big, own, below] = await previewAt(page, [[120, 80], [340, 80], [560, 80], [780, 80], [120, 260], [120, 380]])
    expectNear(first!, GREEN, 'the first image')
    expectNear(bordered!, BLUE, 'the image with a border')
    expectNear(big!, RED, 'the large image')
    expectNear(late!, RED, 'the lazy image')
    expectNear(own!, RED, 'the image sized by itself')
    expectNear(below!, BLUE, 'the block below it')
  })

  test('a large image that touches one already drawn is waited for too (#3131)', async ({ page }) => {
    await openMock(page)
    await page.getByTestId('intro-card-claude').click()
    const small = await photo(page, 200, 120, GREEN)
    const large = await photo(page, 1200, 800, RED)
    await showReport(page, `<!doctype html><title>Photos</title><body style="margin:0;background:#fff"><img ${at(21, 20)} src="${small}"><img ${at(221, 20)} src="${large}"></body>`)
    const [first, touching] = await previewAt(page, [[120, 80], [321, 80]])
    expectNear(first!, GREEN, 'the small image')
    expectNear(touching!, RED, 'the large image')
  })

  for (const [mode, colorScheme] of [['dark', 'light'], ['light', 'dark']] as const) {
    test(`a report and its preview are ${mode} when Centralu is, on a ${colorScheme} system (#3131, #3213)`, async ({ page }) => {
      await page.emulateMedia({ colorScheme })
      await openMock(page)
      await page.getByTestId('intro-card-claude').click()
      await showCentraluIn(page, mode)
      await showReport(
        page,
        `<!doctype html><title>Photos</title><style>
        :root{color:light-dark(rgb(20,20,20),rgb(230,230,230));--card:light-dark(rgb(240,240,240),rgb(60,60,60))}
        html{color-scheme:light dark}
        #words{background:currentColor}
        body{margin:0;background:light-dark(rgb(255,255,255),rgb(20,20,20))}
        #card{background:var(--card)}
        #query{background:rgb(210,220,250)}
        @media (prefers-color-scheme: dark){#query{background:rgb(30,40,90)}}
        </style><body><div id="card" ${at(20, 20)}></div><div id="query" ${at(240, 20)}></div><div id="words" ${at(460, 20)}></div></body>`,
      )
      const [card, query, words, body] = await previewAt(page, [[120, 80], [340, 80], [560, 80], [800, 500]])
      const report = await openedReport(page)
      expectNear(card!, await backgroundOf(report, '#card'), 'the card with light-dark()')
      expectNear(query!, await backgroundOf(report, '#query'), 'the block with a media query')
      expectNear(words!, await backgroundOf(report, '#words'), 'the color of the words')
      expectNear(body!, await backgroundOf(report, 'body'), 'the page')
      const looks = { dark: [[60, 60, 60], [30, 40, 90], [230, 230, 230], [20, 20, 20]], light: [[240, 240, 240], [210, 220, 250], [20, 20, 20], [255, 255, 255]] } as const
      const shown = () => Promise.all(['#card', '#query', '#words', 'body'].map((selector) => backgroundOf(report, selector)))
      expect(await shown()).toEqual(looks[mode])
      const other = mode === 'dark' ? 'light' : 'dark'
      await showCentraluIn(page, other)
      await expect.poll(shown).toEqual(looks[other])
    })
  }

  test('a report that leaves its background to the system is dark throughout when Centralu is (#3131, #3213)', async ({ page }) => {
    await page.emulateMedia({ colorScheme: 'light' })
    await openMock(page)
    await page.getByTestId('intro-card-claude').click()
    await showReport(page, `<!doctype html><title>Photos</title><meta name="color-scheme" content="light dark"><style>*{transition:all .2s}</style><body><div id="page" ${at(20, 20, 'background:Canvas')}></div></body>`)
    const [card, body] = await previewAt(page, [[120, 80], [800, 500]])
    const opened = await backgroundOf(await openedReport(page), '#page')
    expect(Math.max(...opened)).toBeLessThan(60)
    expectNear(card!, opened, 'a block in the color of the page')
    expectNear(body!, opened, 'the page')
  })

  test('a report made for light alone keeps its light preview on a dark system (#3131)', async ({ page }) => {
    await page.emulateMedia({ colorScheme: 'dark' })
    await openMock(page)
    await page.getByTestId('intro-card-claude').click()
    await showReport(page, `<!doctype html><title>Photos</title><body><div ${at(20, 20, 'background:light-dark(rgb(240,240,240),rgb(60,60,60))')}></div></body>`)
    const [card, body] = await previewAt(page, [[120, 80], [800, 500]])
    expectNear(card!, [240, 240, 240], 'the card')
    expectNear(body!, [255, 255, 255], 'the page')
  })

  test('a report with an image that never shows still gets its preview in the time a capture has (#3131)', async ({ page }) => {
    await openMock(page)
    await page.getByTestId('intro-card-claude').click()
    const small = await photo(page, 200, 120, GREEN)
    await showReport(
      page,
      `<!doctype html><title>Photos</title><body style="margin:0;background:#fff"><img ${at(20, 20)} src="${small}"><img ${at(240, 20, 'opacity:0')} src="${small}"></body>`,
    )
    const [shown] = await previewAt(page, [[120, 80]])
    expectNear(shown!, GREEN, 'the image that shows')
  })
}
