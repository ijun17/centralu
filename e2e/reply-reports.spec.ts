import { expect, test, type Locator, type Page } from '@playwright/test'
import { emitEvent, newSession, nextFrames, setup } from './fixtures/control.js'
import { openFolds } from './fixtures/folds.js'
import { answerTo, bubble, mailLine, party, PERSON, seed, twoSessions } from './fixtures/mail-lines.js'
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
const under = (page: Page, words: string) => page.getByTestId('chat-stream').locator('[data-index]').filter({ hasText: words })
const heights = (page: Page) => page.getByTestId('report-card').evaluateAll((els) => els.map((el) => Math.round(el.getBoundingClientRect().height)))

test('a reply that links two reports, one of them twice, gets one card each, under the last finished bubble that links it, that opens the report', async ({ page }) => {
  await setup(page, { projects: ['/tmp/alpha'] })
  await newSession(page, 'alpha', 'make me a report')
  await writeReports(page, TWO)
  const cards = page.getByTestId('reply-reports').getByTestId('report-card')
  await say(page, `Done: [sales](${ROOT}/2026-12-15-sales/index.html), and \`${ROOT}/2026-12-15-costs/index.html\`. `)
  await emitEvent(page, 0, { type: 'tool_call', callId: 'c1', summary: { tool: 'Read', title: 'notes.md', paths: [] } })
  await say(page, `Sales again: ${ROOT}/2026-12-15-sales/index.html`)
  await expect(page.getByTestId('chat-stream')).toContainText('Sales again')
  await expect(under(page, 'Done:').getByTestId('report-card')).toHaveCount(2)
  await expect(cards).toHaveCount(2)
  await emitEvent(page, 0, { type: 'turn_complete' })
  await expect(under(page, 'Sales again').getByTestId('report-card')).toHaveCount(1)
  await expect(cards).toHaveCount(2)
  await expect.poll(() => cards.evaluateAll(([a, b]) => b!.getBoundingClientRect().top >= a!.getBoundingClientRect().bottom)).toBe(true)
  await expect(cards.getByTestId('report-preview')).toHaveCount(2)
  await expect(cards.nth(0)).toContainText('alpha · ')
  await screenshots(page, 'report-in-reply')
  await expect(cards.nth(1)).toContainText('Report sales')
  await cards.nth(0).getByRole('button', { name: /Report costs/ }).click()
  await expect(page.getByTestId('report-title')).toHaveText('Report costs')
})

test('a card opens its report before the list of reports is asked for, and with no answer to that (#3200)', async ({ page }) => {
  await setup(page, { projects: ['/tmp/alpha'] })
  await newSession(page, 'alpha', 'make me a report')
  await writeReports(page, TWO)
  await say(page, `Done: ${ROOT}/2026-12-15-costs/index.html`)
  await emitEvent(page, 0, { type: 'turn_complete' })
  await expect(page.getByTestId('report-card').getByTestId('report-preview')).toBeVisible()
  await page.evaluate(() => {
    const { reports } = (window as any).__mock
    const asked: string[] = ((window as any).__asked = [])
    const frame = reports.frame
    const { modifiedAt } = (window as any).__mock.mockReports.reportFiles.get('2026-12-15-costs')
    reports.frame = (p: { modifiedAt?: number }) => (asked.push(p.modifiedAt === modifiedAt ? 'page as it was last changed' : 'page'), frame(p))
    reports.list = () => (asked.push('list'), new Promise(() => {}))
  })
  await page.getByTestId('report-card').getByRole('button', { name: /Report costs/ }).click()
  await expect(page.getByTestId('report-title')).toHaveText('Report costs')
  await expect(page.frameLocator('[data-testid="report-frame"]').locator('h1')).toHaveText('2026-12-15-costs')
  await expect.poll(() => page.evaluate(() => (window as any).__asked)).toEqual(['page as it was last changed', 'list'])
})

