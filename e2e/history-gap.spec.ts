import { expect, test, type Page } from '@playwright/test'
import { newSession, nextFrames, setup } from './fixtures/control.js'

const ROWS = 1000
const TARGET = 500
const LANDING_FRAMES = 40

async function jumpTo(page: Page, target: number, stored = ROWS, calls: { from: number; to: number } = { from: 0, to: 0 }) {
  await page.setViewportSize({ width: 1200, height: 700 })
  await setup(page, { projects: ['/tmp/alpha'] })
  await newSession(page, 'alpha', 'long task')
  const id = await page.evaluate(
    async ({ rows, tools }) => {
      const m = (window as any).__mock
      const store = (window as any).__store
      const sid = store.getState().focusedSessionId as string
      m.heldMessages.set(
        sid,
        Array.from({ length: rows }, (_, i) => {
          const seq = i + 1
          const row = { sessionId: sid, seq, ts: Date.UTC(2026, 0, 1) + seq * 1000 }
          if (seq >= tools.from && seq <= tools.to) return { ...row, role: 'system', kind: 'tool_call', payload: { type: 'tool_call', callId: `c${seq}`, summary: { tool: 'Bash', title: `step ${seq}`, paths: [] } } }
          if (seq % 10 === 1) return { ...row, role: 'user', kind: 'text', payload: { text: `question ${seq}.` } }
          return { ...row, role: 'assistant', kind: 'text', payload: { text: `row ${seq}. ${'More words of this answer. '.repeat((seq * 7) % 40)}` } }
        }),
      )
      store.setState({ chat: { ...store.getState().chat, [sid]: [] }, history: { ...store.getState().history, [sid]: undefined } })
      await store.getState().loadHistory(sid)
      const load = m.messages.load.bind(m.messages)
      const w = window as any
      w.__held = []
      w.__holding = false
      m.messages.load = async (q: { role?: string }) => {
        if (w.__holding && !q.role) await new Promise<void>((go, fail) => w.__held.push({ go, fail }))
        return load(q)
      }
      return sid
    },
    { rows: stored, tools: calls },
  )
  await expect(page.getByTestId('chat-stream')).toContainText(`row ${stored}.`)
  await nextFrames(page, LANDING_FRAMES)
  await page.evaluate(({ sid, target }) => (window as any).__store.getState().goToRow(sid, target), { sid: id, target })
  await expect(page.locator('[data-search-hit]')).toBeInViewport()
  await expect(page.getByTestId('chat-stream')).not.toHaveAttribute('data-settling', /.*/)
  await nextFrames(page, LANDING_FRAMES)
  await page.evaluate(() => ((window as any).__holding = true))
  return id
}

const jumpFarBack = (page: Page) => jumpTo(page, TARGET)

const gap = (page: Page, id: string) => page.evaluate((sid) => (window as any).__store.getState().history[sid].gap ?? null, id)
const line = (page: Page) => page.getByTestId('load-between')
const lineHeight = (page: Page) => line(page).evaluate((el) => el.getBoundingClientRect().height)
const heldLoads = (page: Page) => page.evaluate(() => (window as any).__held.length as number)
const answerHeld = (page: Page, how: 'go' | 'fail') =>
  page.evaluate((h) => {
    for (const held of (window as any).__held.splice(0)) held[h](new Error('link down'))
  }, how)

async function bringLineTo(page: Page, share: number, from: 'above' | 'below') {
  const stream = page.getByTestId('chat-stream')
  if (from === 'below') await stream.evaluate((el) => (el.scrollTop = el.scrollHeight))
  await stream.hover()
  await expect
    .poll(
      async () => {
        const off = await stream.evaluate(
          (el, s) => {
            const box = el.getBoundingClientRect()
            const at = el.querySelector('[data-testid="load-between"]')?.getBoundingClientRect()
            return at ? at.top - box.top - box.height * s : null
          },
          share,
        )
        await page.mouse.wheel(0, off === null ? (from === 'above' ? 500 : -500) : off)
        await nextFrames(page, 4)
        return off !== null && Math.abs(off) < 3
      },
      { intervals: [0], timeout: 20_000 },
    )
    .toBe(true)
}

const watchRow = (page: Page, side: 'above' | 'below', lineId = 'load-between') =>
  page.evaluate(({ which, id }) => {
    const w = window as any
    const el = document.querySelector('[data-testid="chat-stream"]')!
    const lineAt = el.querySelector(`[data-testid="${id}"]`)!.getBoundingClientRect()
    const rows = [...el.querySelectorAll('[data-index]')].filter((r) => /(row|question) \d+\./.test(r.textContent ?? ''))
    const row = which === 'above' ? rows.findLast((r) => r.getBoundingClientRect().bottom <= lineAt.top) : rows.find((r) => r.getBoundingClientRect().top >= lineAt.bottom)
    const name = /(row|question) \d+\./.exec(row!.textContent)![0]
    const bottomNow = () => {
      const now = [...el.querySelectorAll('[data-index]')].find((r) => r.textContent?.includes(name))
      return now ? now.getBoundingClientRect().bottom : null
    }
    w.__bottoms = [bottomNow()]
    const frame = () => {
      w.__bottoms.push(bottomNow())
      w.__watch = requestAnimationFrame(frame)
    }
    w.__watch = requestAnimationFrame(frame)
    return name
  }, { which: side, id: lineId })

async function expectRowStayed(page: Page) {
  await nextFrames(page, 20)
  const bottoms = await page.evaluate(() => (window as any).__bottoms as (number | null)[])
  expect(bottoms.length).toBeGreaterThan(20)
  expect(bottoms.filter((b) => b === null || Math.abs(b - bottoms[0]!) > 2)).toEqual([])
}

