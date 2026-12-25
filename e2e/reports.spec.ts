import { test, expect, type Page } from '@playwright/test'
import { INTERNAL_DRAG_MIME } from '@cc/protocol'
import { captureOnly, withLinkRelay } from '../packages/agent-host/src/reports/report-scripts.js'
import { openMock } from './fixtures/mock-page.js'
import { serveReportPage, startReportServer } from './fixtures/report-page.js'
import { screenshots } from './fixtures/screenshots.js'
import { shownBytes } from './fixtures/shown-bytes.js'

const HOUR = 60 * 60 * 1000

async function start(page: Page, reports: { id: string; title: string; ago: number; projectId?: string; sessionId?: string; machine?: string; png?: string; html?: string }[]) {
  await openMock(page)
  await page.getByTestId('intro-card-claude').click()
  await page.evaluate((list) => {
    const m = (window as any).__mock
    ;(window as any).__store.setState({ machines: { box: { id: 'box', name: 'Box', status: 'connected' } } })
    for (const r of list) {
      if (r.png) m.mockReports.previews.set(r.machine ? `${r.machine}/${r.id}` : r.id, r.png)
      m.mockReports.write({
        id: r.id,
        title: r.title,
        modifiedAt: Date.now() - r.ago,
        path: `/Users/you/Centralu/reports/${r.id}`,
        sessionId: r.sessionId ?? null,
        projectId: r.projectId ?? null,
        machine: r.machine ?? null,
        html: r.html ?? `<title>${r.title}</title><h1>${r.title}</h1>`,
      })
    }
  }, reports)
  await page.getByTestId('report-button').click()
}

test('the Report view starts empty, and says where reports come from', async ({ page }) => {
  await start(page, [])
  await expect(page.getByTestId('report-view-name')).toHaveText('Report')
  await expect(page.getByTestId('report-empty')).toContainText('No reports yet')
  await screenshots(page, 'report-empty')
  await expect(page.getByTestId('report-button')).toHaveAttribute('aria-pressed', 'true')
})

test('a card per report, newest first, opens full size and comes back to all reports', async ({ page }) => {
  await start(page, [
    { id: '2026-12-14-sales', title: 'Sales by region', ago: 30 * HOUR },
    { id: '2026-12-15-gpu-memory', title: 'GPU memory', ago: 2 * HOUR },
  ])
  const cards = page.getByTestId('report-card')
  await expect(cards).toHaveCount(2)
  await expect(cards.nth(0)).toHaveAttribute('data-report', '2026-12-15-gpu-memory')
  await expect(cards.nth(0)).toContainText('2h ago')
  await expect(cards.nth(0).getByTestId('report-preview')).toBeVisible()
  await expect.poll(() => page.evaluate(() => [...(window as any).__mock.mockReports.previews.keys()].sort())).toEqual(['2026-12-14-sales', '2026-12-15-gpu-memory'])
  await cards.nth(1).getByRole('button', { name: /Sales by region/ }).click()
  await expect(page.getByTestId('report-title')).toHaveText('Sales by region')
  await expect(page.frameLocator('[data-testid="report-frame"]').locator('h1')).toHaveText('Sales by region')
  await page.getByTestId('report-back').click()
  await expect(page.getByTestId('report-card')).toHaveCount(2)
  await page.getByTestId('nav-back').click()
  await expect(page.getByTestId('report-title')).toHaveText('Sales by region')
})