test('a card whose report cannot be shown says so, and the list is read again (#3200)', async ({ page }) => {
  await setup(page, { projects: ['/tmp/alpha'] })
  await newSession(page, 'alpha', 'make me a report')
  await writeReports(page, TWO)
  await say(page, `Done: ${ROOT}/2026-12-15-costs/index.html`)
  await emitEvent(page, 0, { type: 'turn_complete' })
  const row = page.getByTestId('report-card').getByRole('button', { name: /Report costs/ })
  await expect(page.getByTestId('report-card').getByTestId('report-preview')).toBeVisible()
  for (const shown of ['report-gone', 'report-failed']) {
    await page.evaluate((gone) => {
      const { reports } = (window as any).__mock
      ;(window as any).__listed = 0
      reports.frame = async () => {
        if (gone) return { url: null, refused: 'gone' }
        throw new Error('Box is not reachable right now')
      }
      reports.list = () => ((window as any).__listed++, new Promise(() => {}))
    }, shown === 'report-gone')
    await row.click()
    await expect(page.getByTestId(shown)).toBeVisible()
    await expect.poll(() => page.evaluate(() => (window as any).__listed)).toBe(1)
    await page.getByTestId('nav-back').click()
  }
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
  await expect(page.getByTestId('fold-summary').last()).toHaveText('1 tool · 1 notice')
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

const fromEnd = (page: Page) => page.getByTestId('chat-stream').evaluate((el) => Math.round(el.scrollHeight - el.clientHeight - el.scrollTop))

const watchPlace = (page: Page, words: string) =>
  page.getByText(words, { exact: true }).evaluate((el) => {
    const start = el.getBoundingClientRect().top
    const w = window as any
    w.__moved = 0
    const frame = () => {
      w.__moved = Math.max(w.__moved, el.isConnected ? Math.abs(el.getBoundingClientRect().top - start) : Infinity)
      requestAnimationFrame(frame)
    }
    requestAnimationFrame(frame)
  })

test('a finished bubble has its card while the turn goes on, the bubble being written has none, and no card moves what is read (#3093)', async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 700 })
  await setup(page, { projects: ['/tmp/alpha'] })
  await newSession(page, 'alpha', 'make me a report')
  await writeReports(page, TWO)
  const cards = page.getByTestId('chat-stream').getByTestId('report-card')
  await say(page, Array.from({ length: 30 }, (_, i) => `Line ${i} of the plan`).join('\n\n'))
  await emitEvent(page, 0, { type: 'tool_call', callId: 'r1', summary: { tool: 'Bash', title: 'pnpm report', paths: [] } })
  await say(page, `The numbers are in: ${ROOT}/2026-12-15-sales/index.html`)
  await expect(under(page, 'The numbers are in')).toBeInViewport()
  await expect(page.getByTestId('reply-reports')).toHaveCount(0)
  await emitEvent(page, 0, { type: 'tool_call', callId: 'r2', summary: { tool: 'Bash', title: 'pnpm test', paths: [] } })
  await expect(under(page, 'The numbers are in').getByTestId('report-preview')).toBeInViewport({ ratio: 0.95 })
  await expect.poll(() => fromEnd(page)).toBeLessThanOrEqual(1)
  await screenshots(page, 'report-running-turn')

  await page.getByTestId('chat-stream').hover()
  await page.mouse.wheel(0, -260)
  await expect.poll(() => fromEnd(page)).toBeGreaterThan(259)
  await watchPlace(page, 'Line 28 of the plan')
  await say(page, `And with the costs: ${ROOT}/2026-12-15-sales/index.html, ${ROOT}/2026-12-15-costs/index.html`)
  await expect(cards).toHaveCount(1)
  await emitEvent(page, 0, { type: 'tool_call', callId: 'r3', summary: { tool: 'Bash', title: 'pnpm lint', paths: [] } })
  await expect(under(page, 'And with the costs').getByTestId('report-card')).toHaveCount(2)
  await expect(cards).toHaveCount(2)
  expect(await page.evaluate(() => (window as any).__moved as number)).toBeLessThanOrEqual(1)
})

