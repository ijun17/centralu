import { expect, test } from '@playwright/test'
import { emitEvent, newSession, setup } from './fixtures/control.js'

const bubbles = (page: import('@playwright/test').Page) =>
  page.locator('[data-bubble]').evaluateAll((els) => els.map((el) => el.getAttribute('data-bubble')))

test("the agent's words share a bubble that a tool call or reasoning splits, and its time goes under the last one", async ({ page }) => {
  await page.clock.setFixedTime(new Date(2026, 9, 18, 15, 42))
  await setup(page, { projects: ['/tmp/alpha'] })
  await newSession(page, 'alpha', 'look into it')

  await emitEvent(page, 0, { type: 'message_delta', role: 'assistant', text: 'Reading the file first.' })
  await emitEvent(page, 0, { type: 'turn_complete' })
  await emitEvent(page, 0, { type: 'message_delta', role: 'assistant', text: 'Then the test.' })
  await emitEvent(page, 0, { type: 'tool_call', callId: 't1', summary: { tool: 'Read', title: 'Read: a.ts', paths: [] } })
  await emitEvent(page, 0, { type: 'tool_result', callId: 't1', ok: true, summary: 'ok' })
  await emitEvent(page, 0, { type: 'reasoning_delta', text: 'Checking the edge case' })
  await emitEvent(page, 0, { type: 'message_delta', role: 'assistant', text: 'All good.' })

  await expect.poll(() => bubbles(page)).toEqual(['first', 'last', 'solo'])
  await expect(page.locator('[data-bubble]').getByTestId('tool-card')).toHaveCount(0)
  await expect(page.locator('[data-bubble]').getByTestId('msg-reasoning')).toHaveCount(0)

  const times = page.getByTestId('said-at')
  await expect(times).toHaveCount(2)
  await expect(page.getByTestId('msg-user').getByTestId('said-at')).toHaveText(/^\d{1,2}:\d{2}\s[AP]M$/)
  await expect(page.getByTestId('chat-stream')).not.toHaveAttribute('data-settling', /.*/)
  const lastBubble = page.locator('[data-bubble="solo"]')
  await expect
    .poll(async () => {
      const underIt = await lastBubble.boundingBox()
      const time = await times.last().boundingBox()
      return underIt && time ? time.y - (underIt.y + underIt.height) : -Infinity
    })
    .toBeGreaterThanOrEqual(-1)

  await expect(page.getByTestId('day-divider')).toHaveCount(1)
  await expect(page.getByTestId('day-divider')).toHaveText(/^(Monday|Tuesday|Wednesday|Thursday|Friday|Saturday|Sunday), [A-Z][a-z]+ \d{1,2}, \d{4}$/)
})

test('a conversation read back over two days is divided by day, each message with its time', async ({ page }) => {
  await setup(page, { projects: ['/tmp/alpha'] })
  const day1 = new Date(2026, 9, 17, 9, 5).getTime()
  const day2 = new Date(2026, 9, 18, 15, 42).getTime()
  const id = await page.evaluate(
    async ({ d1, d2 }) => {
      const m = (window as any).__mock
      const project = Object.values((window as any).__store.getState().projects)[0] as { id: string; path: string }
      const info = await m.agents.createSession({ projectId: project.id, cwd: project.path, tool: 'claude' })
      m.emit({ type: 'session_created', sessionId: info.id, session: info })
      const row = (seq: number, role: string, text: string, ts: number) => ({ sessionId: info.id, seq, role, kind: 'text', payload: { text }, ts })
      m.heldMessages.set(info.id, [
        row(1, 'user', "Yesterday's question", d1),
        row(2, 'assistant', "Yesterday's answer", d1 + 60_000),
        row(3, 'user', "Today's question", d2),
        row(4, 'assistant', "Today's answer", d2 + 60_000),
      ])
      return info.id as string
    },
    { d1: day1, d2: day2 },
  )
  await page.evaluate((sid) => (window as any).__store.getState().focusSession(sid), id)
  await expect(page.getByTestId('day-divider')).toHaveText(['Saturday, October 17, 2026', 'Sunday, October 18, 2026'])
  await expect(page.getByTestId('said-at')).toHaveText([/^9:05\sAM$/, /^9:06\sAM$/, /^3:42\sPM$/, /^3:43\sPM$/])
})

test("the conversation's scrollbar is drawn over its content, and the native one takes no width", async ({ page }) => {
  await setup(page, { projects: ['/tmp/alpha'] })
  const sid = await newSession(page, 'alpha', 'a long one')
  await page.evaluate((s) => {
    const store = (window as any).__store
    const rows = Array.from({ length: 40 }, (_, i) => ({ kind: 'assistant', seq: 100 + i, text: `step ${i} `.repeat(40) }))
    store.setState({ chat: { ...store.getState().chat, [s]: rows } })
  }, sid)
  const bar = page.getByTestId('chat-scrollbar')
  await expect(bar).toBeVisible()
  const scroller = page.getByTestId('chat-stream')
  const native = await scroller.evaluate((el) => (el as HTMLElement).offsetWidth - (el as HTMLElement).clientWidth)
  expect(native).toBe(0)
  const box = (await scroller.boundingBox())!
  const thumb = (await bar.boundingBox())!
  expect(thumb.x + thumb.width).toBeLessThanOrEqual(box.x + box.width + 1)
  expect(thumb.x).toBeGreaterThan(box.x + box.width - 20)
})

test('a wide code block scrolls inside its bubble (#2408)', async ({ page }) => {
  await page.setViewportSize({ width: 2560, height: 900 })
  await setup(page, { projects: ['/tmp/alpha'] })
  await newSession(page, 'alpha', 'a wide one')
  await emitEvent(page, 0, { type: 'message_delta', role: 'assistant', text: `Here:\n\n\`\`\`\n${'wide '.repeat(120)}\n\`\`\`` })
  await expect(page.locator('[data-bubble] pre')).toBeVisible()
  const wide = await page.evaluate(() => {
    const pre = document.querySelector<HTMLElement>('[data-bubble] pre')!
    return {
      bubbleRight: document.querySelector('[data-bubble]')!.getBoundingClientRect().right,
      preRight: pre.getBoundingClientRect().right,
      scrolls: pre.scrollWidth > pre.clientWidth,
    }
  })
  expect(wide.preRight).toBeLessThanOrEqual(wide.bubbleRight)
  expect(wide.scrolls).toBe(true)
})
