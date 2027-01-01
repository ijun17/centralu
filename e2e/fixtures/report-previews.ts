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

  test("a card's preview shows large photos that are set in CSS, wherever the report sets them (#3539)", async ({ page }) => {
    await openMock(page)
    await page.getByTestId('intro-card-claude').click()
    const photos: string[] = []
    for (let i = 0; i < 8; i++) photos.push(await photo(page, i ? 600 : 1200, i ? 400 : 900, [200 + i, 30, 30]))
    expect(photos[0]!.length).toBeGreaterThan(2 ** 21)
    const [rule, attribute, before, variable, root, layer, set, content] = photos
    await showReport(
      page,
      `<!doctype html><html style="--root:url('${root}')"><title>Photos</title><style>
      :root{--photo:url('${variable}')}
      body{margin:0;background:#fff}
      img{opacity:0}
      .rule{background:url(${rule}) center/cover}
      .before::before{content:"";position:absolute;inset:0;background:url("${before}") center/cover}
      .variable{background:var(--photo) center/cover}
      .root{background:var(--root) center/cover}
      .layers{background:linear-gradient(rgb(30,150,50),rgb(30,150,50)) 0 0/50% 100% no-repeat,url( "${layer}" ) center/cover}
      .set{background:image-set(url("${set}") 1x) center/cover}
      .content{overflow:hidden}
      .content::before{content:url("${content}")}
      </style>
      <div class="rule" ${at(20, 20)}></div><div ${at(240, 20, `background-image:url(&quot;${attribute}&quot;);background-size:cover`)}></div><div class="before" ${at(460, 20)}></div>
      <div class="variable" ${at(680, 20)}></div><div class="root" ${at(900, 20)}></div><div class="layers" ${at(20, 200)}></div>
      <div class="set" ${at(240, 200)}></div><div class="content" ${at(460, 200)}></div>`,
    )
    const places = { 'of a rule': [120, 80], 'of a style attribute': [340, 80], 'before an element': [560, 80], 'of a variable': [780, 80], 'of a variable of the page': [1000, 80], 'under a layer': [180, 260], 'of a set': [340, 260], 'as content': [560, 260] } as const
    const seen = await previewAt(page, [...Object.values(places), [60, 260]])
    Object.keys(places).forEach((where, i) => expectNear(seen[i]!, RED, `the photo ${where}`))
    expectNear(seen.at(-1)!, GREEN, 'the layer over a photo')
  })

  test("a canvas that is still blank keeps its place, its size and its look in a card's preview", async ({ page }) => {
    await openMock(page)
    await page.getByTestId('intro-card-claude').click()
    await showReport(
      page,
      `<!doctype html><title>Photos</title><style>
      body{margin:0;background:#fff}
      canvas{position:absolute;top:20px;width:200px;height:120px;background:rgb(200,30,30)}
      .class{left:240px;width:auto!important;height:auto!important}
      .own{position:static;width:auto!important;height:auto!important;display:block;margin:200px 0 0 20px;background:rgb(30,150,50)}
      .scaled{position:static;width:200px;height:auto;display:block;margin:0 0 0 20px}
      .inline{position:static;width:auto;height:auto}
      .card{position:absolute;left:460px;top:20px;display:flex}
      .card div{display:flex;flex-direction:column}
      canvas + p{margin:0 0 0 20px;width:200px;height:100px;background:rgb(30,60,210)}
      </style>
      <canvas style="left:20px" width="400" height="240">no drawing</canvas><canvas class="class"></canvas>
      <canvas class="own" width="200" height="120"></canvas><canvas class="scaled" width="400" height="240"></canvas><p></p>
      <div class="card"><div><canvas class="inline" width="200" height="121"></canvas><p style="width:60px"></p></div></div>
      <div style="position:absolute;left:740px;top:20px"><canvas class="inline" width="100" height="120">no drawing</canvas><canvas class="inline" width="100" height="120"></canvas></div>`,
    )
    const wanted: [string, [number, number], Rgb][] = [
      ['the canvas with a style', [200, 120], RED],
      ['the canvas with a class', [420, 150], RED],
      ['the canvas of its own size', [200, 310], GREEN],
      ['the space beside it', [240, 310], [255, 255, 255]],
      ['the canvas as high as its width asks for', [200, 430], RED],
      ['the block that follows a canvas', [120, 490], BLUE],
      ['the canvas in a card as wide as its content', [640, 120], RED],
      ['the block below it', [500, 180], BLUE],
      ['the first of two canvases in a line', [760, 40], RED],
      ['the second', [920, 120], RED],
    ]
    const seen = await previewAt(page, wanted.map(([, place]) => place))
    wanted.forEach(([what, , color], i) => expectNear(seen[i]!, color, what))
  })

  test("a card's preview shows its report as it is once everything has moved into place (#3588)", async ({ page }) => {
    await openMock(page)
    await page.getByTestId('intro-card-claude').click()
    await showReport(
      page,
      `<!doctype html><title>Photos</title><style>
      @keyframes fade{from{opacity:0}to{opacity:1}}
      @keyframes slide{from{transform:translateY(2000px)}}
      @keyframes flash{from{background:rgb(200,30,30)}to{background:rgb(30,60,210)}}
      body{margin:0;background:#fff;animation:fade 1s}
      div,.around::before,.around::after{background:rgb(30,150,50)}
      .fade{animation:fade 1s}
      .hidden{opacity:0;animation:fade 1s .5s forwards}
      .around{background:none}
      .around::before,.around::after{content:"";position:absolute;inset:0 50% 0 0;animation:fade 1s both}
      .around::after{inset:0 0 0 50%}
      .slide{animation:slide 1s both}
      .own{animation:fade 1s both!important}
      .start{transition:opacity 1s .5s;@starting-style{opacity:0}}
      .flash{animation:flash 1s}
      .pulse{animation:fade 1s infinite alternate-reverse}
      </style>
      <div class="fade" ${at(20, 20)}></div><div class="hidden" ${at(240, 20)}></div><div class="around" ${at(460, 20)}></div><div class="slide" ${at(680, 20)}></div>
      <div class="own" ${at(20, 200)}></div><div class="start" ${at(240, 200)}></div><div class="flash" ${at(460, 200)}></div><div class="pulse" ${at(680, 200)}></div>`,
    )
    const places = { 'that fades in': [120, 80], 'that fades in late and stays': [340, 80], 'before an element': [500, 80], 'after an element': [620, 80], 'that moves in from below the first screen': [780, 80], 'whose report insists on its animation': [120, 260], 'with a starting style': [340, 260], 'that flashes once': [560, 260], 'that pulses': [780, 260] } as const
    const seen = await previewAt(page, Object.values(places))
    Object.keys(places).forEach((which, i) => expectNear(seen[i]!, GREEN, `the block ${which}`))
  })

  test('the copy a preview is drawn from holds the first screen alone, each part where the page has it (#2925)', async ({ page }) => {
    await page.addInitScript(() => {
      const src = Object.getOwnPropertyDescriptor(HTMLImageElement.prototype, 'src')!
      Object.defineProperty(HTMLImageElement.prototype, 'src', {
        ...src,
        set(this: HTMLImageElement, value: string) {
          if (value.includes('foreignObject')) console.log(`drawn from ${value}`)
          src.set!.call(this, value)
        },
      })
    })
    const copies: string[] = []
    page.on('console', (said) => {
      const [, picture] = said.text().split('drawn from data:image/svg+xml;charset=utf-8,')
      if (picture) copies.push(decodeURIComponent(picture))
    })
    await openMock(page)
    await page.getByTestId('intro-card-claude').click()
    const list = (tag: string, inside = '') => Array.from({ length: 20 }, (_, i) => `<${tag} class="part">${i < 9 ? `part ${i}` : 'far-below'}${i > 9 ? inside : ''}</${tag}>`).join('')
    const image = `<img src="data:image/svg+xml,${encodeURIComponent('<svg xmlns="http://www.w3.org/2000/svg" width="9" height="9"><desc>far-below</desc></svg>')}">`
    await showReport(
      page,
      `<!doctype html><title>Long</title><style>body{margin:0;background:#fff}body>*{position:absolute;top:20px}.part{height:100px;margin:0;background:rgb(30,150,50)}td{padding:0}.wide{margin:0}.wide i{display:block;width:200px;height:100px}</style>
      <div style="left:20px;background:rgb(30,60,210)">${list('p')}<p class="wide"><i>far-below</i></p><b style="position:absolute;left:0;bottom:2000px;width:50px;height:100px;background:rgb(200,30,30)"></b></div>
      <div style="left:260px;width:200px;display:grid;gap:20px">${list('div', image)}${image}</div>
      <div style="left:500px;width:200px;height:2380px;display:flex;flex-direction:column;justify-content:center;gap:20px">${list('div')}</div>
      <table style="left:740px;border-spacing:0">${Array.from({ length: 20 }, (_, i) => `${i % 10 ? '' : '<tbody>'}<tr><td class="part"${i === 1 ? ' style="background:rgb(30,60,210)"' : ''}>${i < 9 ? i : '<p class="wide"><i>far-below</i></p>'}`).join('')}</table>
      <table style="left:980px;width:200px;border-spacing:0"><tr><td style="background:rgb(30,60,210)">${list('p')}</table>
      <p style="left:1200px;width:60px;margin:0;line-height:100px">${'<b>word<br></b>'.repeat(20)}<b style="position:absolute;left:0;bottom:1900px;width:50px;height:100px;background:rgb(200,30,30)"></b></p>
      <div style="width:16px"><p style="height:740px;margin:0"></p><section style="background:rgb(200,30,30)"><h2 style="margin:80px 0 0">far-below</h2></section></div>
      <svg style="left:1260px" width="20" height="2000"><defs><path id="line"/></defs><rect class="far-below" y="1500" width="9" height="9"/></svg>`,
    )
    const [block, foot, grid, column, cell, row, tall, lines, end] = await previewAt(page, [[200, 60], [40, 60], [440, 150], [680, 150], [920, 60], [920, 150], [1160, 60], [1220, 60], [8, 780]])
    expectNear(block!, GREEN, 'the block as wide as its widest part')
    expectNear(foot!, RED, 'the mark set from the foot of the block')
    expectNear(grid!, GREEN, 'the second part of the grid')
    expectNear(column!, GREEN, 'the second part of the centered column')
    expectNear(cell!, GREEN, 'the cell as wide as the widest of its column')
    expectNear(row!, BLUE, 'the second row')
    expectNear(tall!, GREEN, 'the top of the cell that is taller than the screen')
    expectNear(lines!, RED, 'the mark set from the foot of the marked words')
    expectNear(end!, [255, 255, 255], 'the end of the screen, above a heading that begins below it')

    expect(copies.length).toBeGreaterThan(0)
    for (const copy of copies) {
      expect(copy).toContain('part 6')
      expect(copy).not.toContain('far-below')
    }
  })

  test('a part that only the page\'s scroll bar moves below the first screen stands in the preview, which has no bar (#2925)', async ({ page }) => {
    await openMock(page)
    await page.getByTestId('intro-card-claude').click()
    const half = (color: Rgb) => `<div style="float:left;width:640px;height:900px;background:rgb(${color.join()})"></div>`
    await showReport(page, `<!doctype html><title>Bar</title><style>::-webkit-scrollbar{width:40px}body{margin:0}</style>${half(GREEN)}${half(RED)}`)
    const [left, right] = await previewAt(page, [[300, 400], [900, 400]])
    expectNear(left!, GREEN, 'the left half')
    expectNear(right!, RED, 'the right half')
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