test('a search narrows the cards by report and project name, outlives an opened report, and Escape clears it', async ({ page }) => {
  await start(page, [
    { id: '2026-12-15-gpu', title: 'GPU memory by panel count', ago: HOUR, projectId: 'atlas' },
    { id: '2026-12-15-sales', title: 'Sales by region', ago: 2 * HOUR, projectId: 'shop', machine: 'box' },
    { id: '2026-12-14-korean', title: '하늘 보고서'.normalize('NFD'), ago: 30 * HOUR },
  ])
  await page.evaluate(() =>
    (window as any).__store.setState((s: any) => ({ projects: { ...s.projects, atlas: { id: 'atlas', name: 'Atlas' }, shop: { id: 'shop', name: 'Corner Shop' } } })),
  )
  const cards = page.getByTestId('report-card')
  const field = page.getByTestId('report-search')
  await expect(cards).toHaveCount(3)
  await screenshots(page, 'report-search-idle')

  await field.fill('shop  SALES')
  await expect(cards).toHaveCount(1)
  await expect(cards).toHaveAttribute('data-report', '2026-12-15-sales')
  await screenshots(page, 'report-search-found')
  await cards.getByRole('button', { name: /Sales by region/ }).click()
  await page.getByTestId('report-back').click()
  await expect(field).toHaveValue('shop  SALES')
  await expect(cards).toHaveCount(1)

  await field.fill('nothing like it')
  await expect(page.getByTestId('report-no-results')).toBeVisible()
  await expect(page.getByTestId('report-empty')).toHaveCount(0)
  await screenshots(page, 'report-search-none')
  await field.press('Escape')
  await expect(field).toHaveValue('')
  await expect(cards).toHaveCount(3)

  for (const forming of ['ㅎ', '하', '한', '하느', '하늘']) {
    await field.evaluate((el: HTMLInputElement, value) => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(el, value)
      el.dispatchEvent(new InputEvent('input', { bubbles: true, isComposing: true, data: value.slice(-1) }))
    }, forming)
    await expect(field).toHaveValue(forming)
    await expect(cards).toHaveAttribute('data-report', '2026-12-14-korean')
  }
  await field.dispatchEvent('keydown', { key: 'Escape', isComposing: true, bubbles: true })
  await expect(field).toHaveValue('하늘')

  await page.getByTestId('assistant-button').click()
  await expect(page.getByTestId('report-view')).toHaveCount(0)
  await page.getByTestId('report-button').click()
  await expect(field).toHaveValue('')
  await expect(cards).toHaveCount(3)
})

const page_ = (title: string, accent: string, bars: number[]) =>
  `<!doctype html><title>${title}</title><body style="margin:0;font:15px system-ui;background:#fbfaf7;color:#1d1d1f"><main style="padding:40px 56px"><h1 style="margin:0">${title}</h1><div style="display:flex;gap:14px;align-items:flex-end;height:240px;margin-top:32px">${bars.map((h) => `<div style="flex:1;height:${h}%;background:${accent};border-radius:6px 6px 0 0"></div>`).join('')}</div></main></body>`

test('a card shows its kept preview over the poster, and opens full size', async ({ page, context }) => {
  const reports = [
    { id: '2026-12-15-gpu-memory', title: 'GPU memory by panel count', html: page_('GPU memory by panel count', '#5b7cfa', [40, 65, 90, 55]), ago: HOUR },
    { id: '2026-12-15-sales', title: 'Sales by region, Q4', html: page_('Sales by region, Q4', '#2fa37a', [80, 50, 35]), ago: 4 * HOUR },
    { id: '2026-12-14-flaky-tests', title: 'Flaky tests this week', html: page_('Flaky tests this week', '#e0703a', [30, 70, 45, 95, 20]), ago: 26 * HOUR },
  ]
  const render = await context.newPage()
  await render.setViewportSize({ width: 1280, height: 800 })
  const shots: string[] = []
  for (const r of reports) {
    await render.setContent(r.html)
    shots.push((await render.screenshot({ scale: 'css' })).toString('base64'))
  }
  await render.close()
  await start(page, reports.map((r, i) => ({ ...r, png: shots[i] })))
  await expect(page.getByTestId('report-preview')).toHaveCount(3)
  await expect(page.getByTestId('report-poster')).toHaveCount(0)
  await page.locator('[data-report="2026-12-15-sales"]').hover()
  await screenshots(page, 'report-grid')
  await page.locator('[data-report="2026-12-15-gpu-memory"]').getByRole('button', { name: /GPU memory/ }).click()
  await expect(page.getByTestId('report-title')).toHaveText('GPU memory by panel count')
  await screenshots(page, 'report-full')
})

test('Delete asks, moves the folder to the Trash and takes the card away', async ({ page }) => {
  await start(page, [
    { id: '2026-12-15-keep', title: 'Keep', ago: HOUR },
    { id: '2026-12-15-drop', title: 'Drop', ago: 2 * HOUR },
  ])
  const card = page.locator('[data-report="2026-12-15-drop"]')
  await card.hover()
  await card.getByTestId('report-menu').click()
  await expect(page.getByTestId('report-go-session')).toHaveCount(0)
  await page.getByTestId('report-delete-open').click()
  const dialog = page.getByTestId('report-delete')
  await expect(dialog.getByRole('dialog', { name: 'Delete this report?' })).toBeVisible()
  await expect(dialog).toContainText('Delete this report?')
  await expect(dialog).toContainText('Its folder moves to the Trash.')
  await screenshots(page, 'report-delete')
  await dialog.getByTestId('report-delete-yes').click()
  await expect(page.getByTestId('report-card')).toHaveCount(1)
  await expect.poll(() => page.evaluate(() => (window as any).__mock.mockReports.removed)).toEqual(['2026-12-15-drop'])
})

