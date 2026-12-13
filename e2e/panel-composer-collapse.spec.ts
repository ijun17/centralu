import { expect, test, type Page } from '@playwright/test'
import { setup, newSession, openGrid } from './fixtures/panel.js'

async function settled(loc: ReturnType<Page['getByTestId']>): Promise<{ x: number; y: number; width: number; height: number }> {
  await loc.evaluate(async (el) => {
    for (let running = el.getAnimations(); running.length > 0; running = el.getAnimations()) {
      await Promise.allSettled(running.map((a) => a.finished))
    }
  })
  return (await loc.boundingBox())!
}

async function transitionsDone(loc: ReturnType<Page['getByTestId']>): Promise<void> {
  await loc.evaluate(async (el) => {
    const running = () => el.getAnimations({ subtree: true }).filter((a) => a instanceof CSSTransition)
    for (let now = running(); now.length > 0; now = running()) {
      await Promise.allSettled(now.map((a) => a.finished))
    }
  })
}

const SHORT_WINDOW = { width: 1280, height: 320 }
test.use({ viewport: SHORT_WINDOW })

const COMPOSER_REACH = 54

test('in the grid, the composer is collapsed and rises when the cursor reaches the bottom', async ({ page }) => {
  await setup(page)
  const a = await newSession(page, 'alpha', 'claude', 'one')
  const b = await newSession(page, 'alpha', 'claude', 'two')
  await openGrid(page, [a, b])
  await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur())

  const panel = page.getByTestId(`grid-panel-${a}`)
  const shell = panel.getByTestId('composer-shell')
  const chat = panel.getByTestId('chat-stream')
  await expect(shell).not.toHaveAttribute('data-up', 'true')
  const resting = (await chat.boundingBox())!.height

  const box = (await panel.boundingBox())!
  await page.mouse.move(box.x + box.width / 2, box.y + box.height - 20)
  await expect(shell).toHaveAttribute('data-up', 'true')

  expect(Math.round((await chat.boundingBox())!.height)).toBe(Math.round(resting))

  await page.mouse.move(box.x + box.width / 2, box.y + 80)
  await expect(shell).not.toHaveAttribute('data-up', 'true')

  await page.mouse.move(box.x + box.width / 2, box.y + box.height - 20)
  await panel.getByTestId('prompt-input').click()
  await page.mouse.move(box.x + box.width / 2, box.y + 80)
  await expect(shell).toHaveAttribute('data-up', 'true')
})

test('a raised composer does not lower while the cursor is over it — so it can be clicked', async ({ page }) => {
  await setup(page)
  const a = await newSession(page, 'alpha', 'claude', 'one')
  const b = await newSession(page, 'alpha', 'claude', 'two')
  await openGrid(page, [a, b])
  await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur())

  const panel = page.getByTestId(`grid-panel-${a}`)
  const shell = panel.getByTestId('composer-shell')
  const box = (await panel.boundingBox())!

  await page.mouse.move(box.x + box.width / 2, box.y + box.height - 20)
  await expect(shell).toHaveAttribute('data-up', 'true')

  const up = await settled(shell)
  expect(up.y + 12).toBeLessThan(box.y + box.height - COMPOSER_REACH)
  await page.mouse.move(up.x + up.width / 2, up.y + 12)
  await expect(shell).toHaveAttribute('data-up', 'true')

  await panel.getByTestId('prompt-input').click()
  await expect(panel.getByTestId('prompt-input')).toBeFocused()
})

