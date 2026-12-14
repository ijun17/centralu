import { expect, test, type Page } from '@playwright/test'
import { emitEvent, newSession, setup } from './fixtures/control.js'
import { screenshots } from './fixtures/screenshots.js'

const ROOT = '/Users/you/Centralu/reports'

async function writeReports(page: Page, ids: string[]) {
  await page.evaluate(
    ({ ids, root }) => {
      const m = (window as any).__mock
      const sid = (window as any).__store.getState().focusedSessionId as string
      for (const id of ids) {
        m.mockReports.write({ id, title: `Report ${id.slice(11)}`, modifiedAt: Date.now(), path: `${root}/${id}`, sessionId: sid, projectId: null, html: `<h1>${id}</h1>` })
        const linked = m.mockReports.linked.get(sid) ?? new Set()
        linked.add(`${root}/${id}/index.html`)
        m.mockReports.linked.set(sid, linked)
      }
    },
    { ids, root: ROOT },
  )
}

test('a reply that links two reports, one of them twice, gets one card each under it, side by side, that opens the report', async ({ page }) => {
  await setup(page, { projects: ['/tmp/alpha'] })
  await newSession(page, 'alpha', 'make me a report')
  await writeReports(page, ['2026-12-15-sales', '2026-12-15-costs'])
  await emitEvent(page, 0, {
    type: 'message_delta',
    role: 'assistant',
    text: `Done: [sales](${ROOT}/2026-12-15-sales/index.html), and \`${ROOT}/2026-12-15-costs/index.html\`. Sales again: ${ROOT}/2026-12-15-sales/index.html`,
  })
  await emitEvent(page, 0, { type: 'turn_complete' })
  const cards = page.getByTestId('reply-reports').getByTestId('report-card')
  await expect(cards).toHaveCount(2)
  const [a, b] = [await cards.nth(0).boundingBox(), await cards.nth(1).boundingBox()]
  expect(a && b && Math.abs(a.y - b.y) < 1 && b.x > a.x).toBe(true)
  await screenshots(page, 'report-in-reply')
  await cards.nth(1).getByRole('button', { name: /Report costs/ }).click()
  await expect(page.getByTestId('report-title')).toHaveText('Report costs')
})

test('a reply naming a report its session did not write gets no card', async ({ page }) => {
  await setup(page, { projects: ['/tmp/alpha'] })
  await newSession(page, 'alpha', 'look')
  await emitEvent(page, 0, { type: 'message_delta', role: 'assistant', text: `See ${ROOT}/2026-12-15-other/index.html` })
  await emitEvent(page, 0, { type: 'turn_complete' })
  await expect(page.getByTestId('said-at').last()).toBeVisible()
  await expect(page.getByTestId('reply-reports')).toHaveCount(0)
})