for (const { from, share, edge } of [
  { from: 'above', share: 0.75, edge: { after: 700, before: 901 } },
  { from: 'below', share: 0.35, edge: { after: 600, before: 801 } },
] as const) {
  test(`rows missing after a jump come in from the ${from === 'above' ? 'upper' : 'lower'} edge as the person nears them from ${from}, and what is read does not move (#3125)`, async ({ page }) => {
    const id = await jumpFarBack(page)
    expect(await gap(page, id)).toEqual({ after: 600, before: 901 })
    await bringLineTo(page, share, from)
    await expect(line(page)).toHaveText('Loading messages…')
    await expect(line(page).getByRole('button')).toHaveCount(0)
    const whileLoading = await lineHeight(page)
    await watchRow(page, from)
    await answerHeld(page, 'fail')
    await expect(page.getByText('Could not load past conversation: link down')).toBeVisible()
    await expect(line(page)).toHaveText('Some messages are not loadedLoad messages')
    expect(await lineHeight(page)).toBe(whileLoading)
    await expectRowStayed(page)
    expect(await heldLoads(page)).toBe(0)
    expect(await gap(page, id)).toEqual({ after: 600, before: 901 })

    await line(page).getByRole('button').click()
    await expect.poll(() => heldLoads(page)).toBe(1)
    await expectRowStayed(page)
    await answerHeld(page, 'go')
    await expect.poll(() => gap(page, id)).toEqual(edge)
    await expectRowStayed(page)
  })
}

for (const { takes, target, first, oldestAfter, calls } of [
  { takes: 'take the day line from the first message', target: 500, first: 'question 401.', oldestAfter: 301 },
  { takes: 'go on in its bubble', target: 505, first: 'row 406.', oldestAfter: 306 },
  { takes: 'take its tool calls into their fold', target: 505, first: 'row 409.', oldestAfter: 306, calls: { from: 402, to: 408 } },
]) {
  test(`earlier messages coming in at the top do not move what is read either, also when they ${takes}, and a failed load waits for the person (#3125)`, async ({ page }) => {
    const id = await jumpTo(page, target, ROWS, calls)
    const oldest = () => page.evaluate((sid) => (window as any).__store.getState().history[sid].oldestSeq, id)
    const stream = page.getByTestId('chat-stream')
    await stream.hover()
    await expect
      .poll(async () => {
        await page.mouse.wheel(0, -500)
        await nextFrames(page, 4)
        return stream.evaluate((el) => el.scrollTop)
      }, { intervals: [0], timeout: 20_000 })
      .toBe(0)
    await answerHeld(page, 'fail')
    await expect(page.getByText('Could not load past conversation: link down')).toBeVisible()
    await nextFrames(page, 10)
    expect(await heldLoads(page)).toBe(0)
    await page.getByTestId('load-older').getByRole('button').click()
    await expect.poll(() => heldLoads(page)).toBe(1)
    expect(await watchRow(page, 'below', 'load-older')).toBe(first)
    await answerHeld(page, 'go')
    await expect.poll(oldest).toBe(oldestAfter)
    await expectRowStayed(page)
  })
}

test('the line stands between the two sides: copied with them, and no question from above it is pinned below it (#3125)', async ({ page }) => {
  await jumpFarBack(page)
  await bringLineTo(page, 0.35, 'below')
  const copied = await page.evaluate(() => {
    const at = document.querySelector('[data-testid="load-between"]')!.closest<HTMLElement>('[data-index]')!
    const side = (by: number) => document.querySelector(`[data-index="${Number(at.dataset.index) + by}"]`)!
    const range = document.createRange()
    range.setStart(side(-1), 0)
    range.setEnd(side(1), side(1).childNodes.length)
    const selection = getSelection()!
    selection.removeAllRanges()
    selection.addRange(range)
    return selection.toString()
  })
  expect(copied).toMatch(/row 600\.[\s\S]*Loading messages…[\s\S]*question 901\./)

  const stream = page.getByTestId('chat-stream')
  await stream.evaluate((el) => {
    const row = [...el.querySelectorAll('[data-index]')].find((r) => r.textContent?.includes('row 902.'))!
    el.scrollTop += row.getBoundingClientRect().bottom - el.getBoundingClientRect().top - 5
  })
  await expect(page.getByTestId('sticky-user')).toContainText('question 901.')
  await stream.evaluate((el) => {
    const row = el.querySelector('[data-testid="load-between"]')!.closest('[data-index]')!
    el.scrollTop += row.getBoundingClientRect().bottom - el.getBoundingClientRect().top + 2
  })
  await expect(page.getByTestId('sticky-user')).toContainText('question 891.')
})

for (const touched of [false, true]) {
  test(`a jump in a conversation that fits the view goes on following what is written${touched ? ', also when a wheel cuts the landing short' : ''} (#3125)`, async ({ page }) => {
    const id = await jumpTo(page, 2, 3)
    await page.evaluate(
      async ({ sid, cut }) => {
        const w = window as any
        if (cut) {
          w.__store.getState().goToRow(sid, 2)
          for (let i = 0; i < 5; i++) await new Promise(requestAnimationFrame)
          document.querySelector('[data-testid="chat-stream"]')!.dispatchEvent(new WheelEvent('wheel', { deltaY: 10, bubbles: true }))
        }
        const words = 'More words of this answer. '.repeat(200)
        w.__mock.emit({ sessionId: sid, type: 'message_delta', role: 'assistant', text: `${words}\n\nThe last words.`, messageId: 'live' })
      },
      { sid: id, cut: touched },
    )
    await expect(page.getByText('The last words.')).toBeInViewport()
  })
}