test('the composer rises smoothly rather than snapping up', async ({ page }) => {
  await setup(page)
  const a = await newSession(page, 'alpha', 'claude', 'one')
  await openGrid(page, [a])
  await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur())
  const panel = page.getByTestId(`grid-panel-${a}`)
  const shell = panel.getByTestId('composer-shell')
  await expect(shell).not.toHaveAttribute('data-up', 'true')
  const edge = (await panel.getByTestId('session-view').boundingBox())!
  await expect.poll(async () => Math.round((await settled(shell)).y - (edge.y + edge.height))).toBeGreaterThanOrEqual(0)

  await page.evaluate(() => {
    const shell = document.querySelector('[data-testid="composer-shell"]') as HTMLElement
    const w = window as never as { __rise: Promise<number[]> }
    w.__rise = new Promise((resolve) => {
      const watch = new MutationObserver(() => {
        if (shell.dataset.up !== 'true') return
        watch.disconnect()
        void getComputedStyle(shell).translate
        const running = shell.getAnimations()
        for (const a of running) a.pause()
        const tops: number[] = []
        for (let step = 0; step <= 10; step++) {
          for (const a of running) a.currentTime = (Number(a.effect?.getComputedTiming().duration) * step) / 10
          tops.push(Math.round(shell.getBoundingClientRect().top))
        }
        for (const a of running) a.finish()
        resolve(tops)
      })
      watch.observe(shell, { attributes: true, attributeFilter: ['data-up'] })
    })
  })

  const box = (await panel.boundingBox())!
  await page.mouse.move(box.x + box.width / 2, box.y + box.height - 20)

  const tops = await page.evaluate(() => (window as never as { __rise: Promise<number[]> }).__rise)
  expect(new Set(tops).size, `tops ${tops.join(', ')}`).toBeGreaterThan(5)
})

test('a raised composer neither covers nor pushes the last line', async ({ page }) => {
  await setup(page)
  const a = await newSession(page, 'alpha', 'claude', 'one')
  await page.evaluate((sid: string) => {
    const m = (window as never as { __mock: any }).__mock
    for (let i = 0; i < 40; i++) {
      m.emit({ type: 'user_message', sessionId: sid, seq: 0, text: `question ${i + 1}` })
      m.emit({ type: 'message_delta', sessionId: sid, role: 'assistant', text: `reply ${i + 1}` })
    }
  }, a)
  await openGrid(page, [a])
  await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur())
  const panel = page.getByTestId(`grid-panel-${a}`)
  await expect(panel.getByTestId('composer-shell')).not.toHaveAttribute('data-up', 'true')

  const read = () =>
    panel.evaluate((el) => {
      const sc = el.querySelector('[data-testid="chat-stream"]') as HTMLElement
      const shell = el.querySelector('[data-testid="composer-shell"]') as HTMLElement
      const pad = parseFloat(getComputedStyle(sc).paddingBottom)
      return {
        pad: Math.round(pad),
        cardTop: Math.round(shell.getBoundingClientRect().top),
        cardHeight: Math.round(shell.getBoundingClientRect().height),
        atBottom: sc.scrollHeight - sc.scrollTop - sc.clientHeight < 2,
        lastBottom: Math.round(sc.getBoundingClientRect().top - sc.scrollTop + (sc.scrollHeight - pad)),
      }
    })

  await panel.evaluate((el) => {
    const sc = el.querySelector('[data-testid="chat-stream"]') as HTMLElement
    sc.scrollTop = sc.scrollHeight
    sc.dispatchEvent(new Event('scroll'))
  })
  await expect.poll(async () => (await read()).atBottom).toBe(true)
  await expect.poll(async () => {
    const m = await read()
    return m.pad === m.cardHeight
  }).toBe(true)
  let before = ''
  await expect
    .poll(async () => {
      await page.evaluate(() => new Promise<void>((done) => requestAnimationFrame(() => requestAnimationFrame(() => done()))))
      const m = JSON.stringify(await read())
      const same = m === before
      before = m
      return same
    })
    .toBe(true)
  const down = await read()

  const box = (await panel.boundingBox())!
  await page.mouse.move(box.x + box.width / 2, box.y + box.height - 20)
  await expect(panel.getByTestId('composer-shell')).toHaveAttribute('data-up', 'true')
  await transitionsDone(panel)

  const up = await read()
  expect(down.pad).toBe(up.cardHeight)
  expect(up.pad).toBe(up.cardHeight)
  expect(up.atBottom).toBe(true)
  expect(up.lastBottom).toBeLessThanOrEqual(up.cardTop)
  expect(up.lastBottom).toBe(down.lastBottom)
})

