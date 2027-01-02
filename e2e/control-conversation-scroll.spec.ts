import { test, expect, type Locator, type Page } from '@playwright/test'
import { setup, newSession, seedLongChat, distanceFromBottom, nextFrames, rowsMeasured } from './fixtures/control.js'
import { openSessionDialog } from './fixtures/new-session.js'

test('A long conversation renders only what is visible (virtual scroll)', async ({ page }) => {
  await setup(page, { projects: ['/tmp/alpha'] })
  await newSession(page, 'alpha', 'long task')

  await page.evaluate(() => {
    const m = (window as any).__mock
    const id = [...m.heldSessions.keys()][0]
    for (let i = 0; i < 200; i++) {
      m.emit({
        type: 'message_delta',
        sessionId: id,
        role: 'assistant',
        text: `line ${i} — this is the conversation content.\n`,
      })
      m.emit({ type: 'turn_complete', sessionId: id })
    }
  })

  const rendered = await page.locator('[data-testid="chat-stream"] [data-index]').count()
  expect(rendered).toBeGreaterThan(0)
  expect(rendered).toBeLessThan(60)
})

test('Auto-scroll does not interrupt while scrolled up reading', async ({ page }) => {
  await setup(page, { projects: ['/tmp/alpha'] })
  await newSession(page, 'alpha', 'long task')
  await page.evaluate(() => {
    const m = (window as any).__mock
    const id = [...m.heldSessions.keys()][0]
    for (let i = 0; i < 100; i++)
      m.emit({
        type: 'message_delta',
        sessionId: id,
        role: 'assistant',
        text: `line ${i} — this is the conversation content.\n\n`,
      })
  })

  const stream = page.getByTestId('chat-stream')
  await expect.poll(() => stream.evaluate((el) => el.scrollHeight - el.clientHeight)).toBeGreaterThan(400)
  await stream.evaluate((el) => {
    el.scrollTop = 0
  })
  await expect
    .poll(async () => {
      const now = await stream.evaluate((el) => el.scrollTop)
      await page.waitForTimeout(120)
      return (await stream.evaluate((el) => el.scrollTop)) === now
    })
    .toBe(true)
  const before = await stream.evaluate((el) => {
    const w = window as any
    w.__scrollTops = []
    el.addEventListener('scroll', () => w.__scrollTops.push(el.scrollTop))
    return el.scrollTop
  })

  await page.evaluate(() => {
    const m = (window as any).__mock
    const id = [...m.heldSessions.keys()][0]
    m.emit({ type: 'message_delta', sessionId: id, role: 'assistant', text: 'new line\n' })
  })
  await expect(stream).toContainText('new line')
  await nextFrames(page)
  expect((await page.evaluate(() => (window as any).__scrollTops as number[])).filter((top) => top !== before)).toEqual([])
  expect(await stream.evaluate((el) => el.scrollTop)).toBe(before)
})

test('a session read above its bottom keeps every row while focused and is cut to its window once left (windowing)', async ({ page }) => {
  await setup(page, { projects: ['/tmp/alpha'] })
  await newSession(page, 'alpha', 'long session')
  await newSession(page, 'alpha', 'another session')

  const longId: string = (
    await page.evaluate(() => Object.keys((window as any).__store.getState().sessions))
  )[0]!
  await page.evaluate((id) => {
    const m = (window as any).__mock
    const store = (window as any).__store
    store.getState().focusSession(id)
    store.getState().setStickToBottom(id, false)
    for (let i = 0; i < 300; i++) {
      m.emit({
        type: 'tool_call',
        sessionId: id,
        callId: `c${i}`,
        summary: { tool: 'Read', title: `file ${i}`, paths: [] },
      })
    }
  }, longId)

  const before = await page.evaluate((id) => (window as any).__store.getState().chat[id].length, longId)
  expect(before).toBeGreaterThan(100)

  await page.evaluate(() => {
    const store = (window as any).__store
    const ids = Object.keys(store.getState().sessions)
    store.getState().focusSession(ids[1])
  })
  const after = await page.evaluate((id) => (window as any).__store.getState().chat[id].length, longId)
  expect(after).toBeLessThanOrEqual(50)
})

