import { expect, test } from '@playwright/test'
import { emitEvent, newSession, setup } from './fixtures/control.js'
import { openFolds } from './fixtures/folds.js'

const bubbles = (page: import('@playwright/test').Page) =>
  page.locator('[data-bubble]').evaluateAll((els) => els.map((el) => el.getAttribute('data-bubble')))

test("the agent's words share a bubble that a tool call or reasoning splits, and its time goes under the last one", async ({ page }) => {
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

test("the person's message stands 24px from its neighbours and its time 4px under the bubble, as the answer's does", async ({ page }) => {
  await setup(page, { projects: ['/tmp/alpha'] })
  const at = new Date(2026, 9, 18, 15, 42).getTime()
  const id = await page.evaluate(async (t) => {
    const m = (window as any).__mock
    const project = Object.values((window as any).__store.getState().projects)[0] as { id: string; path: string }
    const info = await m.agents.createSession({ projectId: project.id, cwd: project.path, tool: 'claude' })
    m.emit({ type: 'session_created', sessionId: info.id, session: info })
    const row = (seq: number, role: string, text: string, ts: number) => ({ sessionId: info.id, seq, role, kind: 'text', payload: { text }, ts })
    m.heldMessages.set(info.id, [
      row(1, 'user', 'First question', t),
      row(2, 'assistant', 'First answer', t + 60_000),
      row(3, 'user', 'Second question', t + 120_000),
      row(4, 'assistant', 'Second answer', t + 180_000),
    ])
    return info.id as string
  }, at)
  await page.evaluate((sid) => (window as any).__store.getState().focusSession(sid), id)
  await expect(page.getByTestId('said-at')).toHaveCount(4)
  await expect(page.getByTestId('chat-stream')).not.toHaveAttribute('data-settling', /.*/)

  const box = async (locator: import('@playwright/test').Locator) => (await locator.boundingBox())!
  const measure = async () => {
    const times = page.getByTestId('said-at')
    const row = page.getByTestId('msg-user').nth(1)
    const bubble = row.getByText('Second question')
    const answerTime = await box(times.nth(1))
    const personBubble = await box(bubble)
    const personTime = await box(row.getByTestId('said-at'))
    const nextBubble = await box(page.locator('[data-bubble="solo"]').last())
    return {
      before: personBubble.y - (answerTime.y + answerTime.height),
      after: nextBubble.y - (personTime.y + personTime.height),
      timeFromBubble: personTime.y - (personBubble.y + personBubble.height),
    }
  }
  await expect
    .poll(async () => {
      const m = await measure()
      return [Math.round(m.before), Math.round(m.after), Math.round(m.timeFromBubble)]
    })
    .toEqual([24, 24, 0])

  const padTop = (locator: import('@playwright/test').Locator) =>
    locator.evaluate((el) => getComputedStyle(el).paddingTop)
  const times = page.getByTestId('said-at')
  expect(await padTop(times.nth(0))).toBe('4px')
  expect(await padTop(times.nth(1))).toBe('4px')
  const answerBubble = await box(page.locator('[data-bubble="solo"]').first())
  const answerTime = await box(times.nth(1))
  expect(Math.round(answerTime.y - (answerBubble.y + answerBubble.height))).toBe(0)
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

test('past its width the conversation column stops and is centred, the composer on it; narrower, 16px a side (#2408)', async ({ page }) => {
  await page.setViewportSize({ width: 2560, height: 900 })
  await setup(page, { projects: ['/tmp/alpha'] })
  await newSession(page, 'alpha', 'a wide one')
  await emitEvent(page, 0, { type: 'message_delta', role: 'assistant', text: `Here:\n\n\`\`\`\n${'wide '.repeat(120)}\n\`\`\`` })
  await expect(page.locator('[data-bubble] pre')).toBeVisible()
  const measure = () =>
    page.evaluate(() => {
      const edges = (sel: string) => {
        const r = document.querySelector(sel)!.getBoundingClientRect()
        return { left: r.left, right: r.right }
      }
      const root = getComputedStyle(document.documentElement)
      const pre = document.querySelector<HTMLElement>('[data-bubble] pre')!
      return {
        column: parseFloat(root.getPropertyValue('--container-conversation')) * parseFloat(root.fontSize),
        pane: edges('[data-testid=session-view]'),
        scroller: edges('[data-testid=chat-stream]'),
        bubble: edges('[data-bubble]'),
        card: edges('[data-composer-card]'),
        pre: { ...edges('[data-bubble] pre'), scrolls: pre.scrollWidth > pre.clientWidth },
      }
    })

  const wide = await measure()
  expect(wide.column).toBeGreaterThan(0)
  expect(wide.pane.right - wide.pane.left).toBeGreaterThan(wide.column + 200)
  expect(wide.scroller).toEqual(wide.pane)
  for (const part of [wide.bubble, wide.card]) {
    expect(part.right - part.left).toBeCloseTo(wide.column, 0)
    expect(part.left - wide.pane.left).toBeCloseTo(wide.pane.right - part.right, 0)
  }
  expect(wide.pre.right).toBeLessThanOrEqual(wide.bubble.right)
  expect(wide.pre.scrolls).toBe(true)

  await emitEvent(page, 0, { type: 'state_change', state: 'working' })
  await emitEvent(page, 0, { type: 'error', error: { code: 'internal', message: 'boom', retryable: true } })
  const note = page.getByTestId('stop-note')
  await expect(note).toBeVisible()
  const words = await note.evaluate((el) => {
    const r = el.getBoundingClientRect()
    const s = getComputedStyle(el)
    return { box: r.right - r.left, left: r.left + parseFloat(s.paddingLeft), right: r.right - parseFloat(s.paddingRight) }
  })
  expect(words.box).toBeCloseTo(wide.pane.right - wide.pane.left, 0)
  expect(words.left).toBeCloseTo(wide.bubble.left, 0)
  expect(words.right).toBeCloseTo(wide.bubble.right, 0)

  await page.setViewportSize({ width: 700, height: 900 })
  await expect.poll(async () => {
    const { bubble, pane } = await measure()
    return bubble.left - pane.left
  }).toBeCloseTo(16, 0)
  const narrow = await measure()
  for (const part of [narrow.bubble, narrow.card]) {
    expect(part.left - narrow.pane.left).toBeCloseTo(16, 0)
    expect(narrow.pane.right - part.right).toBeCloseTo(16, 0)
  }
})

test('a heading that opens a bubble piece has its room inside the bubble and leaves no hole above it', async ({ page }) => {
  await setup(page, { projects: ['/tmp/alpha'] })
  const sid = await newSession(page, 'alpha')
  await page.evaluate((s) => {
    const store = (window as any).__store
    const para = 'Some paragraph text that goes on for a while and wraps. '.repeat(8)
    const items = [
      { kind: 'user', seq: 1, text: 'question' },
      { kind: 'assistant', seq: 2, text: para },
      { kind: 'assistant', seq: 3, text: `## 1. A heading first\n\n${para}` },
      { kind: 'assistant', seq: 4, text: para },
    ]
    store.setState({ chat: { ...store.getState().chat, [s]: items } })
  }, sid)
  await expect(page.locator('[data-bubble]')).toHaveCount(3)
  await expect(page.getByTestId('chat-stream')).not.toHaveAttribute('data-settling', /.*/)
  await expect
    .poll(() =>
      page.locator('[data-bubble]').evaluateAll((els) => {
        const [first, mid] = els.map((el) => el.getBoundingClientRect())
        const heading = els[1]!.querySelector('h2')!.getBoundingClientRect()
        return { gap: Math.abs(Math.round(mid!.top - first!.bottom)), roomAtLeast12: heading.top - mid!.top >= 12 }
      }),
    )
    .toEqual({ gap: 0, roomAtLeast12: true })
})

test('a reasoning row is drawn in ink-muted, bold, links and headings included, and not in the answer ink', async ({ page }) => {
  await setup(page, { projects: ['/tmp/alpha'] })
  const sid = await newSession(page, 'alpha')
  const md = '## Heading\n\nPlain words with **bold**, a [link](https://example.com) and `code`.'
  await page.evaluate(
    ({ s, text }) => {
      const store = (window as any).__store
      const items = [
        { kind: 'user', seq: 1, text: 'question' },
        { kind: 'reasoning', seq: 2, text },
        { kind: 'assistant', seq: 3, text },
      ]
      store.setState({ chat: { ...store.getState().chat, [s]: items } })
    },
    { s: sid, text: md },
  )
  const reasoning = page.getByTestId('msg-reasoning')
  const answer = page.getByTestId('msg-assistant')
  await openFolds(page)
  await expect(reasoning).toContainText('Plain words')

  const muted = await page.evaluate(() => {
    const probe = document.createElement('span')
    probe.style.color = 'var(--color-ink-muted)'
    document.body.append(probe)
    const color = getComputedStyle(probe).color
    probe.remove()
    return color
  })
  const colors = (row: import('@playwright/test').Locator) =>
    row.evaluate((el) => {
      const ink = (selector: string) => getComputedStyle(el.querySelector(selector)!).color
      return { body: ink('[data-testid=markdown]'), strong: ink('strong'), link: ink('a'), heading: ink('h2'), code: ink('code') }
    })
  const dimmed = await colors(reasoning)
  expect(dimmed).toEqual({ body: muted, strong: muted, link: muted, heading: muted, code: muted })
  expect((await colors(answer)).body).not.toBe(muted)
})

test('a reasoning row keeps the body size of text', async ({ page }) => {
  await setup(page, { projects: ['/tmp/alpha'] })
  const sid = await newSession(page, 'alpha')
  await page.evaluate(
    ({ s }) => {
      const store = (window as any).__store
      const items = [
        { kind: 'reasoning', seq: 2, text: 'Plain words\n\nSecond paragraph' },
        { kind: 'assistant', seq: 3, text: 'Plain words\n\nSecond paragraph' },
      ]
      store.setState({ chat: { ...store.getState().chat, [s]: items } })
    },
    { s: sid },
  )
  await openFolds(page)
  await expect(page.getByTestId('msg-reasoning')).toContainText('Second paragraph')
  const sizes = await page.evaluate(() => {
    const probe = document.createElement('span')
    probe.style.fontSize = 'var(--text-md)'
    document.body.append(probe)
    const body = getComputedStyle(probe).fontSize
    probe.remove()
    const of = (id: string) => {
      const style = getComputedStyle(document.querySelector(`[data-testid=${id}] p`)!)
      return { size: style.fontSize, lineHeight: style.lineHeight }
    }
    return { body, reasoning: of('msg-reasoning'), answer: of('msg-assistant') }
  })
  expect(sizes.reasoning.size).toBe(sizes.body)
  expect(sizes.reasoning).toEqual(sizes.answer)
})