test('the menu opens the report in the browser and copies its folder', async ({ page, context }) => {
  await context.grantPermissions(['clipboard-read', 'clipboard-write']).catch(() => {})
  await start(page, [{ id: '2026-12-15-plan', title: 'Plan', ago: HOUR }])
  const card = page.getByTestId('report-card')
  await card.hover()
  await card.getByTestId('report-menu').click()
  await page.getByTestId('report-open-browser').click()
  await expect.poll(() => page.evaluate(() => (window as any).__mock.mockReports.opened)).toEqual(['2026-12-15-plan'])
  await card.getByTestId('report-menu').click()
  await page.getByTestId('report-copy-path').click()
  await expect(page.getByTestId('report-copy-path')).toHaveText('Copied')
})

test("Save as PDF… opens a page that prints the report in the mode shown, a linked machine's too, and says why when there is none (#3201)", async ({ page }) => {
  await start(page, [{ id: '2026-12-15-plan', title: 'Plan', ago: HOUR, machine: 'box' }])
  await page.evaluate(() => {
    const m = (window as any).__mock
    ;(window as any).__store.getState().setPrefs({ themeMode: 'light' })
    const shown = m.reports.frame
    m.reports.frame = async (p: { print?: boolean }) => {
      if (!p.print) return shown(p)
      ;(window as any).__asked = p
      const { __refused: refused, __older: older } = window as any
      return refused ? { url: null, refused } : { url: 'http://127.0.0.1:4100/print/', refused: null, prints: older ? undefined : true }
    }
  })
  const save = async () => {
    await page.getByTestId('report-card').hover()
    await page.getByTestId('report-menu').click()
    await expect(page.getByTestId('report-save-pdf')).toHaveText('Save as PDF…')
    await screenshots(page, 'report-menu')
    await page.getByTestId('report-save-pdf').click()
  }
  await save()
  const opened = () => page.evaluate(() => (window as any).__mock.openedUrls)
  await expect.poll(opened).toEqual(['http://127.0.0.1:4100/print/'])
  expect(await page.evaluate(() => (window as any).__asked)).toMatchObject({ id: '2026-12-15-plan', machine: 'box', mode: 'light', print: true })
  for (const [refused, why] of [['gone', 'its folder was moved or deleted'], ['too_large', 'it is too large']] as const) {
    await page.evaluate((r) => ((window as any).__refused = r), refused)
    await save()
    await expect(page.getByTestId('toast')).toContainText(`Could not save this report as a PDF: ${why}`)
  }
  await page.evaluate(() => Object.assign(window, { __refused: null, __older: true }))
  await save()
  await expect(page.getByTestId('toast')).toContainText('Update Centralu to save reports as PDF')
  expect(await opened()).toHaveLength(1)
})

test('a report deleted outside leaves the full view for the grid', async ({ page }) => {
  await start(page, [{ id: '2026-12-15-plan', title: 'Plan', ago: HOUR }])
  await page.getByTestId('report-card').getByRole('button', { name: /Plan/ }).click()
  await expect(page.getByTestId('report-full')).toBeVisible()
  await page.evaluate(() => {
    const m = (window as any).__mock
    m.mockReports.reportFiles.delete('2026-12-15-plan')
    m.emit({ type: 'reports_changed' })
  })
  await expect(page.getByTestId('report-empty')).toBeVisible()
})

test('a press in a report closes the usage panel, as a press anywhere else outside it does (#2953)', async ({ page }) => {
  await start(page, [{ id: '2026-12-15-costs', title: 'Costs', ago: HOUR }])
  await page.getByTestId('report-card').getByRole('button', { name: /Costs/ }).click()
  await page.getByTestId('usage-donut-claude').click()
  await expect(page.getByTestId('usage-drop')).toBeVisible()
  await page.frameLocator('[data-testid="report-frame"]').locator('h1').click()
  await expect(page.getByTestId('usage-drop')).toHaveCount(0)
})