test("The new-session window's scroll stays put even while session events keep arriving", async ({
  page,
}) => {
  await setup(page, { projects: ['/tmp/alpha'] })
  const id = await newSession(page, 'alpha', 'work').then(() =>
    page.evaluate(() => (window as never as { __store: any }).__store.getState().focusedSessionId),
  )
  await page.evaluate(() => {
    const m = (window as never as { __mock: any }).__mock
    m.externalSessions = {
      supported: true,
      sessions: Array.from({ length: 30 }, (_, i) => ({
        externalId: `ext-${i}`,
        tool: 'claude',
        title: `past conversation ${i}`,
        updatedAt: Date.now() - i * 60_000,
        createdAt: null,
        branch: null,
        imported: false,
        importedAs: null,
      })),
    }
  })

  await openSessionDialog(page, 'alpha')
  const list = page.getByTestId('past-sessions')
  await expect(page.getByTestId('past-ext-0')).toBeVisible()

  const bottom = await list.evaluate((el) => {
    el.scrollTop = el.scrollHeight - el.clientHeight
    return Math.round(el.scrollTop)
  })
  expect(bottom).toBeGreaterThan(0)
  await list.evaluate((el) => {
    const w = window as any
    w.__listTops = []
    el.addEventListener('scroll', () => w.__listTops.push(Math.round(el.scrollTop)))
  })

  for (let i = 0; i < 3; i++) {
    await page.evaluate(
      (sid: string) =>
        (window as never as { __mock: any }).__mock.emit({
          type: 'message_delta',
          sessionId: sid,
          role: 'assistant',
          text: 'In progress… ',
        }),
      id,
    )
  }
  await expect(page.getByTestId('chat-stream')).toContainText('In progress…')
  await nextFrames(page)
  expect((await page.evaluate(() => (window as any).__listTops as number[])).filter((top) => top !== bottom)).toEqual([])
  expect(await list.evaluate((el) => Math.round(el.scrollTop))).toBe(bottom)

  await page.getByTestId('past-new').click()
  await page.keyboard.press('ArrowDown')
  await expect
    .poll(async () =>
      page.evaluate(() => {
        const el = document.querySelector('[data-testid="past-sessions"] [aria-pressed="true"]')!
        const row = el.getBoundingClientRect()
        const box = el.parentElement!.getBoundingClientRect()
        return row.top >= box.top - 1 && row.bottom <= box.bottom + 1
      }),
    )
    .toBe(true)
})