test('the collapsed composer does not cover the answering border of a panel', async ({ page }) => {
  await setup(page)
  const a = await newSession(page, 'alpha', 'claude', 'one')
  await openGrid(page, [a])
  const panel = page.getByTestId(`grid-panel-${a}`)
  await expect(panel).toHaveAttribute('data-look', 'answering')
  await expect(panel).toHaveCSS('border-bottom-width', '1px')
  const muted = await page.evaluate(() => {
    const probe = document.createElement('i')
    probe.style.color = 'var(--color-ink-muted)'
    document.body.append(probe)
    const c = getComputedStyle(probe).color
    probe.remove()
    return c
  })
  await expect(panel).toHaveCSS('border-bottom-color', muted)

  const hit = await panel.evaluate((el) => {
    const r = el.getBoundingClientRect()
    return document.elementFromPoint(r.left + r.width / 2, r.bottom - 0.5) === el
  })
  expect(hit).toBe(true)
})

test('a collapsed composer does not scroll the panel up — a header button gets clicked on the first try', async ({
  page,
}) => {
  await setup(page)
  const a = await newSession(page, 'alpha', 'claude', 'one')
  const b = await newSession(page, 'alpha', 'claude', 'two')
  await openGrid(page, [a, b])

  expect(
    await page.getByTestId(`grid-panel-${a}`).evaluate((el) => {
      el.scrollTop = 500
      return el.scrollTop
    }),
  ).toBe(0)

  const panel = page.getByTestId(`grid-panel-${b}`)
  await panel.getByTestId('prompt-input').focus()
  await expect(panel.getByTestId('prompt-input')).toBeFocused()
  await panel.getByTestId('run-open').click()
  await expect(page.getByTestId('run-menu')).toBeVisible()
})

test('a panel tall enough keeps the composer open, and the focus view never folds it in the first place', async ({ page }) => {
  await setup(page)
  const a = await newSession(page, 'alpha', 'claude', 'one')
  await openGrid(page, [a])
  await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur())

  const panel = page.getByTestId(`grid-panel-${a}`)
  const shell = panel.getByTestId('composer-shell')
  const hangsBelow = async () => {
    const p = (await panel.boundingBox())!
    const s = (await shell.boundingBox())!
    return s.y + s.height > p.y + p.height + 1
  }
  expect((await panel.boundingBox())!.height).toBeLessThan(570)
  await expect.poll(hangsBelow).toBe(true)

  await page.setViewportSize({ width: SHORT_WINDOW.width, height: 800 })
  await expect.poll(async () => (await panel.boundingBox())!.height).toBeGreaterThan(620)
  await expect.poll(hangsBelow).toBe(false)
  await expect(shell).not.toHaveAttribute('data-up', 'true')

  await page.setViewportSize(SHORT_WINDOW)
  await page.evaluate((id: string) => (window as never as { __store: any }).__store.getState().focusSession(id), a)
  const view = page.getByTestId('session-view')
  await expect(view.getByTestId('composer-shell')).not.toHaveAttribute('data-up', 'true')
  await expect(page.getByTestId('prompt-input')).toBeVisible()
  const v = (await view.boundingBox())!
  const c = (await view.getByTestId('composer-shell').boundingBox())!
  expect(c.y + c.height).toBeLessThanOrEqual(v.y + v.height + 1)
})

test('a folded composer shows nothing of itself at rest, rises to a hand at the bottom and goes back down', async ({ page }) => {
  await setup(page)
  const a = await newSession(page, 'alpha', 'claude', 'one')
  const b = await newSession(page, 'alpha', 'claude', 'two')
  await openGrid(page, [a, b])
  await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur())

  const panel = page.getByTestId(`grid-panel-${a}`)
  const shell = panel.getByTestId('composer-shell')
  await expect(shell).not.toHaveAttribute('data-up', 'true')
  const pane = (await panel.getByTestId('session-view').boundingBox())!
  const card = await settled(shell)
  expect(Math.round(card.y - (pane.y + pane.height))).toBeGreaterThanOrEqual(0)
  await expect(shell).toHaveCSS('box-shadow', /^(rgba\(0, 0, 0, 0\) 0px 0px 0px 0px(, )?)+$/)

  await page.mouse.move(pane.x + pane.width / 2, pane.y + pane.height - 40)
  await expect(shell).toHaveAttribute('data-up', 'true')
  const up = await settled(shell)
  expect(up.y + up.height).toBeLessThanOrEqual(pane.y + pane.height + 1)

  await page.mouse.move(pane.x + pane.width / 2, pane.y + 80)
  await expect(shell).not.toHaveAttribute('data-up', 'true')
  const down = await settled(shell)
  expect(Math.round(down.y - (pane.y + pane.height))).toBeGreaterThanOrEqual(0)
})

