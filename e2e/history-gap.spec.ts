import { expect, test, type Locator, type Page } from '@playwright/test'
import { newSession, nextFrames, setup } from './fixtures/control.js'
import { entrancesOver } from './fixtures/motion.js'

const ROWS = 1000
const TARGET = 500
const LANDING_FRAMES = 40
const KINDS = ['question', 'answer', 'tool'] as const

type Kind = (typeof KINDS)[number] | 'result' | 'notice'
type Mix = { kinds: Record<number, Kind>; newDays: number[] }

async function jumpTo(page: Page, target: number, stored = ROWS, mix: Mix = { kinds: {}, newDays: [] }) {
  await page.setViewportSize({ width: 1200, height: 700 })
  await setup(page, { projects: ['/tmp/alpha'] })
  await newSession(page, 'alpha', 'long task')
  const id = await page.evaluate(
    async ({ rows, mixed }) => {
      const m = (window as any).__mock
      const store = (window as any).__store
      const sid = store.getState().focusedSessionId as string
      m.heldMessages.set(
        sid,
        Array.from({ length: rows }, (_, i) => {
          const seq = i + 1
          const day = mixed.newDays.filter((from) => from <= seq).length
          const row = { sessionId: sid, seq, ts: Date.UTC(2026, 0, 1 + day) + seq * 1000 }
          const kind = mixed.kinds[seq] ?? (seq % 10 === 1 ? 'question' : 'answer')
          if (kind === 'tool') return { ...row, role: 'system', kind: 'tool_call', payload: { type: 'tool_call', callId: `c${seq}`, summary: { tool: 'Bash', title: `step ${seq}`, paths: [] } } }
          if (kind === 'result') return { ...row, role: 'system', kind: 'tool_result', payload: { type: 'tool_result', callId: `c${seq - 1}`, ok: true, summary: 'the output' } }
          if (kind === 'notice') return { ...row, role: 'system', kind: 'marker', payload: { type: 'notice', level: 'info', from: 'Claude Code', label: 'Notification', text: 'The whole words.', summary: 'The build finished' } }
          if (kind === 'question') return { ...row, role: 'user', kind: 'text', payload: { text: `question ${seq}.` } }
          return { ...row, role: 'assistant', kind: 'text', payload: { text: `row ${seq}. ${'More words of this answer. '.repeat((seq * 7) % 40)}` } }
        }),
      )
      store.setState({ chat: { ...store.getState().chat, [sid]: [] }, history: { ...store.getState().history, [sid]: undefined }, held: {} })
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
    { rows: stored, mixed: mix },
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

const gap = (page: Page, id: string) => page.evaluate((sid) => {
  const [above, below] = (window as any).__store.getState().held[sid]
  return below ? { after: above.to, before: below.from } : null
}, id)
const line = (page: Page) => page.getByTestId('load-between')
const skeleton = (at: Locator) => at.getByRole('status', { name: 'Loading messages' })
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

const rowNextToLine = (page: Page, side: 'above' | 'below', lineId: string) =>
  page.evaluate(({ which, id }) => {
    const el = document.querySelector('[data-testid="chat-stream"]')!
    const lineAt = el.querySelector(`[data-testid="${id}"]`)!.getBoundingClientRect()
    const rows = [...el.querySelectorAll('[data-index]')].filter((r) => /(row|question) \d+\./.test(r.textContent ?? ''))
    const row = which === 'above' ? rows.findLast((r) => r.getBoundingClientRect().bottom <= lineAt.top) : rows.find((r) => r.getBoundingClientRect().top >= lineAt.bottom)
    return /(row|question) \d+\./.exec(row!.textContent)![0]
  }, { which: side, id: lineId })

const firstRowInView = (page: Page) =>
  page.getByTestId('chat-stream').evaluate((el) => {
    const top = el.getBoundingClientRect().top
    const row = [...el.querySelectorAll('[data-index]')].find((r) => /row \d+\./.test(r.textContent ?? '') && r.getBoundingClientRect().bottom > top)
    return /row \d+\./.exec(row!.textContent)![0]
  })

const watch = (page: Page, row: string) =>
  page.evaluate((name) => {
    const w = window as any
    const el = document.querySelector('[data-testid="chat-stream"]')!
    const bottomNow = () => {
      const now = [...el.querySelectorAll('[data-index]')].find((r) => r.textContent?.includes(name))
      return now ? now.getBoundingClientRect().bottom : null
    }
    cancelAnimationFrame(w.__watch)
    w.__bottoms = [bottomNow()]
    const frame = () => {
      w.__bottoms.push(bottomNow())
      w.__watch = requestAnimationFrame(frame)
    }
    w.__watch = requestAnimationFrame(frame)
  }, row)

async function watchRow(page: Page, side: 'above' | 'below', lineId = 'load-between') {
  const row = await rowNextToLine(page, side, lineId)
  await watch(page, row)
  return row
}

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
    await expect(skeleton(line(page))).toBeVisible()
    await expect(line(page).getByRole('button')).toHaveCount(0)
    const whileLoading = await lineHeight(page)
    await watchRow(page, from)
    await answerHeld(page, 'fail')
    await expect.poll(() => heldLoads(page)).toBe(1)
    await expect(skeleton(line(page))).toBeVisible()
    expect(await lineHeight(page)).toBe(whileLoading)
    expect(await gap(page, id)).toEqual({ after: 600, before: 901 })
    await expectRowStayed(page)
    await answerHeld(page, 'go')
    await expect.poll(() => gap(page, id)).toEqual(edge)
    await expectRowStayed(page)
  })
}