test("Scrolling pins the current turn's own message to the top", async ({ page }) => {
  await setup(page, { projects: ['/tmp/alpha'] })
  await newSession(page, 'alpha', 'task')

  const input = page.getByTestId('prompt-input')
  await input.fill('first question\n' + 'content\n'.repeat(40))
  await page.getByTestId('prompt-input').press('Enter')
  await input.fill('second question\n' + 'content\n'.repeat(40))
  await page.getByTestId('prompt-input').press('Enter')
  await page.evaluate(() => {
    const m = (window as any).__mock
    const id = [...m.heldSessions.keys()][0]
    for (let i = 0; i < 60; i++)
      m.emit({ type: 'message_delta', sessionId: id, role: 'assistant', text: `answer line ${i}\n\n` })
    m.emit({ type: 'turn_complete', sessionId: id })
  })

  const stream = page.getByTestId('chat-stream')
  const banner = page.getByTestId('sticky-user')
  const bannerAtRest = () =>
    page.evaluate(
      () =>
        new Promise<void>((r) => {
          const card = document.querySelector('[data-testid="sticky-user"] > div')
          void Promise.all((card?.getAnimations() ?? []).map((a) => a.finished.catch(() => {}))).then(() => r())
        }),
    )

  let lastHeight = -1
  await expect
    .poll(async () => {
      const height = await stream.evaluate((el) => {
        el.scrollTop = el.scrollHeight
        return el.scrollHeight
      })
      const steady = height === lastHeight
      lastHeight = height
      return steady
    })
    .toBe(true)

  await stream.evaluate((el) => (el.scrollTop = 0))
  await expect(page.getByTestId('sticky-user')).toBeHidden({ timeout: 3000 })

  await stream.evaluate((el) => (el.scrollTop = el.scrollHeight))
  await expect(banner).toBeVisible()
  await expect(banner).toContainText('second question')
  await expect(banner.locator('[data-obscured="true"]')).toHaveCount(0)

  await stream.evaluate((el) => (el.scrollTop = 0))
  const q1End = await stream.evaluate((el) => {
    const rows = [...el.querySelectorAll('div[data-index]')] as HTMLElement[]
    const row = rows.find((r) => (r.textContent ?? '').includes('first question'))!
    return row.offsetTop + row.offsetHeight
  })
  await stream.evaluate((el, y) => (el.scrollTop = y + 80), q1End)
  await expect(page.getByTestId('sticky-user')).toContainText('first question')
  await expect(page.getByTestId('sticky-user').locator('[data-obscured="true"]')).toBeAttached()
  await expect
    .poll(() =>
      stream.evaluate((el) => {
        const rows = [...el.querySelectorAll('div[data-index]')] as HTMLElement[]
        const row = rows.find((r) => (r.textContent ?? '').includes('first question'))
        return row ? getComputedStyle(row).visibility : 'gone'
      }),
    )
    .toBe('hidden')

  await stream.evaluate((el) => (el.scrollTop = el.scrollHeight))
  await expect(banner).toContainText('second question')
  await expect(banner.locator('[data-obscured="true"]')).toHaveCount(0)
  await bannerAtRest()
  const settledTop = await stream.evaluate((el) => el.scrollTop)
  const collapsed = banner.getByRole('button').first()
  const collapsedBox = (await collapsed.boundingBox())!
  await collapsed.click()
  const expanded = page.getByTestId('sticky-user-expanded')
  await expect(expanded).toBeVisible()
  expect((await expanded.boundingBox())!.height).toBeGreaterThan(collapsedBox.height * 2)
  expect((await collapsed.boundingBox())!.height).toBeCloseTo(collapsedBox.height, 1)
  await expanded.click()
  await expect(page.getByTestId('sticky-user-expanded')).toBeHidden()
  expect(await stream.evaluate((el) => el.scrollTop)).toBe(settledTop)
})

test('reopening a session whose last turn runs past one page pins its question without scrolling (#2792)', async ({ page }) => {
  await setup(page, { projects: ['/tmp/alpha'] })
  const id = await newSession(page, 'alpha', 'task')
  await page.evaluate((sid) => {
    const m = (window as any).__mock
    const steps = Array.from({ length: 150 }, (_, i) => ({
      sessionId: sid, seq: i + 2, role: 'assistant', kind: 'text', payload: { text: `step ${i + 1}` }, ts: Date.now(),
    }))
    m.heldMessages.set(sid, [{ sessionId: sid, seq: 1, role: 'user', kind: 'text', payload: { text: 'Fix the build' }, ts: Date.now() }, ...steps])
    const store = (window as any).__store
    store.setState({ chat: { ...store.getState().chat, [sid]: undefined }, history: {}, held: {} })
    return store.getState().loadHistory(sid)
  }, id)
  await expect(page.getByTestId('msg-assistant').last()).toHaveText('step 150')
  await expect(page.getByTestId('sticky-user')).toContainText('Fix the build')
  await rowsMeasured(page, page.getByTestId('chat-stream'))
  expect(await distanceFromBottom(page.getByTestId('chat-stream'))).toBeLessThan(2)
  expect(await page.evaluate((sid) => (window as any).__store.getState().chat[sid].some((i: { kind: string }) => i.kind === 'user'), id)).toBe(false)
})