test('a mail of a session has the card of the report it links, above its choices in the conversation and in the Inbox, one between agents only in an opened run, one of the person none (#3093)', async ({ page }) => {
  const { other, sid } = await twoSessions(page)
  await writeReports(page, TWO)
  const link = (name: string) => `[the ${name}](${ROOT}/2026-12-15-${name}/index.html)`
  const ask = await seed(page, { from: party(sid, 'this'), body: `Which one goes out? ${link('sales')}`, choices: ['The short one', 'The long one'] })
  const toAgent = await seed(page, { from: party(sid, 'this'), to: party(other, 'Parser'), body: `Check ${link('costs')}`, needsReply: false })
  const byPerson = await seed(page, { from: PERSON, to: party(sid, 'this'), body: `Look at ${ROOT}/2026-12-15-costs/index.html`, needsReply: false })
  await mailLine(page, sid, [byPerson])
  await mailLine(page, sid, [toAgent], true)
  await expect(page.getByTestId('fold-summary')).toHaveText('1 mail')
  await mailLine(page, sid, [ask], true)
  const between = async (row: Locator) => {
    await expect(row.getByTestId('report-preview')).toHaveCount(1)
    const [words, card, choices] = await Promise.all([row.getByText('Which one goes out?'), row.getByTestId('report-card'), row.getByTestId(`mail-ask-choices-${ask}`)].map((part) => part.boundingBox()))
    expect([card!.y >= words!.y + words!.height, choices!.y >= card!.y + card!.height]).toEqual([true, true])
  }
  await between(bubble(page, ask))
  await expect(page.getByTestId('report-card')).toHaveCount(1)
  await expect.poll(() => fromEnd(page)).toBeLessThanOrEqual(1)
  await screenshots(page, 'report-in-mail')
  await openFolds(page)
  await expect(bubble(page, toAgent).getByTestId('report-card')).toContainText('Report costs')
  await expect(bubble(page, byPerson).getByTestId('report-card')).toHaveCount(0)

  await page.getByTestId('counter').click()
  await page.getByTestId(`mail-waiting-${ask}`).click()
  const inPane = page.getByTestId(`mail-bubble-${ask}`)
  await between(inPane)
  await screenshots(page, 'report-in-inbox')
  await inPane.getByTestId(`mail-ask-choices-${ask}-1`).click()
  await expect.poll(async () => (await answerTo(page, ask))?.choice?.n).toBe(1)
  await page.keyboard.press('Escape')
  await expect(page.getByTestId(`mail-ask-choices-${ask}`)).toContainText('Answered')
  await between(bubble(page, ask))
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

test('a link whose report is gone is not asked for again when the list of reports changes, and gets its card when the report comes', async ({ page }) => {
  await setup(page, { projects: ['/tmp/alpha'] })
  await newSession(page, 'alpha', 'make me a report')
  await writeReports(page, TWO.slice(0, 1))
  await page.evaluate(() => {
    const reports = (window as any).__mock.reports
    const resolve = reports.resolve.bind(reports)
    const asked: string[] = ((window as any).__asked = [])
    reports.resolve = async (link: { path: string }) => (asked.push(link.path), resolve(link))
  })
  await page.evaluate(() => {
    const store = (window as any).__store
    store.setState({ reportsAsked: true })
    return store.getState().refreshReports()
  })
  await say(page, `Written: ${ROOT}/2026-12-15-costs/index.html`)
  await emitEvent(page, 0, { type: 'turn_complete' })
  await expect(page.getByTestId('said-at').last()).toBeVisible()
  await writeReports(page, [{ id: '2026-12-15-plain', title: 'Another', drawn: false }])
  await expect.poll(() => page.evaluate(() => (window as any).__store.getState().reports.length)).toBe(2)
  await expect(page.getByTestId('reply-reports')).toHaveCount(0)
  expect(await page.evaluate(() => (window as any).__asked)).toEqual([])
  await writeReports(page, TWO.slice(1))
  await expect(page.getByTestId('chat-stream').getByTestId('report-card')).toHaveCount(1)
  expect(await page.evaluate(() => (window as any).__asked)).toEqual([`${ROOT}/2026-12-15-costs/index.html`])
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

test('the end of a reply that is read back after a lost connection, when its turn is over, gets its report card', async ({ page }) => {
  await setup(page, { projects: ['/tmp/alpha'] })
  const sid = await newSession(page, 'alpha', 'make me a report')
  await writeReports(page, TWO.slice(0, 1))
  await working(page)
  const start = 'The numbers are in: '
  await emitEvent(page, 0, { type: 'message_delta', role: 'assistant', text: start, storedTextLength: start.length })
  await emitEvent(page, 0, { type: 'turn_complete' })
  await expect(page.getByTestId('chat-stream').getByTestId('said-at')).toHaveCount(2)
  await page.evaluate(
    ({ sid, text }) => {
      const m = (window as any).__mock
      const load = m.messages.load.bind(m.messages)
      const gate = new Promise<void>((go) => ((window as any).__letRowsLoad = go))
      m.messages.load = async (q: unknown) => (await gate, load(q))
      m.setConnectionState('disconnected')
      const rows = m.heldMessages.get(sid)
      const last = rows.at(-1)
      m.heldMessages.set(sid, [...rows.slice(0, -1), { ...last, payload: { ...last.payload, text } }])
      m.setConnectionState('resync_required')
    },
    { sid, text: `${start}${ROOT}/2026-12-15-sales/index.html` },
  )
  await nextFrames(page, 20)
  await page.evaluate(() => (window as any).__letRowsLoad())
  await expect(page.getByTestId('chat-stream')).toContainText('2026-12-15-sales')
  await expect(page.getByTestId('chat-stream').getByTestId('report-card')).toHaveCount(1)
})