test('a panel of 450px folds its composer and one of 700px does not', async ({ page }) => {
  await page.setViewportSize({ width: SHORT_WINDOW.width, height: 500 })
  await setup(page)
  const a = await newSession(page, 'alpha', 'claude', 'one')
  await openGrid(page, [a])
  await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur())

  const panel = page.getByTestId(`grid-panel-${a}`)
  const shell = panel.getByTestId('composer-shell')
  const hangsBelow = async () => {
    const p = (await panel.boundingBox())!
    const s = (await shell.boundingBox())!
    return s.y + s.height > p.y + p.height + 1
  }
  const height = async () => Math.round((await panel.boundingBox())!.height)
  expect(await height()).toBeGreaterThan(420)
  expect(await height()).toBeLessThan(480)
  await expect.poll(hangsBelow).toBe(true)

  await page.setViewportSize({ width: SHORT_WINDOW.width, height: 750 })
  await expect.poll(height).toBeGreaterThan(620)
  await expect.poll(hangsBelow).toBe(false)
})

test('a row above the input does not fold the composer of a panel of 700px, and a panel of 450px still folds', async ({ page }) => {
  await page.setViewportSize({ width: SHORT_WINDOW.width, height: 750 })
  await setup(page)
  const a = await newSession(page, 'alpha', 'claude', 'one')
  await openGrid(page, [a])

  const panel = page.getByTestId(`grid-panel-${a}`)
  const shell = panel.getByTestId('composer-shell')
  const hangsBelow = async () => {
    const p = (await panel.boundingBox())!
    const s = (await shell.boundingBox())!
    return s.y + s.height > p.y + p.height + 1
  }
  const height = async () => Math.round((await panel.boundingBox())!.height)
  await expect.poll(height).toBeGreaterThan(620)
  await panel.getByTestId('attach-input').setInputFiles({ name: 'notes.txt', mimeType: 'text/plain', buffer: Buffer.from('notes') })
  await expect(panel.getByTestId('attachment-list')).toBeVisible()
  await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur())
  await page.mouse.move(0, 0)
  await transitionsDone(panel)
  expect(await hangsBelow()).toBe(false)

  await page.setViewportSize({ width: SHORT_WINDOW.width, height: 500 })
  await expect.poll(height).toBeLessThan(480)
  await expect(panel.getByTestId('attachment-list')).toBeVisible()
  await expect.poll(hangsBelow).toBe(true)
})