test('coming back to a session whose question is held above the view never shows an earlier question first (#2792)', async ({ page }) => {
  await setup(page, { projects: ['/tmp/alpha'] })
  const other = await newSession(page, 'alpha', 'other task')
  const id = await newSession(page, 'alpha', 'task')
  await page.evaluate(({ sid, other }) => {
    const m = (window as any).__mock
    const row = (seq: number, role: string, text: string) => ({ sessionId: sid, seq, role, kind: 'text', payload: { text }, ts: Date.now() })
    m.heldMessages.set(sid, Array.from({ length: 120 }, (_, i) =>
      i === 0 ? row(1, 'user', 'Old question') : i === 60 ? row(61, 'user', 'Recent question') : row(i + 1, 'assistant', `step ${i + 1}`)))
    const store = (window as any).__store
    store.setState({
      chat: { ...store.getState().chat, [sid]: undefined },
      history: {},
      held: {},
      askBefore: { [sid]: { beforeSeq: 21, row: { kind: 'user', text: 'Old question', key: 'asked', storedSeq: 1 } } },
    })
    store.getState().focusSession(other)
    return store.getState().loadHistory(sid)
  }, { sid: id, other })
  expect(await page.evaluate((sid) => (window as any).__store.getState().held[sid][0].from, id)).toBe(21)
  await page.evaluate(() => {
    const seen: string[] = ((window as any).__pinsSeen = [])
    new MutationObserver(() => {
      const pin = document.querySelector('[data-testid="sticky-user"]')
      if (pin && !pin.closest('[data-settling]')) seen.push(pin.textContent ?? '')
    }).observe(document.body, { subtree: true, childList: true, characterData: true, attributes: true })
  })
  await page.evaluate((sid) => (window as any).__store.getState().focusSession(sid), id)
  await expect(page.getByTestId('msg-assistant').last()).toHaveText('step 120')
  await expect(page.getByTestId('sticky-user')).toContainText('Recent question')
  expect(await page.evaluate(() => (window as any).__pinsSeen.filter((t: string) => t.includes('Old question')))).toEqual([])
})

test('Staying at the bottom follows a growing reply down', async ({ page }) => {
  await setup(page, { projects: ['/tmp/alpha'] })
  await newSession(page, 'alpha', 'work')

  const stream = page.getByTestId('chat-stream')
  await stream.evaluate((el) => (el.scrollTop = el.scrollHeight))

  for (let i = 0; i < 150; i++) {
    await page.evaluate((n) => {
      const s = (window as any).__store.getState()
      ;(window as any).__mock.emit({
        type: 'message_delta',
        sessionId: s.focusedSessionId,
        role: 'assistant',
        text: `line ${n}\n`,
      })
    }, i)
  }

  await expect
    .poll(async () => stream.evaluate((el) => el.scrollHeight - el.scrollTop - el.clientHeight), {
      timeout: 3000,
    })
    .toBeLessThan(40)
})

const INPUTS_UP = {
  key: { heard: 'keydown', up: (page: Page) => page.keyboard.press('ArrowUp') },
  wheel: { heard: 'wheel', up: (page: Page) => page.mouse.wheel(0, -120) },
  'scroll bar': {
    heard: 'pointerdown',
    up: async (page: Page) => {
      const bar = (await page.getByTestId('chat-scrollbar').boundingBox())!
      const [x, y] = [bar.x + bar.width / 2, bar.y + bar.height / 2]
      await page.mouse.move(x, y)
      await page.mouse.down()
      await page.mouse.move(x, y - 40, { steps: 4 })
      await page.mouse.up()
    },
  },
}

for (const [input, { heard, up }] of Object.entries(INPUTS_UP))
  for (const arrives of [false, true])
    test(`a ${input} up from the end ${arrives ? 'as a message arrives' : 'with nothing arriving'} moves the view, and the next message leaves it there`, async ({ page }) => {
      await setup(page, { projects: ['/tmp/alpha'] })
      const id = await newSession(page, 'alpha', 'one')
      await seedLongChat(page, id)
      await page.evaluate((sid) => {
        ;(window as any).__arrive = (seq: number) => {
          const s = (window as any).__store
          const row = { kind: 'assistant', seq, text: 'just arrived '.repeat(20) }
          s.setState({ chat: { ...s.getState().chat, [sid]: [...s.getState().chat[sid], row] } })
        }
      }, id)
      const stream = page.getByTestId('chat-stream')
      const height = () => stream.evaluate((el) => el.scrollHeight)
      const top = () => stream.evaluate((el) => el.scrollTop)
      await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur())
      await stream.click({ position: { x: 20, y: 200 } })
      await rowsMeasured(page, stream)
      await expect.poll(() => distanceFromBottom(stream)).toBeLessThan(2)
      const before = await height()
      if (arrives)
        await page.evaluate(
          (type) => window.addEventListener(type, () => setTimeout(() => (window as any).__arrive(5000)), { capture: true, once: true, passive: true }),
          heard,
        )
      await up(page)
      await expect.poll(() => distanceFromBottom(stream)).toBeGreaterThan(10)
      await rowsMeasured(page, stream)
      if (arrives) expect(await height()).toBeGreaterThan(before)
      const there = await top()
      const grown = await height()
      await page.evaluate(() => (window as any).__arrive(5001))
      await expect.poll(height).toBeGreaterThan(grown)
      await rowsMeasured(page, stream)
      expect(await top()).toBe(there)
    })