test('a report shows its first text while the rest of it still arrives, cannot take its frame elsewhere, and has no origin, also when opened by itself (#3200)', async ({ page }) => {
  await start(page, [{ id: '2026-12-15-long', title: 'Long', ago: HOUR }])
  await expect(page.getByTestId('report-preview')).toBeVisible()
  let finish = () => {}
  const server = await startReportServer(new URL(page.url()).origin, (res) => {
    res.write(withLinkRelay(`<!doctype html><title>Long</title><h1>First words</h1>${'<p>and more</p>'.repeat(200)}`))
    finish = () => res.end('<p id="last">Last words</p>')
  })
  try {
    await page.evaluate((url) => ((window as any).__mock.reports.frame = async () => ({ url, refused: null })), server.url)
    await page.getByTestId('report-card').getByRole('button', { name: /Long/ }).click()
    const framing = page.frameLocator('[data-testid="report-frame"]')
    const report = framing.frameLocator('iframe')
    await expect(report.locator('h1')).toHaveText('First words')
    await expect(report.locator('#last')).toHaveCount(0)
    finish()
    await expect(report.locator('#last')).toHaveText('Last words')
    await framing.locator('body').evaluate(() => {
      document.addEventListener('securitypolicyviolation', (e) => ((window as any).__blocked = e.effectiveDirective))
    })
    await report.locator('body').evaluate(() => void (location.href = '/elsewhere')).catch(() => {})
    await expect.poll(() => framing.locator('body').evaluate(() => (window as any).__blocked)).toBe('frame-src')
    expect(server.asked).toEqual(['/', '/document'])
    expect(await report.locator('body').evaluate(() => self.origin)).toBe('null')
    const byItself = await page.context().newPage()
    await byItself.goto(`${server.url}document`, { waitUntil: 'commit' })
    expect(await byItself.evaluate(() => self.origin)).toBe('null')
    await byItself.close()
  } finally {
    server.close()
  }
})

test('a preview that cannot be drawn lets the next one start without waiting for its time limit (#3200)', async ({ page }) => {
  await start(page, [])
  await expect(page.getByTestId('report-empty')).toBeVisible()
  const picture = `<img width="80" height="60" src="data:image/svg+xml,${encodeURIComponent('<svg xmlns="http://www.w3.org/2000/svg" width="80" height="60"/>')}">`
  const asked = ['<!doctype html><p>&#1;</p>', `<!doctype html><p>&#1;</p>${picture}`, '<!doctype html><p>fine</p>']
  await serveReportPage(page, () => captureOnly(asked.shift() ?? '', 'n'))
  await page.evaluate(() => {
    const real = window.setTimeout
    window.setTimeout = ((run: () => void, ms?: number) => ((ms ?? 0) > 3000 ? 0 : real(run, ms))) as typeof window.setTimeout
    const { mockReports, reports } = (window as any).__mock
    const frame = reports.frame
    const framed: unknown[] = ((window as any).__framed = [])
    reports.frame = (p: { modifiedAt?: number }) => (framed.push(p.modifiedAt), frame(p))
    for (const [id, modifiedAt] of [['2026-12-15-broken', 3], ['2026-12-15-broken-picture', 2], ['2026-12-15-fine', 1]] as const)
      mockReports.write({ id, title: id, modifiedAt, path: `/r/${id}`, sessionId: null, projectId: null, html: '' })
  })
  await expect(page.getByTestId('report-card')).toHaveCount(3)
  await expect.poll(() => page.evaluate(() => [...(window as any).__mock.mockReports.previews.keys()])).toEqual(['2026-12-15-fine'])
  expect(asked).toEqual([])
  expect(await page.evaluate(() => (window as any).__framed)).toEqual([3, 2, 1])
})

test('a link the report posts asks before it opens, keeps the first link asked, and drops one that is not web or mail', async ({ page }) => {
  const post = (href: string) => `parent.postMessage({ centraluReport: { kind: 'link', href: '${href}' } }, '*')`
  const html = `<title>Links</title><button id="bad" onclick="${post('file:///etc/passwd')}">bad</button><button id="go" onclick="${post('https://example.com/a')};${post('https://example.com/swapped')}">go</button>`
  await start(page, [{ id: '2026-12-15-links', title: 'Links', ago: HOUR, html }])
  await page.getByTestId('report-card').getByRole('button', { name: /Links/ }).click()
  const frame = page.frameLocator('[data-testid="report-frame"]')
  await frame.locator('#bad').click()
  await frame.locator('#go').click()
  const ask = page.getByTestId('report-link-ask')
  await expect(ask).toContainText('https://example.com/a')
  await ask.getByTestId('report-link-open').click()
  await expect.poll(() => page.evaluate(() => (window as any).__mock.openedUrls)).toEqual(['https://example.com/a'])
  await expect(ask).toHaveCount(0)
})

