import { expect, test } from '@playwright/test'
import { emitEvent, newSession, setup } from './fixtures/control.js'
import { openFolds } from './fixtures/folds.js'

const LONG_NAME = '릴리스 전에 확인할 항목을 하나도 빠짐없이 정리하는 아주 긴 세션 이름'
const LONG_PATH = `Read: /tmp/alpha/${'very-long-directory-name/'.repeat(8)}file.ts`

for (const width of [1280, 900, 480, 360]) {
  test(`a long target or title keeps the chevron on the card's first line at ${width}px`, async ({ page }) => {
    await page.setViewportSize({ width, height: 800 })
    await setup(page, { projects: ['/tmp/alpha'] })
    await newSession(page, 'alpha')
    await newSession(page, 'alpha')
    const child = await page.evaluate(() => [...(window as any).__mock.heldSessions.values()][0].id as string)
    await emitEvent(page, 0, { type: 'session_title', title: LONG_NAME, auto: false })
    await emitEvent(page, 1, { type: 'state_change', state: 'working' })
    await emitEvent(page, 1, {
      type: 'tool_call',
      callId: 'a1',
      summary: { tool: 'mcp__centralu__sessions', title: 'Read a session', paths: [], centralu: { tool: 'sessions', label: 'Read a session', sessionId: child } },
    })
    await emitEvent(page, 1, { type: 'tool_result', callId: 'a1', ok: true, summary: 'ok' })
    await emitEvent(page, 1, { type: 'tool_call', callId: 'a2', summary: { tool: 'mcp__a_server_with_a_very_long_name__and_a_long_tool_name', title: LONG_PATH, paths: [] } })
    await emitEvent(page, 1, { type: 'tool_result', callId: 'a2', ok: false, summary: 'exit 1' })
    await emitEvent(page, 1, { type: 'tool_call', callId: 'a3', summary: { tool: 'Read', title: LONG_PATH, paths: ['/tmp/alpha/x'] } })

    await openFolds(page)
    const cards = page.getByTestId('tool-card')
    await expect(cards).toHaveCount(3)
    for (let i = 0; i < 3; i++) {
      const { box, c } = await cards.nth(i).evaluate((card) => {
        const rect = (el: Element) => {
          const { x, y, width, height } = el.getBoundingClientRect()
          return { x, y, width, height }
        }
        return { box: rect(card), c: rect([...card.querySelectorAll('svg')].at(-1)!) }
      })
      expect(c.x + c.width, `card ${i} chevron inside the card`).toBeLessThanOrEqual(box.x + box.width + 0.5)
      expect(Math.abs(c.y + c.height / 2 - (box.y + box.height / 2)), `card ${i} chevron level with the header`).toBeLessThanOrEqual(3)
      expect(box.height, `card ${i} is one row`).toBeLessThanOrEqual(i === 0 ? 62 : 42)
    }
    for (const i of [1, 2]) {
      const title = cards.nth(i).getByTestId('tool-card-title')
      await expect(title).toHaveText(LONG_PATH)
      expect(await title.evaluate((el) => el.scrollWidth > el.clientWidth && getComputedStyle(el).textOverflow === 'ellipsis'), `card ${i} cuts its title with an ellipsis`).toBe(true)
    }
    await expect(cards.nth(0).getByTestId('centralu-call-open')).toHaveAttribute('title', `Open ${LONG_NAME}`)
  })
}