for (const opens of [true, false])
  test(`a wheel turn ${opens ? 'while a conversation opens' : 'in a conversation opened before'} moves it by the whole turn (#3576)`, async ({ page }) => {
    await setup(page, { projects: ['/tmp/alpha'] })
    const id = await newSession(page, 'alpha', 'one')
    await seedLongChat(page, id)
    await newSession(page, 'alpha', 'two')
    const stream = page.getByTestId('chat-stream')
    await stream.hover()
    await page.evaluate((sid) => (window as any).__store.getState().focusSession(sid), id)
    if (!opens) await rowsMeasured(page, stream)
    await page.mouse.wheel(0, -400)
    await expect.poll(() => distanceFromBottom(stream)).toBeGreaterThan(10)
    await rowsMeasured(page, stream)
    expect(Math.abs((await distanceFromBottom(stream)) - 400)).toBeLessThan(2)
  })

type Spot = { index: number; into: number }

function readingSpot(stream: Locator): Promise<Spot> {
  return stream.evaluate((el) => (window as any).__readingSpot(el))
}

async function spotWhenShown(page: Page, sessionId: string, act: () => Promise<void>): Promise<Spot> {
  await page.evaluate((sid) => {
    const w = window as any
    w.__shownAt = undefined
    new MutationObserver((records) => {
      for (const r of records) {
        const el = r.target as HTMLElement
        if (w.__shownAt || el.dataset.testid !== 'chat-stream' || el.closest('[data-testid="grid"]')) continue
        if (r.oldValue !== 'true' || el.dataset.settling === 'true') continue
        if (w.__store.getState().focusedSessionId !== sid) continue
        w.__shownAt = w.__readingSpot(el)
      }
    }).observe(document.body, { subtree: true, attributes: true, attributeOldValue: true, attributeFilter: ['data-settling'] })
  }, sessionId)
  await act()
  const shown = await page.waitForFunction(() => (window as any).__shownAt, undefined, { timeout: 10_000 }).catch(() => {
    throw new Error('the conversation was never hidden to settle and shown again: it did not go back to the row being read')
  })
  return (await shown.jsonValue()) as Spot
}

async function installReadingSpot(page: Page) {
  await page.evaluate(() => {
    ;(window as any).__readingSpot = (el: HTMLElement) => {
      const top = el.getBoundingClientRect().top
      const row = [...el.querySelectorAll<HTMLElement>('[data-index]')].find((r) => {
        const b = r.getBoundingClientRect()
        return b.top <= top && b.bottom > top
      })
      return row ? { index: Number(row.dataset.index), into: Math.round(top - row.getBoundingClientRect().top) } : { index: -1, into: 0 }
    }
  })
}

async function wheelUpToRead(page: Page, stream: Locator): Promise<number> {
  await expect
    .poll(async () => {
      await page.mouse.wheel(0, -1000)
      return distanceFromBottom(stream)
    })
    .toBeGreaterThan(80)
  let last = -1
  await expect
    .poll(
      async () => {
        const now = await stream.evaluate((el) => el.scrollTop)
        const still = now === last
        last = now
        return still
      },
      { intervals: [250] },
    )
    .toBe(true)
  return last
}