test("an image dragged in a report carries Centralu's mark, in a link too, and dragged words or a dragged link still land as text (#2985)", async ({ page }) => {
  const html = `<!doctype html><title>Chart</title><body><img id="chart" width="80" height="60" src="data:image/svg+xml,${encodeURIComponent('<svg xmlns="http://www.w3.org/2000/svg" width="80" height="60"><rect width="80" height="60" fill="teal"/></svg>')}"><p><span id="words">retries</span> <a id="plain" href="https://example.com/a">the run</a> <a id="pictured" href="https://example.com/b"><svg width="40" height="40"><rect width="40" height="40"/></svg></a></p><textarea id="notes"></textarea></body>`
  await start(page, [{ id: '2026-12-15-chart', title: 'Chart', ago: HOUR }])
  await expect(page.getByTestId('report-preview')).toBeVisible()
  await serveReportPage(page, () => withLinkRelay(html))
  await page.getByTestId('report-card').getByRole('button', { name: /Chart/ }).click()
  const report = page.frameLocator('[data-testid="report-frame"]').frameLocator('iframe')
  await expect(report.locator('#chart')).toBeVisible()
  await report.locator('body').evaluate(() => {
    window.addEventListener('dragstart', (e) => ((window as any).__drag = { on: (e.target as Element).id, types: [...e.dataTransfer!.types], prevented: e.defaultPrevented }))
  })
  const last = () => report.locator('body').evaluate(() => (window as any).__drag)
  await report.locator('#chart').dragTo(report.locator('#notes'))
  await expect.poll(last).toMatchObject({ on: 'chart', prevented: false })
  expect((await last()).types).toContain(INTERNAL_DRAG_MIME)
  await report.locator('#notes').evaluate((el: HTMLTextAreaElement) => (el.value = ''))
  await report.locator('#pictured').dragTo(report.locator('#notes'))
  await expect.poll(last).toMatchObject({ on: 'pictured' })
  expect((await last()).types).toContain(INTERNAL_DRAG_MIME)
  await report.locator('#notes').evaluate((el: HTMLTextAreaElement) => (el.value = ''))
  const lands = async (id: string, text: RegExp) => {
    await report.locator(`#${id}`).dragTo(report.locator('#notes'))
    await expect(report.locator('#notes')).toHaveValue(text)
    expect((await last()).types).not.toContain(INTERNAL_DRAG_MIME)
    await report.locator('#notes').evaluate((el: HTMLTextAreaElement) => (el.value = ''))
  }
  await lands('plain', /example\.com\/a/)
  await report.locator('#words').dblclick()
  await lands('words', /retries/)
})

test("a linked machine's report names its machine, keeps apart from this one's of the same name with its own preview, opens, and offers no browser or delete", async ({ page, context }) => {
  const render = await context.newPage()
  await render.setViewportSize({ width: 1280, height: 800 })
  const shot = async (title: string, accent: string, bars: number[]) => {
    await render.setContent(page_(title, accent, bars))
    return (await render.screenshot({ scale: 'css' })).toString('base64')
  }
  const here = await shot('GPU here', '#5b7cfa', [40, 65, 90, 55])
  const onBox = await shot('GPU on Box', '#e0703a', [85, 30, 60])
  await render.close()
  await start(page, [
    { id: '2026-12-15-gpu', title: 'GPU here', ago: 2 * HOUR, png: here },
    { id: '2026-12-15-gpu', title: 'GPU on Box', ago: HOUR, machine: 'box', png: onBox },
  ])
  const cards = page.getByTestId('report-card')
  await expect(cards).toHaveCount(2)
  expect(await shownBytes(cards.nth(0).getByTestId('report-preview'))).toBe(onBox)
  expect(await shownBytes(cards.nth(1).getByTestId('report-preview'))).toBe(here)
  await expect(cards.nth(0).getByTestId('report-machine')).toHaveText('Box ·')
  await expect(cards.nth(1).getByTestId('report-machine')).toHaveCount(0)
  await screenshots(page, 'report-linked-machine')
  await cards.nth(0).hover()
  await cards.nth(0).getByTestId('report-menu').click()
  await expect(page.getByTestId('report-copy-path')).toBeVisible()
  await expect(page.getByTestId('report-open-browser')).toHaveCount(0)
  await expect(page.getByTestId('report-delete-open')).toHaveCount(0)
  await page.keyboard.press('Escape')
  await cards.nth(0).getByRole('button', { name: /GPU on Box/ }).click()
  await expect(page.getByTestId('report-title')).toHaveText('GPU on Box')
  await expect(page.frameLocator('[data-testid="report-frame"]').getByRole('heading', { name: 'GPU on Box' })).toBeVisible()
})