test('the pinned message leaves while the pane is folded and comes back when it opens', async ({ page }) => {
  await setup(page)
  const a = await newSession(page, 'alpha', 'claude', 'pinned question')
  await page.evaluate((sid: string) => {
    const m = (window as never as { __mock: any }).__mock
    for (let i = 0; i < 60; i++) m.emit({ type: 'message_delta', sessionId: sid, role: 'assistant', text: `answer line ${i}\n\n` })
    m.emit({ type: 'turn_complete', sessionId: sid })
  }, a)
  await page.evaluate(() => {
    const w = window as never as { __firstOpacity: string[] }
    w.__firstOpacity = []
    new MutationObserver(() => {
      const el = document.querySelector('[data-testid^="grid-panel-"] [data-testid="sticky-user"]')
      if (el && w.__firstOpacity.length === 0) w.__firstOpacity.push(getComputedStyle(el).opacity)
    }).observe(document.body, { childList: true, subtree: true })
  })
  await openGrid(page, [a])
  await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur())

  const panel = page.getByTestId(`grid-panel-${a}`)
  const stream = panel.getByTestId('chat-stream')
  const banner = panel.getByTestId('sticky-user')
  await expect(panel.getByTestId('composer-shell')).not.toHaveAttribute('data-up', 'true')
  const toEnd = () => stream.evaluate((el) => (el.scrollTop = el.scrollHeight))
  const original = () =>
    stream.evaluate((el) => {
      const row = [...el.querySelectorAll<HTMLElement>('[data-index]')].find((r) => r.querySelector('[data-testid="msg-user"]'))
      return row ? getComputedStyle(row).visibility : 'gone'
    })

  await expect.poll(async () => { await toEnd(); return banner.count() }).toBe(1)
  await expect(banner).toHaveAttribute('data-folded', 'true')
  expect(await page.evaluate(() => (window as never as { __firstOpacity: string[] }).__firstOpacity)).toEqual(['0'])
  await expect(banner).toHaveCSS('opacity', '0')
  const hiddenAt = (await banner.boundingBox())!
  expect(hiddenAt.y + hiddenAt.height).toBeLessThanOrEqual((await stream.boundingBox())!.y)
  await expect.poll(original).toBe('visible')

  await page.evaluate(() => {
    const w = window as never as { __moves: Promise<string[]> }
    w.__moves = new Promise((resolve) => {
      const watch = new MutationObserver(() => {
        const el = document.querySelector('[data-testid="sticky-user"]') as HTMLElement
        if (el.dataset.folded === 'true') return
        watch.disconnect()
        void getComputedStyle(el).translate
        resolve(el.getAnimations().map((x) => (x as CSSTransition).transitionProperty))
      })
      watch.observe(document.querySelector('[data-testid="sticky-user"]')!, { attributes: true, attributeFilter: ['data-folded'] })
    })
  })
  await page.setViewportSize({ width: SHORT_WINDOW.width, height: 800 })
  const moves = await page.evaluate(() => (window as never as { __moves: Promise<string[]> }).__moves)
  expect(moves.sort()).toEqual(['opacity', 'translate'])
  await expect.poll(async () => { await toEnd(); return banner.getAttribute('data-folded') }).toBeNull()
  await expect(banner).toHaveCSS('opacity', '1')
  await expect.poll(original).toBe('hidden')

  await page.setViewportSize(SHORT_WINDOW)
  await expect(banner).toHaveAttribute('data-folded', 'true')
  await expect(banner).toHaveCSS('opacity', '0')
  await expect.poll(original).toBe('visible')
})

const noteCases = [
  {
    name: 'an error (Done)',
    note: 'stop-note',
    button: 'stop-note-done',
    show: (page: Page, id: string) =>
      page.evaluate((sid) => {
        const m = (window as never as { __mock: any }).__mock
        m.emit({ type: 'state_change', sessionId: sid, state: 'working' })
        m.emit({ type: 'error', sessionId: sid, error: { code: 'internal', message: 'boom', retryable: true } })
      }, id),
    dismiss: (page: Page) => page.getByTestId('stop-note-done').click(),
  },
  {
    name: 'an interruption (Continue)',
    note: 'stop-note',
    button: 'stop-note-continue',
    show: (page: Page, id: string) =>
      page.evaluate((sid) => {
        const m = (window as never as { __mock: any }).__mock
        m.emit({ type: 'state_change', sessionId: sid, state: 'idle' })
        m.emit({ type: 'interruption', sessionId: sid, interruption: { reason: 'quit', at: Date.now() } })
      }, id),
    dismiss: (page: Page) => page.getByTestId('stop-note-continue').click(),
  },
  {
    name: 'a wait Centralu continues by itself (Continue now, #1415)',
    note: 'stop-note',
    button: 'auto-continue-stop',
    show: (page: Page, id: string) =>
      page.evaluate((sid) => {
        const m = (window as never as { __mock: any }).__mock
        m.emit({ type: 'state_change', sessionId: sid, state: 'idle' })
        m.emit({ type: 'interruption', sessionId: sid, interruption: { reason: 'limit', at: Date.now(), autoContinue: { at: Date.now() + 3_600_000, tries: 0 } } })
      }, id),
    dismiss: (page: Page) => page.getByTestId('auto-continue-now').click(),
  },
  {
    name: 'a session that could not wake (Retry)',
    note: 'dormant-note',
    button: 'dormant-retry',
    show: (page: Page, id: string) =>
      page.evaluate((sid) => {
        const store = (window as never as { __store: any }).__store
        const st = store.getState()
        store.setState({
          sessions: { ...st.sessions, [sid]: { ...st.sessions[sid], live: false } },
          wakeError: { ...st.wakeError, [sid]: { reason: 'it cannot be resumed' } },
        })
      }, id),
    dismiss: (page: Page) =>
      page.evaluate(() => (window as never as { __store: any }).__store.setState({ wakeError: {} })),
  },
]