test('Returns to the spot being read — not the top (#61)', async ({ page }) => {
  await setup(page, { projects: ['/tmp/alpha'] })
  await newSession(page, 'alpha', 'work')
  const id = await page.evaluate(() => (window as any).__store.getState().focusedSessionId)
  await seedLongChat(page, id)
  await installReadingSpot(page)

  const stream = page.getByTestId('chat-stream')
  await stream.hover()
  expect(await wheelUpToRead(page, stream)).toBeGreaterThan(200)
  const reading = await readingSpot(stream)

  const shown = await spotWhenShown(page, id, async () => {
    await page.getByTestId('grid-button').click()
    await expect(page.getByTestId('grid')).toBeVisible()
    await page.getByTestId(`session-row-${id}`).click()
  })

  expectSameSpot(shown, reading)
})
test('Switching sessions and returning keeps the spot being read (#61)', async ({ page }) => {
  await setup(page, { projects: ['/tmp/alpha'] })
  await newSession(page, 'alpha', 'first')
  const a = await page.evaluate(() => (window as any).__store.getState().focusedSessionId)
  await seedLongChat(page, a)
  await newSession(page, 'alpha', 'second')
  await installReadingSpot(page)

  await page.getByTestId(`session-row-${a}`).click()
  const stream = page.getByTestId('chat-stream')
  await stream.hover()
  expect(await wheelUpToRead(page, stream)).toBeGreaterThan(200)
  const reading = await readingSpot(stream)

  const b = await page.evaluate(
    (aId: string) => Object.keys((window as any).__store.getState().sessions).find((x) => x !== aId),
    a,
  )
  const shown = await spotWhenShown(page, a, async () => {
    await page.getByTestId(`session-row-${b}`).click()
    await page.getByTestId(`session-row-${a}`).click()
  })
  expectSameSpot(shown, reading)
})

function expectSameSpot(shown: Spot, reading: Spot) {
  expect(reading.index, 'a row is at the top before leaving').toBeGreaterThan(0)
  expect(shown.index, `shown at row ${shown.index} (${shown.into}px in), left at row ${reading.index} (${reading.into}px in)`).toBe(reading.index)
  expect(Math.abs(shown.into - reading.into)).toBeLessThanOrEqual(2)
}

async function twoMixedConversations(page: Page): Promise<string[]> {
  await setup(page, { projects: ['/tmp/alpha'] })
  await newSession(page, 'alpha', 'one')
  await newSession(page, 'alpha', 'two')
  return page.evaluate(() => {
    const store = (window as any).__store
    const ids = Object.keys(store.getState().sessions)
    const items = (from: number) => Array.from({ length: 140 }, (_, i) => ({ kind: i % 2 ? 'assistant' : 'user', seq: from + i, text: i % 4 ? 'ok' : `line ${i} `.repeat(80) }))
    store.setState({ chat: { ...store.getState().chat, ...Object.fromEntries(ids.map((id, n) => [id, items(1000 * (n + 1))])) } })
    return ids
  })
}

test('a conversation fades in when its first rows arrive, on a switch to its end, and on a switch to the place being read', async ({ page }) => {
  await setup(page, { projects: ['/tmp/alpha'] })
  const one = await newSession(page, 'alpha', 'one')
  await seedLongChat(page, one)
  const two = await newSession(page, 'alpha', 'two')
  const stream = page.getByTestId('chat-stream')
  await page.evaluate(() => {
    const w = window as any
    w.__fades = 0
    document.addEventListener('animationstart', (e) => {
      const el = e.target as HTMLElement
      if (el.dataset.testid === 'chat-stream' && !el.dataset.settling) w.__fades++
    })
  })
  const fadesOnce = async (act: () => Promise<unknown>) => {
    await page.evaluate(() => ((window as any).__fades = 0))
    await act()
    await expect.poll(() => page.evaluate(() => (window as any).__fades)).toBe(1)
  }
  const show = (id: string) => page.evaluate((sid) => (window as any).__store.getState().focusSession(sid), id)

  await rowsMeasured(page, stream)
  await page.evaluate((sid) => (window as any).__store.setState((st: any) => ({ chat: { ...st.chat, [sid]: [] } })), two)
  await expect(stream.locator('[data-index]')).toHaveCount(0)
  await fadesOnce(() => seedLongChat(page, two))
  await fadesOnce(() => show(one))
  expect(await distanceFromBottom(stream)).toBeLessThan(2)
  await fadesOnce(() => show(two))
  await rowsMeasured(page, stream)
  await stream.hover()
  await wheelUpToRead(page, stream)
  await fadesOnce(() => show(one))
  await fadesOnce(() => show(two))
  expect(await distanceFromBottom(stream)).toBeGreaterThan(80)
})

