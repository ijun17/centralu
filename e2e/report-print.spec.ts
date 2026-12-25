import { expect, test, type Frame, type Page } from '@playwright/test'
import { printPage } from '../packages/agent-host/src/miniapps/views/print-page.js'
import { forPrint } from '../packages/agent-host/src/reports/print-script.js'

const ADDRESS = 'http://127.0.0.1:4100/key/'
const DOCUMENT = `${ADDRESS}document`

const block = (height: number, words = '') => `<div style="height:${height}px;background:#9cf">${words}</div>`

const plain = (body: string) => `<!doctype html><title>Report</title><style>body{margin:0}</style>${body}`

async function serve(page: Page, html: string): Promise<void> {
  await page.addInitScript(() => {
    ;(window as any).__prints = 0
    window.print = () => void (window as any).__prints++
  })
  const served = printPage(DOCUMENT, 'Report')
  await page.route(`${ADDRESS}**`, (route) => {
    const isDocument = route.request().url() === DOCUMENT
    return route.fulfill({ contentType: 'text/html; charset=utf-8', headers: { 'Content-Security-Policy': isDocument ? served.documentCsp : served.csp }, body: isDocument ? forPrint(html) : served.body })
  })
}

async function printed(page: Page, html: string): Promise<Frame> {
  await serve(page, html)
  await page.goto(ADDRESS)
  const report = page.frame({ url: DOCUMENT })!
  await expect.poll(() => report.evaluate(() => (window as any).__prints)).toBe(1)
  return report
}

const pageHeight = (report: Frame): Promise<number> =>
  report.evaluate(() => {
    const rule = [...document.styleSheets].flatMap((s) => [...s.cssRules]).findLast((r) => r.cssText.startsWith('@page'))
    return Number(/size: ?1280px (\d+)px/.exec(rule?.cssText ?? '')?.[1])
  })

