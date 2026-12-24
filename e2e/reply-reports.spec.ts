import { expect, test, type Page } from '@playwright/test'
import { emitEvent, newSession, setup } from './fixtures/control.js'
import { mailLine } from './fixtures/mail-lines.js'
import { screenshots } from './fixtures/screenshots.js'

const ROOT = '/Users/you/Centralu/reports'

const reportPage = (title: string, accent: string) =>
  `<!doctype html><title>${title}</title><body style="margin:0;font:15px system-ui;background:#fbfaf7;color:#1d1d1f"><main style="padding:40px 56px"><h1 style="margin:0">${title}</h1><div style="height:240px;margin-top:32px;border-radius:6px;background:${accent}"></div></main></body>`

async function writeReports(page: Page, reports: { id: string; title: string; drawn?: boolean }[]) {
  const render = await page.context().newPage()
  await render.setViewportSize({ width: 1280, height: 800 })
  const shots: Record<string, string> = {}
  for (const [i, { id, title, drawn = true }] of reports.entries()) {
    if (!drawn) continue
    await render.setContent(reportPage(title, i ? '#2fa37a' : '#5b7cfa'))
    shots[id] = (await render.screenshot({ scale: 'css' })).toString('base64')
  }
  await render.close()
  await page.evaluate(
    ({ reports, root, shots }) => {
      const m = (window as any).__mock
      const st = (window as any).__store.getState()
      const sid = st.focusedSessionId as string
      const projectId = st.sessions[sid].projectId as string
      for (const { id, title } of reports) {
        if (shots[id]) m.mockReports.previews.set(id, shots[id])
        m.mockReports.write({ id, title, modifiedAt: Date.now(), path: `${root}/${id}`, sessionId: sid, projectId, html: `<h1>${id}</h1>` })
        const linked = m.mockReports.linked.get(sid) ?? new Set()
        linked.add(`${root}/${id}/index.html`)
        m.mockReports.linked.set(sid, linked)
      }
    },
    { reports, root: ROOT, shots },
  )
}

const TWO = [
  { id: '2026-12-15-sales', title: 'Report sales' },
  { id: '2026-12-15-costs', title: 'Report costs' },
]
const say = (page: Page, text: string) => emitEvent(page, 0, { type: 'message_delta', role: 'assistant', text })
const heights = (page: Page) => page.getByTestId('report-card').evaluateAll((els) => els.map((el) => Math.round(el.getBoundingClientRect().height)))

test('a reply that links two reports, one of them twice, gets one card each once the answer is complete, under the bubble that links it last, that opens the report', async ({ page }) => {
  await setup(page, { projects: ['/tmp/alpha'] })
  await newSession(page, 'alpha', 'make me a report')
  await writeReports(page, TWO)
  const cards = page.getByTestId('reply-reports').getByTestId('report-card')
  await say(page, `Done: [sales](${ROOT}/2026-12-15-sales/index.html), and \`${ROOT}/2026-12-15-costs/index.html\`. `)
  await emitEvent(page, 0, { type: 'tool_call', callId: 'c1', summary: { tool: 'Read', title: 'notes.md', paths: [] } })
  await say(page, `Sales again: ${ROOT}/2026-12-15-sales/index.html`)
  await expect(page.getByTestId('chat-stream')).toContainText('Sales again')
  await expect(page.getByTestId('reply-reports')).toHaveCount(0)
  await emitEvent(page, 0, { type: 'turn_complete' })
  await expect(cards).toHaveCount(2)
  await expect.poll(() => cards.evaluateAll(([a, b]) => b!.getBoundingClientRect().top >= a!.getBoundingClientRect().bottom)).toBe(true)
  await expect(cards.getByTestId('report-preview')).toHaveCount(2)
  await expect(cards.nth(0)).toContainText('alpha · ')
  await screenshots(page, 'report-in-reply')
  await expect(cards.nth(1)).toContainText('Report sales')
  await cards.nth(0).getByRole('button', { name: /Report costs/ }).click()
  await expect(page.getByTestId('report-title')).toHaveText('Report costs')
})