const oldest = (page: Page, id: string) => page.evaluate((sid) => (window as any).__store.getState().held[sid][0].from as number, id)

async function toTheTop(page: Page, by = 500) {
  const stream = page.getByTestId('chat-stream')
  await stream.hover()
  await expect
    .poll(async () => {
      await page.mouse.wheel(0, -by)
      await nextFrames(page, 4)
      return stream.evaluate((el) => el.scrollTop)
    }, { intervals: [0], timeout: 20_000 })
    .toBe(0)
}

async function scrollPastFirstRow(page: Page) {
  await page.getByTestId('chat-stream').evaluate((el) => {
    el.scrollTop += el.querySelector('[data-index]')!.getBoundingClientRect().bottom - el.getBoundingClientRect().top - 2
  })
  await nextFrames(page, 10)
}

const FIRST_ROWS = [...KINDS.map((kind) => ({ first: kind, opened: false })), { first: 'tool' as const, opened: true }]

for (const { first, opened, past } of FIRST_ROWS.flatMap((row) => [false, true].map((past) => ({ ...row, past })))) {
  test(`what is read stays when messages of any kind and day come in above a first ${opened ? 'open fold' : first}${past ? ' that is just above the view' : ''} (#3125)`, async ({ page }) => {
    const edges = KINDS.flatMap((above) => [false, true].map((newDay) => ({ above, newDay }))).map((edge, i) => ({ ...edge, at: 606 - 100 * i }))
    const mix: Mix = { kinds: {}, newDays: edges.filter((e) => e.newDay).map((e) => e.at) }
    for (const { above, at } of edges) {
      for (let n = 0; n < (first === 'tool' ? 3 : 1); n++) mix.kinds[at + n] = first
      for (let n = 1; n <= (above === 'tool' ? 3 : 1); n++) mix.kinds[at - n] = above
    }
    const id = await jumpTo(page, 705, ROWS, mix)
    if (opened) await page.evaluate(({ sid, keys }) => (window as any).__store.getState().setFoldOpen(sid, keys, true), { sid: id, keys: edges.map((e) => `s${e.at}`) })
    for (const { above, newDay, at } of edges) {
      await test.step(`${above} above, ${newDay ? 'of the day before' : 'of the same day'}`, async () => {
        expect(await oldest(page, id)).toBe(at)
        await toTheTop(page, 20_000)
        await expect.poll(() => heldLoads(page)).toBe(1)
        await nextFrames(page, 10)
        if (past) await scrollPastFirstRow(page)
        expect(await watchRow(page, 'below', 'load-older')).toBe(first === 'tool' ? `row ${at + 3}.` : `${first === 'question' ? 'question' : 'row'} ${at}.`)
        await answerHeld(page, 'go')
        await expect.poll(() => oldest(page, id)).toBe(at - 100)
        await expectRowStayed(page)
        await page.evaluate(() => cancelAnimationFrame((window as any).__watch))
      })
    }
  })
}