test('a conversation opened while the one before still goes back to its place is shown, not left hidden', async ({ page }) => {
  await setup(page, { projects: ['/tmp/alpha'] })
  const read = await newSession(page, 'alpha', 'read')
  await seedLongChat(page, read)
  const next = await newSession(page, 'alpha', 'next')
  await seedLongChat(page, next)
  const show = (id: string) => page.evaluate((sid) => (window as any).__store.getState().focusSession(sid), id)
  const stream = page.getByTestId('chat-stream')
  await show(read)
  await rowsMeasured(page, stream)
  await stream.hover()
  await wheelUpToRead(page, stream)
  await show(next)
  await rowsMeasured(page, stream)

  await page.evaluate(
    async ([a, b]) => {
      const { focusSession } = (window as any).__store.getState()
      focusSession(a)
      while (!document.querySelector('[data-testid="chat-stream"][data-settling]')) await new Promise(requestAnimationFrame)
      focusSession(b)
    },
    [read, next] as const,
  )
  await expect(stream).toHaveCSS('visibility', 'visible')
  await expect(stream).not.toHaveAttribute('data-settling')
  expect(await distanceFromBottom(stream)).toBeLessThan(2)
})

test('a conversation whose rows are lower than guessed opens at its end every time (#2792)', async ({ page }) => {
  const ids = await twoMixedConversations(page)
  const stream = page.getByTestId('chat-stream')
  const left: number[] = []
  for (let i = 0; i < 12; i++) {
    await page.evaluate((id) => (window as any).__store.getState().focusSession(id), ids[i % 2]!)
    await nextFrames(page, 40)
    left.push(await distanceFromBottom(stream))
  }
  expect(left.filter((px) => px > 1)).toEqual([])
})

test('a conversation at the bottom is cut back as answers stream in, and scrolling up reads them back without moving the row being read (#2792)', async ({ page }) => {
  await setup(page, { projects: ['/tmp/alpha'] })
  await newSession(page, 'alpha', 'long task')
  const id = await page.evaluate(() => (window as any).__store.getState().focusedSessionId as string)
  await page.evaluate((sid) => {
    const m = (window as any).__mock
    for (let i = 1; i <= 160; i++) {
      m.emit({ type: 'message_delta', sessionId: sid, role: 'assistant', text: `answer ${i} of the stream.\n` })
      m.emit({ type: 'turn_complete', sessionId: sid })
    }
  }, id)
  const held = () => page.evaluate((sid) => (window as any).__store.getState().chat[sid].length as number, id)
  const stream = page.getByTestId('chat-stream')
  await expect.poll(held).toBeLessThanOrEqual(150)
  await expect.poll(() => distanceFromBottom(stream)).toBeLessThanOrEqual(80)

  await stream.hover()
  const before = await held()
  const topOf = (text: string) =>
    stream.evaluate((el, t) => {
      const row = [...el.querySelectorAll('[data-index]')].find((r) => r.textContent?.includes(t))
      return row ? Math.round(row.getBoundingClientRect().top - el.getBoundingClientRect().top) : null
    }, text)
  let reading = ''
  let at: number | null = null
  await expect
    .poll(async () => {
      if ((await held()) > before) return true
      await page.mouse.wheel(0, -1200)
      await settled(page, stream)
      const first = await stream.evaluate((el) => {
        const rows = [...el.querySelectorAll('[data-index]')]
        const box = el.getBoundingClientRect()
        const shown = rows.find((r) => r.getBoundingClientRect().top >= box.top)
        return shown?.textContent?.match(/answer \d+ /)?.[0] ?? ''
      })
      if (first) {
        reading = first
        at = await topOf(first)
      }
      return false
    }, { intervals: [0] })
    .toBe(true)
  await settled(page, stream)
  expect(reading).not.toBe('')
  const after = await topOf(reading)
  expect(after).not.toBeNull()
  expect(Math.abs((after ?? 0) - (at ?? 0))).toBeLessThanOrEqual(2)
})

async function settled(page: Page, stream: Locator): Promise<void> {
  await expect
    .poll(async () => {
      const top = await stream.evaluate((el) => el.scrollTop)
      await nextFrames(page, 5)
      return top === (await stream.evaluate((el) => el.scrollTop))
    })
    .toBe(true)
}