const notice = (page: Page, label: string, text: string) => emitEvent(page, 0, { type: 'notice', level: 'info', from: 'Centralu', label, text })
const working = (page: Page) => emitEvent(page, 0, { type: 'state_change', state: 'working' })

test('a reply keeps its report card and its time in place while mail or a compaction starts the next turn (#3065)', async ({ page }) => {
  await setup(page, { projects: ['/tmp/alpha'] })
  await newSession(page, 'alpha', 'make me a report')
  await writeReports(page, TWO.slice(0, 1))
  await say(page, `The numbers are in: ${ROOT}/2026-12-15-sales/index.html`)
  await emitEvent(page, 0, { type: 'turn_complete' })
  const card = page.getByTestId('chat-stream').getByTestId('report-card')
  await expect(card.getByTestId('report-preview')).toHaveCount(1)
  const node = await card.elementHandle()
  const kept = async () => {
    await expect(card).toHaveCount(1)
    expect(await node.evaluate((el) => el.isConnected)).toBe(true)
    await expect(page.getByTestId('chat-stream').locator('[data-index]').filter({ has: page.getByTestId('report-card') })).toContainText('The numbers are in')
  }
  await working(page)
  await kept()
  await emitEvent(page, 0, { type: 'compaction', trigger: 'manual', before: 180000, after: 20000 })
  await emitEvent(page, 0, { type: 'turn_complete' })
  await working(page)
  await notice(page, 'next step after compaction', 'Centralu sent the agent its next step after the compaction')
  await emitEvent(page, 0, { type: 'tool_call', callId: 'n1', summary: { tool: 'Bash', title: 'pnpm test', paths: [] } })
  await expect(page.getByTestId('chat-stream')).toContainText('next step after compaction')
  await kept()
  await screenshots(page, 'report-next-turn')
  await emitEvent(page, 0, { type: 'tool_result', callId: 'n1', ok: true, summary: 'passed' })
  await say(page, 'The tests pass.')
  await emitEvent(page, 0, { type: 'turn_complete' })
  await working(page)
  await notice(page, 'mail', '✉ Mail from another session')
  await say(page, 'Reading the mail.')
  await expect(page.getByTestId('chat-stream')).toContainText('Reading the mail.')
  await kept()
  await expect(page.getByTestId('chat-stream').getByTestId('said-at')).toHaveCount(4)
  await screenshots(page, 'report-two-turns-later')
})

for (const width of [1280, 380]) {
  test(`cards of a short title, a very long one and a report with no picture are equally tall, and as tall as while loading, at ${width} px`, async ({ page }) => {
    await setup(page, { projects: ['/tmp/alpha'] })
    await newSession(page, 'alpha', 'make me a report')
    await writeReports(page, [
      { id: '2026-12-15-sales', title: 'Sales' },
      { id: '2026-12-15-costs', title: `What the retries cost, ${'week by week and store by store, '.repeat(6)}with the raw numbers` },
      { id: '2026-12-15-plain', title: 'A report whose picture cannot be drawn', drawn: false },
    ])
    await page.setViewportSize({ width, height: 1000 })
    await page.evaluate(() => {
      const reports = (window as any).__mock.reports
      const resolve = reports.resolve.bind(reports)
      const gate = new Promise<void>((go) => ((window as any).__letReportsLoad = go))
      reports.resolve = async (...args: unknown[]) => (await gate, resolve(...args))
      reports.preview = ((preview) => async (shot: { id: string }) => (shot.id.endsWith('plain') ? new Promise(() => {}) : preview(shot)))(reports.preview.bind(reports))
    })
    await say(page, ['sales', 'costs', 'plain'].map((n) => `- ${ROOT}/2026-12-15-${n}/index.html`).join('\n'))
    await emitEvent(page, 0, { type: 'turn_complete' })
    const loading = page.getByTestId('report-loading')
    await expect(loading).toHaveCount(3)
    const before = Math.round((await loading.first().boundingBox())!.height)
    await page.evaluate(() => (window as any).__letReportsLoad())
    await expect(page.getByTestId('report-preview')).toHaveCount(2)
    await expect(page.getByTestId('report-poster')).toHaveCount(1)
    expect(await heights(page)).toEqual([before, before, before])
    const wide = await page.getByTestId('chat-stream').evaluate((el) => el.scrollWidth - el.clientWidth)
    expect(wide).toBeLessThanOrEqual(0)
    await screenshots(page, `report-rows-${width}`)
  })
}