test('a load at the top that goes on failing says so, moves nothing and is asked again by itself (#3170)', async ({ page }) => {
  const id = await jumpFarBack(page)
  await toTheTop(page, 20_000)
  const older = page.getByTestId('load-older')
  const height = () => older.evaluate((el) => el.getBoundingClientRect().height)
  await expect(skeleton(older)).toBeVisible()
  const whileLoading = await height()
  await watchRow(page, 'below', 'load-older')
  for (let failures = 0; failures < 3; failures++) {
    await expect.poll(() => heldLoads(page), { timeout: 10_000 }).toBe(1)
    await expect(skeleton(older)).toBeVisible()
    await answerHeld(page, 'fail')
  }
  await expect(older).toHaveText('Could not load messages. Trying again…')
  await expect(skeleton(older)).toHaveCount(0)
  await expect(older.getByTitle('link down')).toBeVisible()
  await expect(older.getByRole('button')).toHaveCount(0)
  expect(await height()).toBe(whileLoading)
  await expectRowStayed(page)

  await page.evaluate(() => {
    const m = (window as any).__mock
    m.setConnectionState('disconnected')
    m.setConnectionState('connected')
  })
  await expect.poll(() => heldLoads(page)).toBe(1)
  await expect(skeleton(older)).toBeVisible()
  await watchRow(page, 'below', 'load-older')
  await answerHeld(page, 'go')
  await expect.poll(() => oldest(page, id)).toBe(301)
  await expectRowStayed(page)
})

const missRows = (page: Page, id: string, missed: number) =>
  page.evaluate(
    ({ sid, n }) => {
      const w = window as any
      const rows = w.__mock.heldMessages.get(sid)
      w.__mock.setConnectionState('disconnected')
      w.__mock.heldMessages.set(sid, [
        ...rows,
        ...Array.from({ length: n }, (_, i) => {
          const seq = rows.length + i + 1
          return { sessionId: sid, seq, ts: Date.UTC(2026, 0, 1) + seq * 1000, role: 'assistant', kind: 'text', payload: { text: `row ${seq}. ${'More words of this answer. '.repeat((seq * 7) % 40)}` } }
        }),
      ])
      w.__holding = false
      w.__mock.setConnectionState('resync_required')
    },
    { sid: id, n: missed },
  )

test('rows a reconnect missed widen the gap, and what is read above it does not move (#3136)', async ({ page }) => {
  const id = await jumpFarBack(page)
  await page.getByTestId('chat-stream').hover()
  await page.mouse.wheel(0, -20)
  await nextFrames(page, 4)
  await watch(page, await firstRowInView(page))
  await missRows(page, id, 150)
  await expect.poll(() => gap(page, id)).toEqual({ after: 600, before: 1051 })
  await expectRowStayed(page)
})

for (const { from, share } of [
  { from: 'above', share: 0.75 },
  { from: 'below', share: 0.35 },
] as const) {
  test(`a reply half received before a loss is whole once the rows after it are in, and what is read does not move, seen from ${from} (#3178)`, async ({ page }) => {
    const id = await jumpTo(page, 30, 60)
    const whole = `row 61. ${'More words of this answer. '.repeat(60)}`
    const half = whole.slice(0, 20)
    await page.evaluate(({ sid, text }) => (window as any).__mock.emit({ sessionId: sid, type: 'message_delta', role: 'assistant', seq: 61, text }), { sid: id, text: half })
    const reply = () => page.evaluate((sid) => (window as any).__store.getState().chat[sid].find((it: { storedSeq?: number }) => it.storedSeq === 61).text as string, id)
    await page.evaluate(({ sid, text }) => {
      const held = (window as any).__mock.heldMessages
      held.set(sid, [...held.get(sid).slice(0, 60), { sessionId: sid, seq: 61, ts: Date.UTC(2026, 0, 1) + 61_000, role: 'assistant', kind: 'text', payload: { text } }])
    }, { sid: id, text: whole })
    await missRows(page, id, 139)
    await expect.poll(() => gap(page, id)).toEqual({ after: 61, before: 101 })
    expect(await reply()).toBe(half)
    await page.evaluate(() => ((window as any).__holding = true))
    await bringLineTo(page, share, from)
    await expect.poll(() => heldLoads(page)).toBe(1)
    if (from === 'above') await watch(page, 'row 60.')
    else await watchRow(page, 'below')
    await answerHeld(page, 'go')
    await expect.poll(() => gap(page, id)).toBeNull()
    expect(await reply()).toBe(whole)
    await expectRowStayed(page)
  })
}

test('a person reading the rows between two holes sees later messages under the line, and has those rows back at the line (#3136)', async ({ page }) => {
  const id = await jumpFarBack(page)
  const stream = page.getByTestId('chat-stream')
  await stream.evaluate((el) => (el.scrollTop = el.scrollHeight))
  await stream.hover()
  await page.mouse.wheel(0, -2000)
  await nextFrames(page, LANDING_FRAMES)
  const read = await firstRowInView(page)
  await missRows(page, id, 150)
  await expect.poll(() => gap(page, id)).toEqual({ after: 600, before: 1051 })
  await nextFrames(page, LANDING_FRAMES)
  await expect(stream).not.toContainText(read)
  const seen = await firstRowInView(page)
  expect(Number(/\d+/.exec(seen)![0])).toBeGreaterThan(1050)

  await page.evaluate(() => ((window as any).__holding = true))
  await bringLineTo(page, 0.35, 'below')
  await expect.poll(() => heldLoads(page)).toBe(1)
  await answerHeld(page, 'go')
  await expect.poll(() => page.evaluate(({ sid, name }) => (window as any).__store.getState().chat[sid].some((it: { text?: string }) => it.text?.startsWith(name)), { sid: id, name: read })).toBe(true)
})