async function sheetsOf(page: Page): Promise<number[]> {
  await page.goto(DOCUMENT)
  await expect.poll(() => page.evaluate(() => (window as any).__prints)).toBe(1)
  const pdf = (await page.pdf({ preferCSSPageSize: true })).toString('latin1')
  return [...pdf.matchAll(/\/MediaBox\s*\[\s*0\s+0\s+[\d.]+\s+([\d.]+)/g)].map((m) => Math.round((Number(m[1]) * 96) / 72))
}

for (const [height, sheet] of [[301, 304], [800, 800], [801, 804], [803, 804], [19200, 19200]] as const) {
  test(`a report ${height} px high prints on one page (#3201)`, async ({ page, browserName }) => {
    expect(await pageHeight(await printed(page, plain(block(height))))).toBe(sheet)
    if (browserName === 'chromium') expect(await sheetsOf(page)).toEqual([sheet])
  })
}

test('a longer report prints on equal pages, with room for a row or a heading that moves to the next one (#3201)', async ({ page, browserName }) => {
  const part = `<h2>Part</h2><table>${`<tr><td>${block(150, 'row')}</td></tr>`.repeat(40)}</table>`
  const report = await printed(page, plain(part.repeat(8)))
  const height = await report.evaluate(() => document.documentElement.scrollHeight)
  const sheet = await pageHeight(report)
  expect(height).toBeGreaterThan(2 * 19200)
  expect(sheet).toBeGreaterThan(height / 3)
  expect(sheet).toBeLessThan(height / 3 + 400)
  expect(await report.locator('h2').first().evaluate((el) => getComputedStyle(el).breakAfter)).toBe('avoid')
  if (browserName === 'chromium') expect(await sheetsOf(page)).toEqual([sheet, sheet, sheet])
})

test('what a report folds or scrolls is printed whole, without a scroll bar (#3201)', async ({ page }) => {
  const cells = Array.from({ length: 24 }, (_, i) => `<td style="white-space:nowrap;padding:6px">Column number ${i}</td>`).join('')
  const report = await printed(
    page,
    plain(`<main style="width:900px"><div id="wide" style="overflow-x:auto;border:1px solid"><table><tr>${cells}</tr></table></div>
      <div id="tall" style="max-height:120px;overflow:auto">${block(700, 'long list')}</div>
      <details name="parts"><summary>More</summary><p id="folded">Inside</p></details><details name="parts"><summary>Last</summary>Inside too</details></main>`),
  )
  const box = (selector: string) => report.locator(selector).evaluate((el) => { const r = el.getBoundingClientRect(); return { right: r.right, height: r.height } })
  expect(await report.locator('#wide').evaluate((el) => getComputedStyle(el).overflowX)).toBe('visible')
  const { right } = await box('#wide td:last-child')
  expect(right).toBeLessThanOrEqual(901)
  expect(right).toBeGreaterThan(800)
  expect((await box('#tall')).height).toBe(700)
  await expect(report.locator('#folded')).toBeVisible()
})

for (const [style, width] of [['', 1280], ['html{width:960px}', 960]] as const) test(`a report ${width} px wide that has loaded before its frame has a size is unfolded once it has one (#3201)`, async ({ page }) => {
  await serve(page, plain(`<style>${style}</style><div style="overflow-x:auto"><div id="wide" style="width:2560px;height:50px"></div></div>`))
  await page.route(ADDRESS, (route) => route.fulfill({ contentType: 'text/html', body: `<iframe sandbox="allow-scripts" style="border:0;width:0;height:0" src="${DOCUMENT}"></iframe>` }))
  await page.clock.install()
  await page.goto(ADDRESS)
  const report = page.frame({ url: DOCUMENT })!
  expect(await report.evaluate(() => document.fonts.ready.then(() => new Promise((seen) => new ResizeObserver(() => seen([document.readyState, innerWidth])).observe(document.body))))).toEqual(['complete', 0])
  await page.clock.runFor(1000)
  await page.locator('iframe').evaluate((el) => (el.style.cssText = 'border:0;width:1280px;height:800px'))
  await expect.poll(() => page.clock.runFor(1000).then(() => report.evaluate(() => (window as any).__prints))).toBe(1)
  expect(await report.locator('#wide').evaluate((el) => Math.round(el.getBoundingClientRect().width))).toBe(width)
})

test('a report is printed once it stands still, with what its script adds and its lazy images (#3201)', async ({ page }) => {
  const image = `data:image/svg+xml,${encodeURIComponent('<svg xmlns="http://www.w3.org/2000/svg" width="600" height="900"/>')}`
  const report = await printed(
    page,
    plain(`<div id="late"></div>${block(5000)}<img loading="lazy" style="display:block" src="${image}"><style>@page{size:A4}</style><script>function print(){};addEventListener('load', () => requestAnimationFrame(() => requestAnimationFrame(() => (document.getElementById('late').style.height = '2100px'))))</script>`),
  )
  expect(await pageHeight(report)).toBe(8000)
})

test('a report that prints takes its page nowhere and opens no other (#3201)', async ({ page, context }) => {
  const dialogs: string[] = []
  page.on('dialog', (d) => {
    dialogs.push(d.type())
    void d.dismiss()
  })
  const report = await printed(page, plain(`<p>Report</p><script>alert('a');try{top.location='http://127.0.0.1:1/top'}catch{};try{open('http://127.0.0.1:1/new')}catch{};window.tried=true</script>`))
  expect(await report.evaluate(() => [(window as any).tried, origin])).toEqual([true, 'null'])
  expect(dialogs).toEqual(['alert'])
  const refused = page.waitForEvent('console', (m) => /content security policy/i.test(m.text()))
  await report.evaluate(() => void setTimeout(() => (location.href = 'http://127.0.0.1:1/self')))
  await refused
  expect(page.url()).toBe(ADDRESS)
  expect(context.pages()).toHaveLength(1)
})