test('a report linked by a path that opens and then by one that does not keeps its card, with one row while it loads', async ({ page }) => {
  await setup(page, { projects: ['/tmp/alpha'] })
  await newSession(page, 'alpha', 'make me a report')
  await writeReports(page, TWO.slice(0, 1))
  await page.evaluate(() => {
    const reports = (window as any).__mock.reports
    const resolve = reports.resolve.bind(reports)
    const gate = new Promise<void>((go) => ((window as any).__letReportsLoad = go))
    reports.resolve = async (...args: unknown[]) => (await gate, resolve(...args))
  })
  await say(page, `Written: ${ROOT}/2026-12-15-sales/index.html`)
  await emitEvent(page, 0, { type: 'tool_call', callId: 'c1', summary: { tool: 'Read', title: 'notes.md', paths: [] } })
  await say(page, 'It is in reports/2026-12-15-sales/index.html')
  await emitEvent(page, 0, { type: 'turn_complete' })
  await expect(page.getByTestId('report-loading')).toHaveCount(1)
  await page.evaluate(() => (window as any).__letReportsLoad())
  await expect(page.getByTestId('chat-stream').getByTestId('report-card')).toHaveCount(1)
  await expect(page.getByTestId('chat-stream').locator('[data-index]').filter({ has: page.getByTestId('report-card') })).toContainText('It is in')
})

test('mail read right after a mail the agent sent leaves one card and one time in the answer', async ({ page }) => {
  await setup(page, { projects: ['/tmp/alpha'] })
  const sid = await newSession(page, 'alpha', 'make me a report')
  await writeReports(page, TWO.slice(0, 1))
  await say(page, `Written: ${ROOT}/2026-12-15-sales/index.html`)
  await emitEvent(page, 0, { type: 'tool_call', callId: 'm1', summary: { tool: 'mcp__centralu__mail', title: 'It is written.', paths: [], centralu: { tool: 'mail', label: 'Sent mail' } } })
  await emitEvent(page, 0, { type: 'tool_result', callId: 'm1', ok: true, summary: 'Sent to Parser (s1) as hub.m_1, a note. It needs no answer.' })
  await mailLine(page, sid, ['hub.m_1'], true)
  await mailLine(page, sid, ['hub.m_2'])
  await say(page, `Parser has it: ${ROOT}/2026-12-15-sales/index.html`)
  await emitEvent(page, 0, { type: 'turn_complete' })
  const chat = page.getByTestId('chat-stream')
  await expect(chat.locator('[data-index]').filter({ has: page.getByTestId('report-card') })).toContainText('Parser has it')
  await expect(chat.getByTestId('report-card')).toHaveCount(1)
  await expect(chat.getByTestId('msg-assistant')).toHaveCount(2)
  await expect(chat.getByTestId('said-at')).toHaveCount(2)
})

test('a reply naming a report its session did not write gets no card', async ({ page }) => {
  await setup(page, { projects: ['/tmp/alpha'] })
  await newSession(page, 'alpha', 'look')
  await emitEvent(page, 0, { type: 'message_delta', role: 'assistant', text: `See ${ROOT}/2026-12-15-other/index.html` })
  await emitEvent(page, 0, { type: 'turn_complete' })
  await expect(page.getByTestId('said-at').last()).toBeVisible()
  await expect(page.getByTestId('reply-reports')).toHaveCount(0)
})