for (const c of noteCases) {
  test(`a short panel keeps its composer open while ${c.name} shows, and folds when it goes`, async ({ page }) => {
    await setup(page)
    const a = await newSession(page, 'alpha', 'claude', 'one')
    await openGrid(page, [a])
    await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur())

    const panel = page.getByTestId(`grid-panel-${a}`)
    const shell = panel.getByTestId('composer-shell')
    expect((await panel.boundingBox())!.height).toBeLessThan(570)
    const hangsBelow = async () => {
      const p = (await panel.boundingBox())!
      const s = (await shell.boundingBox())!
      return s.y + s.height > p.y + p.height + 1
    }
    await expect.poll(hangsBelow).toBe(true)

    await c.show(page, a)
    const note = panel.getByTestId(c.note)
    await expect(note).toBeVisible()
    await expect.poll(hangsBelow).toBe(false)
    await transitionsDone(panel)
    const noteBox = (await note.boundingBox())!
    const shellBox = (await shell.boundingBox())!
    expect(shellBox.y).toBeGreaterThanOrEqual(noteBox.y + noteBox.height - 1)

    const pane = (await panel.getByTestId('session-view').boundingBox())!
    await page.mouse.move(pane.x + pane.width / 2, pane.y + pane.height - 10)
    const button = panel.getByTestId(c.button)
    const box = (await button.boundingBox())!
    const covered = await button.evaluate((el, at) => {
      const hit = document.elementFromPoint(at.x, at.y)
      return !hit || !(hit === el || el.contains(hit))
    }, { x: box.x + box.width / 2, y: box.y + box.height / 2 })
    expect(covered).toBe(false)

    await c.dismiss(page)
    await expect(note).toHaveCount(0)
    await page.mouse.move(pane.x + pane.width / 2, pane.y + 80)
    await expect.poll(hangsBelow).toBe(true)
  })
}

const fail = (page: Page, id: string) =>
  page.evaluate((sid) => {
    const m = (window as never as { __mock: any }).__mock
    m.emit({ type: 'state_change', sessionId: sid, state: 'working' })
    m.emit({ type: 'error', sessionId: sid, error: { code: 'internal', message: 'boom', retryable: true } })
  }, id)
const clear = (page: Page, id: string) =>
  page.evaluate((sid) => (window as never as { __mock: any }).__mock.emit({ type: 'state_change', sessionId: sid, state: 'idle' }), id)

test('a hand that left the strip while a note showed does not leave the card raised when the note goes', async ({ page }) => {
  await setup(page)
  const a = await newSession(page, 'alpha', 'claude', 'one')
  await openGrid(page, [a])
  await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur())
  const panel = page.getByTestId(`grid-panel-${a}`)
  const shell = panel.getByTestId('composer-shell')
  const pane = (await panel.getByTestId('session-view').boundingBox())!

  await page.mouse.move(pane.x + pane.width / 2, pane.y + pane.height - 20)
  await expect(shell).toHaveAttribute('data-up', 'true')
  await fail(page, a)
  await expect(panel.getByTestId('stop-note')).toBeVisible()
  await page.mouse.move(pane.x + pane.width / 2, 2)
  await clear(page, a)
  await expect(panel.getByTestId('stop-note')).toHaveCount(0)
  await expect(shell).not.toHaveAttribute('data-up', 'true')
})