test('a cut landing while the person holds the pointer at the bottom of a conversation keeps it following, as a scroll of theirs would not (#2792)', async ({ page }) => {
  await setup(page, { projects: ['/tmp/alpha'] })
  await newSession(page, 'alpha', 'long task')
  const id = await page.evaluate(() => (window as any).__store.getState().focusedSessionId as string)
  const answer = (from: number, to: number) =>
    page.evaluate(
      ({ sid, from, to }) => {
        const m = (window as any).__mock
        for (let i = from; i <= to; i++) {
          m.emit({ type: 'message_delta', sessionId: sid, role: 'assistant', text: `answer ${i} of the stream.\n` })
          m.emit({ type: 'turn_complete', sessionId: sid })
        }
      },
      { sid: id, from, to },
    )
  const held = () => page.evaluate((sid) => (window as any).__store.getState().chat[sid].length as number, id)
  const stream = page.getByTestId('chat-stream')
  await answer(1, 95)
  await expect.poll(() => distanceFromBottom(stream)).toBeLessThanOrEqual(80)

  const box = (await stream.boundingBox())!
  await page.mouse.move(box.x + box.width / 2, box.y + box.height - 40)
  await page.mouse.down()
  for (let burst = 0; burst < 5; burst++) {
    await answer(96 + burst * 60, 155 + burst * 60)
    await expect.poll(held).toBeLessThanOrEqual(150)
    await nextFrames(page, 2)
  }
  await page.mouse.up()

  await expect.poll(() => distanceFromBottom(stream)).toBeLessThanOrEqual(80)
  expect(await page.evaluate((sid) => (window as any).__store.getState().stickToBottom[sid], id)).toBeUndefined()
})

for (const { name, height, callsPerNote, answers, calls } of [
  { name: 'tool calls alone', height: 800, callsPerNote: Infinity, answers: 60, calls: 60 },
  { name: 'tool calls with a line of text after every tenth', height: 800, callsPerNote: 10, answers: 60, calls: 60 },
  { name: 'tool calls with a line of text after each, in a very tall window', height: 2560, callsPerNote: 1, answers: 140, calls: 14 },
])
  test(`a long stream of ${name} reads no page back and keeps the panel full while its reader stays at the bottom (#2985)`, async ({ page }) => {
    await page.setViewportSize({ width: 1280, height })
    await setup(page, { projects: ['/tmp/alpha'] })
    const id = await newSession(page, 'alpha', 'read every file')
    const { pages, notFull } = await page.evaluate(
      async ({ sid, callsPerNote, answers, calls }) => {
        const m = (window as any).__mock
        const say = (text: string) => {
          m.emit({ type: 'message_delta', sessionId: sid, role: 'assistant', text })
          m.emit({ type: 'turn_complete', sessionId: sid })
        }
        const frames = async (n: number) => {
          for (let i = 0; i < n; i++) await new Promise((r) => requestAnimationFrame(r))
        }
        for (let i = 1; i <= answers; i++) say(`answer ${i}`)
        await frames(40)
        let pages = 0
        const load = m.messages.load
        m.messages.load = (...args: unknown[]) => {
          pages++
          return load(...args)
        }
        const stream = document.querySelector('[data-testid="chat-stream"]')!
        const notFull: number[] = []
        for (let n = 1; n <= calls; n++) {
          m.emit({ type: 'tool_call', sessionId: sid, callId: `c${n}`, summary: { tool: 'view_file', title: `file ${n}`, paths: [] } })
          m.emit({ type: 'tool_result', sessionId: sid, callId: `c${n}`, ok: true, summary: 'ok' })
          if (n % callsPerNote === 0) say(`note ${n}`)
          await frames(2)
          if (stream.scrollHeight <= stream.clientHeight) notFull.push(n)
        }
        return { pages, notFull }
      },
      { sid: id, callsPerNote, answers, calls },
    )
    expect(notFull).toEqual([])
    expect(pages).toBe(0)
    expect(await distanceFromBottom(page.getByTestId('chat-stream'))).toBeLessThanOrEqual(80)
  })