test('the line stands between the two sides and adds nothing to a copy of them, and no question from above it is pinned below it (#3125)', async ({ page }) => {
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
  expect(copied).toMatch(/row 600\.[\s\S]*question 901\./)
  expect(copied).not.toMatch(/loading/i)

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

const CARD_THEN_NOTICE: Mix = { kinds: { 608: 'tool', 609: 'result', 610: 'notice' }, newDays: [] }
const openedParts = (page: Page) =>
  page.getByTestId('chat-stream').evaluate((el) => ['tool-card-output', 'notice-summary', 'notice-original'].filter((part) => el.querySelector(`[data-testid="${part}"]`)))
const EVERY_PART = ['tool-card-output', 'notice-summary', 'notice-original']

async function openCardAndNotice(page: Page) {
  const id = await jumpTo(page, 705, ROWS, CARD_THEN_NOTICE)
  await page.evaluate((sid) => (window as any).__store.getState().setFoldOpen(sid, ['s608'], true), id)
  await toTheTop(page, 20_000)
  await expect.poll(() => heldLoads(page)).toBe(1)
  await page.getByTestId('tool-card-toggle').click()
  await page.getByTestId('mark-toggle').click()
  await page.getByTestId('notice-original-toggle').click()
  await expect.poll(() => openedParts(page)).toEqual(EVERY_PART)
  await entrancesOver(page.getByTestId('chat-stream'))
  await nextFrames(page, 10)
  return id
}

test('an opened card and notice stay open when earlier messages come in, and what is read does not move (#3186)', async ({ page }) => {
  const id = await openCardAndNotice(page)
  const from = await oldest(page, id)
  await watch(page, 'row 612.')
  await answerHeld(page, 'go')
  await expect.poll(() => oldest(page, id)).toBe(from - 100)
  await expectRowStayed(page)
  expect(await openedParts(page)).toEqual(EVERY_PART)
})

test('an opened card and notice are open again after a scroll far away, and drawing them moves nothing that is read (#3186)', async ({ page }) => {
  await openCardAndNotice(page)
  const stream = page.getByTestId('chat-stream')
  const card = page.getByTestId('tool-card')
  const placeOf = (name: string) =>
    stream.evaluate((el, n) => [...el.querySelectorAll('[data-index]')].find((r) => r.textContent?.includes(n))!.getBoundingClientRect().bottom, name)
  const scroll = async (by: number) => {
    const reading = await firstRowInView(page)
    const before = await placeOf(reading)
    await page.mouse.wheel(0, by)
    await nextFrames(page, 10)
    return Math.abs((await placeOf(reading)) - before + by)
  }
  await stream.hover()
  await expect
    .poll(async () => {
      await page.mouse.wheel(0, 400)
      await nextFrames(page, 4)
      return card.count()
    }, { intervals: [0] })
    .toBe(0)
  await nextFrames(page, LANDING_FRAMES)
  const slips: number[] = []
  await expect
    .poll(async () => {
      slips.push(await scroll(-100))
      return card.count()
    }, { intervals: [0] })
    .toBe(1)
  slips.push(await scroll(-100))
  expect(slips.filter((by) => by > 2)).toEqual([])
  expect(await openedParts(page)).toEqual(EVERY_PART)
})

test('a card a search opened stays open once the person scrolls on, and one press closes it (#3186)', async ({ page }) => {
  await jumpTo(page, 608, ROWS, CARD_THEN_NOTICE)
  const output = page.getByTestId('tool-card-output')
  await expect(output).toBeVisible()
  await page.getByTestId('chat-stream').hover()
  await page.mouse.wheel(0, 40)
  await expect(page.locator('[data-search-hit]')).toHaveCount(0)
  await expect(output).toBeVisible()
  await page.getByTestId('tool-card-toggle').click()
  await expect(output).toHaveCount(0)
})

test('a press closes a card while the search still points at it (#3186)', async ({ page }) => {
  await jumpTo(page, 608, ROWS, CARD_THEN_NOTICE)
  await expect(page.locator('[data-search-hit]')).toHaveCount(1)
  await page.getByTestId('tool-card-toggle').click()
  await expect(page.getByTestId('tool-card-output')).toHaveCount(0)
})