test('a panel in the band where the fold and open lines overlap folds again when the note goes', async ({ page }) => {
  await page.setViewportSize({ width: SHORT_WINDOW.width, height: 450 })
  await setup(page)
  const a = await newSession(page, 'alpha', 'claude', 'one')
  await openGrid(page, [a])
  await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur())
  const panel = page.getByTestId(`grid-panel-${a}`)
  const shell = panel.getByTestId('composer-shell')
  const hangsBelow = async () => {
    const p = (await panel.boundingBox())!
    const s = (await shell.boundingBox())!
    return s.y + s.height > p.y + p.height + 1
  }
  await expect.poll(hangsBelow).toBe(true)
  await transitionsDone(panel)
  const folded = (await shell.boundingBox())!.height
  await fail(page, a)
  await expect.poll(hangsBelow).toBe(false)
  const open = (await shell.boundingBox())!.height
  await clear(page, a)
  await expect.poll(hangsBelow).toBe(true)

  const target = Math.round((open / 0.16 + folded / 0.16) / 2)
  expect(target, 'the folded card must measure more than the open one for this band to exist').toBeGreaterThan(open / 0.16 + 1)
  const panelH = async () => Math.round((await panel.boundingBox())!.height)
  const chrome = (await panelH()) === 0 ? 0 : 450 - (await panelH())
  await page.setViewportSize({ width: SHORT_WINDOW.width, height: target + chrome })
  await expect.poll(panelH).toBe(target)
  await expect.poll(hangsBelow).toBe(true)

  await fail(page, a)
  await expect.poll(hangsBelow).toBe(false)
  await clear(page, a)
  await expect(panel.getByTestId('stop-note')).toHaveCount(0)
  await expect.poll(hangsBelow).toBe(true)
})

async function watchOpening(page: Page): Promise<void> {
  await page.evaluate(() => {
    const shell = document.querySelector('[data-testid="composer-shell"]') as HTMLElement
    const pane = shell.closest('[data-testid="session-view"]') as HTMLElement
    const w = window as never as { __open: Promise<{ names: string[]; tops: number[]; edge: number; place: number; clip: string }> }
    w.__open = new Promise((resolve) => {
      const watch = new MutationObserver(() => {
        if (!shell.classList.contains('cc-composer-rise')) return
        watch.disconnect()
        void getComputedStyle(shell).transform
        const running = shell.getAnimations()
        const names = running.map((x) => (x as CSSAnimation).animationName ?? '')
        for (const x of running) x.pause()
        const tops: number[] = []
        for (let step = 0; step <= 10; step++) {
          for (const x of running) x.currentTime = (Number(x.effect?.getComputedTiming().duration) * step) / 10
          tops.push(Math.round(shell.getBoundingClientRect().top))
        }
        for (const x of running) x.finish()
        resolve({ names, tops, edge: Math.round(pane.getBoundingClientRect().bottom), place: Math.round(shell.getBoundingClientRect().top), clip: getComputedStyle(pane).overflow })
      })
      watch.observe(shell, { attributes: true, attributeFilter: ['class'] })
    })
  })
}
const opening = (page: Page) => page.evaluate(() => (window as never as { __open: Promise<{ names: string[]; tops: number[]; edge: number; place: number; clip: string }> }).__open)

test('a note opening the composer slides the card up from below the edge into its place', async ({ page }) => {
  await setup(page)
  const a = await newSession(page, 'alpha', 'claude', 'one')
  await openGrid(page, [a])
  await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur())
  const panel = page.getByTestId(`grid-panel-${a}`)
  const shell = panel.getByTestId('composer-shell')
  const edge = (await panel.getByTestId('session-view').boundingBox())!
  await expect.poll(async () => Math.round((await settled(shell)).y - (edge.y + edge.height))).toBeGreaterThanOrEqual(0)

  await watchOpening(page)
  await fail(page, a)
  const open = await opening(page)
  expect(open.names).toEqual(['cc-composer-rise'])
  expect(open.tops[0]).toBeGreaterThanOrEqual(open.edge - 1)
  expect(new Set(open.tops).size, `tops ${open.tops.join(', ')}`).toBeGreaterThan(5)
  expect(open.tops[10]).toBeLessThan(open.edge - 50)
  expect(open.clip).toBe('clip')
  await expect(panel.getByTestId('stop-note-done')).toBeEnabled()
  await expect.poll(() => panel.getByTestId('session-view').evaluate((el) => getComputedStyle(el).overflow)).not.toBe('clip')
})

test('a panel that grows slides the card up into the open composer', async ({ page }) => {
  await setup(page)
  const a = await newSession(page, 'alpha', 'claude', 'one')
  await openGrid(page, [a])
  await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur())
  const panel = page.getByTestId(`grid-panel-${a}`)
  const shell = panel.getByTestId('composer-shell')
  const edge = (await panel.getByTestId('session-view').boundingBox())!
  await expect.poll(async () => Math.round((await settled(shell)).y - (edge.y + edge.height))).toBeGreaterThanOrEqual(0)

  await watchOpening(page)
  await page.setViewportSize({ width: SHORT_WINDOW.width, height: 800 })
  const open = await opening(page)
  expect(open.names).toEqual(['cc-composer-rise'])
  expect(new Set(open.tops).size, `tops ${open.tops.join(', ')}`).toBeGreaterThan(5)
  expect(open.tops[0]).toBeGreaterThanOrEqual(open.edge - 1)
})

test('under reduced motion the card does not slide when the composer opens', async ({ page }) => {
  await page.emulateMedia({ reducedMotion: 'reduce' })
  await setup(page)
  const a = await newSession(page, 'alpha', 'claude', 'one')
  await openGrid(page, [a])
  await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur())
  const panel = page.getByTestId(`grid-panel-${a}`)
  const shell = panel.getByTestId('composer-shell')
  const edge = (await panel.getByTestId('session-view').boundingBox())!
  await expect.poll(async () => Math.round((await settled(shell)).y - (edge.y + edge.height))).toBeGreaterThanOrEqual(0)

  await fail(page, a)
  await expect(panel.getByTestId('stop-note')).toBeVisible()
  const state = await shell.evaluate((el) => ({
    cls: el.classList.contains('cc-composer-rise'),
    running: el.getAnimations().length,
    clip: getComputedStyle(el.closest('[data-testid="session-view"]')!).overflow === 'clip',
    top: Math.round(el.getBoundingClientRect().top),
  }))
  expect(state).toMatchObject({ cls: false, running: 0, clip: false })
  expect(state.top).toBeLessThan(Math.round(edge.y + edge.height) - 50)
})

test('a card that was raised when the pane opens its composer stays where it is and does not slide', async ({ page }) => {
  await setup(page)
  const a = await newSession(page, 'alpha', 'claude', 'one')
  await openGrid(page, [a])
  await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur())
  const panel = page.getByTestId(`grid-panel-${a}`)
  const shell = panel.getByTestId('composer-shell')
  const pane = (await panel.getByTestId('session-view').boundingBox())!
  await expect.poll(async () => Math.round((await settled(shell)).y - (pane.y + pane.height))).toBeGreaterThanOrEqual(0)

  await page.mouse.move(pane.x + pane.width / 2, pane.y + pane.height - 20)
  await expect(shell).toHaveAttribute('data-up', 'true')
  const up = await settled(shell)
  await fail(page, a)
  await expect(panel.getByTestId('stop-note')).toBeVisible()
  const now = await shell.evaluate((el) => ({
    cls: el.classList.contains('cc-composer-rise'),
    running: el.getAnimations().filter((x) => x instanceof CSSAnimation).length,
    bottom: Math.round(el.getBoundingClientRect().bottom),
  }))
  expect(now).toMatchObject({ cls: false, running: 0 })
  expect(Math.abs(now.bottom - Math.round(up.y + up.height))).toBeLessThanOrEqual(6)
})
